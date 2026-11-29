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
// The difficulty is that listening changes what happens. With no listener for
// `uncaughtException`, Node prints the error and exits with code 1 (in a
// worker thread: stops the worker and tells its parent); with one, Node does
// nothing more. And Node is not the only one to ask: a process manager or
// another crash reporter that has a listener of its own ends the process only
// when it finds no other (PM2 in cluster mode, Sentry). A listener of this
// package's that is always there answers that question wrongly for all of
// them, and a crashed process stays up. Earlier versions were such a listener.
//
// So this package is not a listener for `uncaughtException`. It watches
// (`uncaughtExceptionMonitor`, which Node calls first and which decides
// nothing), and steps in only for a crash that nobody else is listening for:
// it becomes a listener for as long as the report takes to leave, then takes
// itself away and throws the same error again. Node, finding no listener,
// does what it always does. When the app, its framework or its process manager
// listens, what happens next is theirs to decide, and this package only
// reports.
//
// Unhandled rejections have no such place to watch from: Node tells only the
// listeners for `unhandledRejection`, and having one changes what it does
// next. So this package listens for those, and where it finds itself the only
// listener it does in Node's place what Node would have done.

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
// only the first installs the listeners.
const SHARED = Symbol.for("catch.dev/process-hooks");

// Next.js 16 sets this once it has put its own handler in front of every
// `unhandledRejection` listener (see onUnhandledRejection).
const NEXT_REJECTION_FILTER = Symbol.for("next.unhandledRejectionFilter");

type Listener = (...args: any[]) => void;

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
const othersOn = (event: string, ours?: Listener): Listener[] =>
  (process.listeners(event as "uncaughtException") as Listener[]).filter(
    (listener) =>
      listener !== ours && listener.name !== "domainUncaughtExceptionClear",
  );

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/**
 * Node's own test for a rejection reason that can be thrown as it is: an
 * object with a stack of its own. Not `instanceof Error`, which does not know
 * an error made in another realm (a `vm` context).
 */
const isErrorLike = (value: unknown): value is { stack?: unknown } =>
  isObject(value) && Object.prototype.hasOwnProperty.call(value, "stack");

/**
 * What kind of thing a value is, for a line in the app's logs: a string as it
 * is, anything else by its kind and never by what is in it.
 */
function kindOf(value: unknown): string {
  try {
    if (typeof value === "string") return value;
    if (isObject(value) || typeof value === "function") {
      const prototype = Object.getPrototypeOf(value);
      const name = prototype && prototype.constructor && prototype.constructor.name;
      return `#<${typeof name === "string" && name ? name : "Object"}>`;
    }
    return String(value);
  } catch {
    return "#<Object>";
  }
}

/** A value as a line of text: an error by its stack, anything else by its kind. */
function textOf(value: unknown): string {
  try {
    if (isErrorLike(value) && typeof value.stack === "string") return value.stack;
  } catch {
    // A stack that cannot be read: its kind will do.
  }
  return kindOf(value);
}

/**
 * What becomes of a rejection that nobody handled, as Node has it: the reason
 * itself when it can be thrown as it is, and otherwise an error like the one
 * Node makes, which says what kind of thing the reason was (see kindOf: this
 * ends up in the app's logs).
 */
function asUncaught(reason: unknown): unknown {
  if (isErrorLike(reason)) return reason;
  const error = new Error(
    "This error originated either by throwing inside of an async function " +
      "without a catch block, or by rejecting a promise which was not handled " +
      `with .catch(). The promise rejected with the reason "${kindOf(reason)}".`,
  ) as Error & { code?: string };
  error.name = "UnhandledPromiseRejection";
  error.code = "ERR_UNHANDLED_REJECTION";
  return error;
}

