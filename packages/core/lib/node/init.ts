import type { LogFunction, LogActivityFunction } from "../log";
import { logAndWait } from "../log";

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

type Reporter = (thrown: unknown, last: boolean) => Promise<void>;

// One set of hooks per process, however many copies of this package it has
// loaded (two versions in node_modules is enough). Each copy adds its reporter
// here; only the first installs the listeners. Two sets would each see the
// other as "the app's own listener", report, and leave a crashed process up.
const SHARED = Symbol.for("catch.dev/process-hooks");

/**
 * The mode Node was started in for unhandled rejections. In all but the
 * default ("throw") and "strict", Node itself keeps the process running.
 */
function rejectionMode(): string {
  const args = [
    ...(process.env.NODE_OPTIONS ?? "").split(/\s+/),
    ...(process.execArgv ?? []),
  ];
  let mode = "throw";
  for (let i = 0; i < args.length; i++) {
    const equals = args[i].indexOf("=");
    // Node takes underscores for dashes in the names of its options.
    const name = (equals < 0 ? args[i] : args[i].slice(0, equals)).replace(/_/g, "-");
    if (name !== "--unhandled-rejections") continue;
    const value = equals < 0 ? args[i + 1] : args[i].slice(equals + 1);
    if (value) mode = value;
  }
  return mode;
}

/** What Node throws for a promise rejected with something that is not an Error. */
function asUncaught(reason: unknown): unknown {
  if (reason instanceof Error) return reason;
  let text: string;
  try {
    text = typeof reason === "string" ? reason : JSON.stringify(reason);
  } catch {
    text = String(reason);
  }
  const error = new Error(
    `Unhandled promise rejection. The promise rejected with the reason: ${text}`,
  ) as Error & { code?: string };
  error.code = "ERR_UNHANDLED_REJECTION";
  return error;
}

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
  const reportAll = (thrown: unknown, last: boolean): Promise<unknown> =>
    Promise.all(all.map((report) => report(thrown, last)));

  let ending = false;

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
      setImmediate(() => {
        throw error;
      });
    };
    const giveUp = setTimeout(rethrow, LAST_REPORT_MS);
    void sent.then(rethrow, rethrow);
  };

  // Whether anyone else is listening is settled before any listener runs: a
  // listener added with `once` has already removed itself by the time ours is
  // called, and an app that shuts down gracefully from one would be cut off.
  let othersListening = false;
  process.on("uncaughtExceptionMonitor", () => {
    othersListening = process.listenerCount("uncaughtException") > 1;
  });

  const onUncaughtException = (error: unknown, origin?: string): void => {
    const ours = !othersListening && !ending;
    // The one case that cannot be reported. In "strict" mode Node raises an
    // unhandled rejection as an uncaught exception at once, and a fetch
    // started in that process afterwards never leaves (Node 22.13 and 22.19;
    // tried from the listener, from a timer and with fetch already used).
    // Waiting for it would hold a crashed process up for nothing.
    const unsendable =
      origin === "unhandledRejection" && rejectionMode() === "strict";
    const sent = unsendable ? Promise.resolve() : reportAll(error, ours);
    if (ours) handBack(error, sent);
  };
  process.on("uncaughtException", onUncaughtException);

  // Put first in line for the same reason: so that the count below includes
  // the listeners that are about to remove themselves.
  const onUnhandledRejection = (reason: unknown): void => {
    const mode = rejectionMode();
    // Node raises it as an uncaught exception before coming here, and that
    // path has reported it.
    if (mode === "strict") return;
    const othersListening = process.listenerCount("unhandledRejection") > 1;
    // Without this listener, and in Node's default mode, the rejection would
    // have ended the process.
    const ours = !othersListening && mode === "throw" && !ending;
    const sent = reportAll(reason, ours);
    if (ours) {
      handBack(asUncaught(reason), sent);
    } else if (!othersListening && mode === "warn-with-error-code") {
      // In this mode Node warns and sets the exit code when nobody listens
      // for unhandled rejections. This listener counts as somebody, so it
      // does both in Node's place.
      process.exitCode = 1;
      const text =
        reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
      process.emitWarning(text, "UnhandledPromiseRejectionWarning");
    }
  };
  if (typeof process.prependListener === "function") {
    process.prependListener("unhandledRejection", onUnhandledRejection);
  } else {
    process.on("unhandledRejection", onUnhandledRejection);
  }
};
