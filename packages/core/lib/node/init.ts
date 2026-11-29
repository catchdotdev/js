import type { LogFunction, LogActivityFunction } from "../log";
import { logAndWait } from "../log";
import { rejectionMode } from "./rejections.js";

// Hooks into the process.
//
// The rule: with this package installed, a process that hits an error nobody
// handled does what it would have done without it, a moment later. Reporting
// must not be what keeps a crashed program running, and it must not end one
// that the app decided to keep.
//
// The difficulty is that listening changes what Node does. With no listener
// for `uncaughtException`, Node prints the error and exits with code 1 (in a
// worker thread: stops the worker and tells its parent). With one, Node does
// nothing more. The same goes for `unhandledRejection`, which Node otherwise
// raises as an uncaught exception. An earlier version listened for both and
// did nothing else, so a crashed process stayed up, in a state nobody had
// planned for.
//
// So when this package's listener is the only one, it sends the report and
// then hands the error back: it removes itself and throws the same error
// again. Node, finding no listener, does what it always does. When the app (or
// its framework) has a listener of its own, what happens next is theirs to
// decide, and this package only reports.

/** How long a crashing process waits for its last report to leave. */
const LAST_REPORT_MS = 2000;

/**
 * `seen` holds the destinations (key and address) already reported to for one
 * error, so that two copies set up alike send it once.
 */
type Reporter = (thrown: unknown, last: boolean, seen?: Set<string>) => Promise<void>;

// One set of hooks per process, however many copies of this package it has
// loaded (two versions in node_modules is enough; a dev server that reloads
// the app's code makes a new one each time). Each copy adds its reporter here;
// only the first installs the listeners. Two sets would each see the other as
// "the app's own listener", report, and leave a crashed process up.
const SHARED = Symbol.for("catch.dev/process-hooks");

// Next.js 16 sets this once it has put its own handler in front of every
// `unhandledRejection` listener (see onUnhandledRejection).
const NEXT_REJECTION_FILTER = Symbol.for("next.unhandledRejectionFilter");

type Listener = ((...args: any[]) => void) & { _errorHandler?: boolean };

/**
 * Who else listens for an event. Asked with `process.listeners()`, not
 * `listenerCount()`: Next.js 16 keeps the listeners an app adds for
 * `unhandledRejection` behind a handler of its own, and answers `listeners()`
 * for all of them, but not `listenerCount()`.
 *
 * Not counted: `domainUncaughtExceptionClear`, which Node itself puts in front
 * of any other `uncaughtException` listener once the `domain` module is loaded,
 * and takes away again when it would be the only one left. It decides nothing.
 */
const othersOn = (event: string, ours: Listener): Listener[] =>
  (process.listeners(event as "uncaughtException") as Listener[]).filter(
    (listener) =>
      listener !== ours && listener.name !== "domainUncaughtExceptionClear",
  );

/**
 * The error Node raises for a promise rejected with something that is not an
 * Error. The text says what kind of thing the reason was and, for anything but
 * a string, not what was in it: this ends up in the app's logs.
 */
function asUncaught(reason: unknown): unknown {
  if (reason instanceof Error) return reason;
  const text =
    typeof reason === "string"
      ? reason
      : typeof reason === "object" && reason !== null
        ? Object.prototype.toString.call(reason)
        : String(reason);
  const error = new Error(
    "This error originated either by throwing inside of an async function " +
      "without a catch block, or by rejecting a promise which was not handled " +
      `with .catch(). The promise rejected with the reason "${text}".`,
  ) as Error & { code?: string };
  error.name = "UnhandledPromiseRejection";
  error.code = "ERR_UNHANDLED_REJECTION";
  return error;
}

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