/** Whether the app has taken uncaught exceptions over altogether. */
const captured = (): boolean =>
  typeof process.hasUncaughtExceptionCaptureCallback === "function" &&
  process.hasUncaughtExceptionCaptureCallback();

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

  const mode = rejectionMode();
  const NOTHING = {};
  // True from the moment a crash is being handed back to Node (see handBack).
  let ending = false;
  // The error that was handed back, while it is on its way round again.
  let returned: unknown = NOTHING;
  // The crash `hold` was made a listener for, and where Node said it came from.
  let awaited: unknown = NOTHING;
  let awaitedOrigin = "uncaughtException";
  // Whether `hold` is a listener right now.
  let holding = false;

  // Rejections that were reported and may yet come round as uncaught
  // exceptions: an app's own listener may throw the reason again, and this
  // package passes some on itself (see onUnhandledRejection). The exception is
  // then the same event as the rejection. It is not reported a second time,
  // and the report already on its way is the one that is waited for.
  type Expected = { sent: Promise<unknown> };
  const comingRound = new Map<object, Expected[]>();
  const expectAgain = (error: unknown, sent: Promise<unknown>): void => {
    if (!isObject(error)) return;
    const expected: Expected = { sent };
    const list = comingRound.get(error);
    if (list) list.push(expected);
    else comingRound.set(error, [expected]);
    // Whatever throws it again does so within this turn of the event loop, or
    // (when it is this package) in the next. After that the same error object
    // turning up is a new event: an app may well throw one error twice.
    setImmediate(() =>
      setImmediate(() => {
        const left = comingRound.get(error);
        if (!left) return;
        const at = left.indexOf(expected);
        if (at >= 0) left.splice(at, 1);
        if (left.length === 0) comingRound.delete(error);
      }),
    );
  };
  const cameRound = (error: unknown): Promise<unknown> | undefined => {
    if (!isObject(error)) return undefined;
    const list = comingRound.get(error);
    if (!list) return undefined;
    const expected = list.shift();
    if (list.length === 0) comingRound.delete(error);
    return expected?.sent;
  };

  /** Report what Node has raised as an uncaught exception. */
  const report = (error: unknown, origin: string, last: boolean): Promise<unknown> => {
    const already = cameRound(error);
    if (already) return already;
    if (origin === "unhandledRejection") {
      // Node raised a rejection as this exception (the "strict" mode does, at
      // once). It does so from inside its handling of rejections, and a
      // request started from in there can end the process with a failed
      // assertion (Node 22.13 to 22.19). So the report starts a turn later.
      return new Promise((resolve) => {
        setImmediate(() => resolve(reportAll(error, last)));
      });
    }
    return reportAll(error, last);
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
      release();
      returned = error;
      setImmediate(() => {
        // Only reached if the process outlives the throw below, which means
        // something else began listening while the report was on its way. The
        // process goes on, and so does the watching.
        setImmediate(() => {
          ending = false;
          returned = NOTHING;
        });
        throw error;
      });
    };
    const giveUp = setTimeout(rethrow, LAST_REPORT_MS);
    void sent.then(rethrow, rethrow);
  };

  /**
   * The listener this package is while a crash it has to hold back is being
   * reported: its being there is what keeps Node from ending the process.
   */
  const hold: Listener = (error: unknown): void => {
    // Not the crash this was put here for: an event that somebody emitted by
    // hand. That is not Node's doing, and nothing of Node's is owed for it.
    if (!Object.is(error, awaited)) return;
    const origin = awaitedOrigin;
    awaited = NOTHING;
    if (ending) {
      // A second crash while the first is on its way out. It is reported, and
      // the first one's report is still waited for.
      void report(error, origin, false);
      return;
    }
    handBack(error, report(error, origin, true));
  };
  const release = (): void => {
    if (!holding) return;
    process.removeListener("uncaughtException", hold);
    holding = false;
  };

  // Node calls this first, for every uncaught exception, before any listener
  // for `uncaughtException`. Who is listening is settled here, while a
  // listener added with `once` is still in place: by the time a listener of
  // ours was called, it had taken itself away.
  process.on("uncaughtExceptionMonitor", (error: unknown, origin: string) => {
    // This package's own throw, on its way to Node.
    if (Object.is(error, returned)) return;
    // The app has taken uncaught exceptions over altogether (or a domain with
    // an error handler has): Node hands them this one and tells no listener.
    if (captured()) return;
    if (othersOn("uncaughtException", hold).length > 0) {
      // Theirs to decide what becomes of the process.
      void report(error, origin, false);
      return;
    }
    if (
      !holding &&
      mode === "strict" &&
      origin === "unhandledRejection" &&
      othersOn("unhandledRejection").length > 0
    ) {
      // In "strict" mode Node raises a rejection as an exception first, and
      // goes on to tell the app's listeners for rejections only if the process
      // is still there afterwards. Held back for the report, it would be: a
      // listener would run that never runs without this package.
      void report(error, origin, false);
      return;
    }
    // Nobody is listening, so Node is about to end the process. It is held
    // back until the report has left.
    awaited = error;
    awaitedOrigin = origin;
    if (holding) return;
    process.on("uncaughtException", hold);
    holding = true;
    setImmediate(() => {
      // Node goes on to call `hold` at once. If it has not (this event was
      // emitted by hand, and no exception followed), there is nothing to hold.
      if (!Object.is(awaited, error)) return;
      awaited = NOTHING;
      if (!ending) release();
    });
  });

  // In "strict" mode Node raises a rejection as an uncaught exception before
  // anything else, and the watching above reports it. With no listener here,
  // what Node does next (its warning, the app's own listeners) is as it is
  // without this package.
  if (mode === "strict") return;

  // Node numbers the rejections it warns about, counting every one it raises
  // and not only those it warns about. So does this.
  let raised = 0;

  const onUnhandledRejection = (reason: unknown, promise?: unknown): void => {
    const others = othersOn("unhandledRejection", onUnhandledRejection);
    const alone = others.length === 0;
    // Node raises this event for its own promises. Promise libraries raise it
    // for theirs (Bluebird, Q), and anything can emit it by hand. What Node
    // would have done next applies to Node's own only.
    const nodes = Object.prototype.toString.call(promise) === "[object Promise]";
    if (nodes) raised += 1;

    if (!alone || !nodes || mode !== "throw" || ending) {
      // Something else decides what happens to the process: a listener of the
      // app's or its framework's, the mode Node was started in, the library
      // whose promise it was, or a crash already on its way out. This one is
      // reported and nothing more.
      expectAgain(reason, reportAll(reason, false));
      if (alone && !nodes) {
        // A library that raises this event for its own promises says so itself
        // when nobody listens (Bluebird prints this line). This listener
        // counts as somebody, so the line is printed here.
        console.error(`Unhandled rejection ${textOf(reason)}`);
      } else if (alone && mode === "warn-with-error-code") {
        // In this mode Node warns, twice, and sets the exit code when nobody
        // listens for unhandled rejections. This listener counts as somebody,
        // so it does both in Node's place.
        process.exitCode = 1;
        for (const text of [
          textOf(reason),
          "Unhandled promise rejection. This error originated either by " +
            "throwing inside of an async function without a catch block, or by " +
            "rejecting a promise which was not handled with .catch(). To " +
            "terminate the node process on unhandled promise rejection, use " +
            "the CLI flag `--unhandled-rejections=strict` (see " +
            "https://nodejs.org/api/cli.html#cli_unhandled_rejections_mode). " +
            `(rejection id: ${raised})`,
        ]) {
          try {
            process.emitWarning(text, "UnhandledPromiseRejectionWarning");
          } catch {
            // A warning that cannot be given is not worth a crash.
          }
        }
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

    // Node's default mode, one of Node's own promises, and no listener for
    // rejections but this one. Without this package Node would now raise the
    // rejection as an uncaught exception, so that is what becomes of it.
    const error = asUncaught(reason);
    if (othersOn("uncaughtException", hold).length > 0) {
      // The app listens for uncaught exceptions: it gets this one, as it would
      // have, and decides what happens next. Every time, not only the first.
      expectAgain(error, reportAll(reason, false));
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