export const init = (_log: LogFunction, _logActivity: LogActivityFunction) => {
  if (typeof process === "undefined" || typeof process.on !== "function") {
    return;
  }

  const shared = globalThis as unknown as Record<symbol, Reporter[] | undefined>;
  const reporters = shared[SHARED];
  if (reporters) {
    reporters.push(logAndWait);
    return;
  }
  const all: Reporter[] = [logAndWait];
  shared[SHARED] = all;
  const reportAll = (thrown: unknown, last: boolean): Promise<unknown> => {
    const seen = new Set<string>();
    return Promise.all(all.map((report) => report(thrown, last, seen)));
  };

  // True while a crash is being handed back to Node (see handBack).
  let ending = false;
  // Whether onUncaughtException is a listener right now.
  let attached = false;

  // Rejections this package has reported, with the report still on its way.
  // A rejection can come round again as an uncaught exception (this package
  // passes it on as one; an app's own listener may throw it again). Then it is
  // not reported a second time, and the first report is what gets waited for.
  const reports = new WeakMap<object, Promise<unknown>>();
  const reportRejection = (reason: unknown, error: unknown): Promise<unknown> => {
    const sent = reportAll(reason, false);
    if (isObject(error)) reports.set(error, sent);
    return sent;
  };

  const attach = (): void => {
    if (attached) return;
    process.on("uncaughtException", onUncaughtException);
    attached = true;
  };

  /**
   * The report is on its way: wait for it (not long), then take our listener
   * away and throw the error again, from a fresh turn of the event loop.
   */
  const handBack = (error: unknown, sent: Promise<unknown>): void => {
    ending = true;
    let done = false;
    const rethrow = () => {
      if (done) return;
      done = true;
      clearTimeout(giveUp);
      process.removeListener("uncaughtException", onUncaughtException);
      attached = false;
      setImmediate(() => {
        // Only reached if the process outlives the throw below, which means
        // something else began listening while the report was on its way. The
        // process goes on, so this package goes on listening too.
        setImmediate(() => {
          ending = false;
          attach();
        });
        throw error;
      });
    };
    const giveUp = setTimeout(rethrow, LAST_REPORT_MS);
    void sent.then(rethrow, rethrow);
  };

  // Whether anyone else is listening is settled before any listener runs: a
  // listener added with `once` has already removed itself by the time ours is
  // called, and an app that shuts down gracefully from one would be cut off.
  const NOTHING = {};
  let monitored: unknown = NOTHING;
  let monitorSawOthers = false;
  process.on("uncaughtExceptionMonitor", (error: unknown) => {
    monitored = error;
    monitorSawOthers = othersOn("uncaughtException", onUncaughtException).length > 0;
  });

  const onUncaughtException: Listener = (error: unknown, origin?: string): void => {
    // The monitor does not run for an event the app emits by hand, so the
    // listeners are also counted now.
    const othersListening =
      (Object.is(monitored, error) && monitorSawOthers) ||
      othersOn("uncaughtException", onUncaughtException).length > 0;
    monitored = NOTHING;

    const ours = !othersListening && !ending;
    const already = isObject(error) ? reports.get(error) : undefined;
    if (already) reports.delete(error as object);
    let sent: Promise<unknown>;
    if (already) {
      sent = already;
    } else if (origin === "unhandledRejection") {
      // Node raised a rejection as this exception (the "strict" mode does, at
      // once). It calls the listener from inside its handling of rejections,
      // and a request started from in there can end the process with a failed
      // assertion (Node 22.13 to 22.19). So the report starts a turn later.
      sent = new Promise((resolve) => {
        setImmediate(() => resolve(reportAll(error, ours)));
      });
    } else {
      sent = reportAll(error, ours);
    }
    if (ours) handBack(error, sent);
  };
  // Other crash reporters ask the same question this one does: is mine the
  // only listener? Two that count each other would both stand back, and a
  // crashed process would stay up. Sentry's Node SDK leaves out listeners that
  // carry this mark (it marks its own), so with this one marked it goes on as
  // it does without this package: it ends the process, and this listener,
  // seeing Sentry's, only reports.
  onUncaughtException._errorHandler = true;
  attach();

  // In "strict" mode Node raises a rejection as an uncaught exception first,
  // and the listener above reports it. With no listener here, what Node does
  // next (its warning, the app's own listeners) is as it is without this
  // package.
  if (rejectionMode() === "strict") return;

  const onUnhandledRejection = (reason: unknown): void => {
    const mode = rejectionMode();
    const others = othersOn("unhandledRejection", onUnhandledRejection);
    if (others.length > 0 || mode !== "throw" || ending) {
      // Something else decides what happens to the process: a listener of the
      // app's or its framework's, the mode Node was started in, or a crash
      // already on its way out. This one is reported and nothing more.
      void reportRejection(reason, reason);
      if (others.length === 0 && mode === "warn-with-error-code") {
        // In this mode Node warns and sets the exit code when nobody listens
        // for unhandled rejections. This listener counts as somebody, so it
        // does both in Node's place.
        process.exitCode = 1;
        const text =
          reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
        process.emitWarning(text, "UnhandledPromiseRejectionWarning");
      }
      if (
        others.length === 1 &&
        others[0].name === "filteringUnhandledRejectionHandler" &&
        (globalThis as unknown as Record<symbol, unknown>)[NEXT_REJECTION_FILTER] === true
      ) {
        // Next.js 16: the one other listener is Next's own, which prints the
        // rejection when the app has no listener for it. This listener counts
        // as the app's, so Next stays silent, and the line is printed here.
        console.error("Unhandled Rejection:", reason);
      }
      return;
    }

    // Node's default mode, and no listener for rejections but this one.
    // Without this package Node would now raise the rejection as an uncaught
    // exception, so that is what becomes of it.
    const error = asUncaught(reason);
    if (othersOn("uncaughtException", onUncaughtException).length > 0) {
      // The app listens for uncaught exceptions: it gets this one, as it would
      // have, and decides what happens next. Every time, not only the first.
      void reportRejection(reason, error);
      setImmediate(() => {
        throw error;
      });
      return;
    }
    handBack(error, reportAll(reason, true));
  };
  // Put first in line, so that the listeners counted above include the ones
  // that are about to remove themselves (those added with `once`).
  if (typeof process.prependListener === "function") {
    process.prependListener("unhandledRejection", onUnhandledRejection);
  } else {
    process.on("unhandledRejection", onUnhandledRejection);
  }
};
