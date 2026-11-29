import type { LogFunction, LogActivityFunction } from "../log";
import { logAndWait } from "../log";
import { builtin } from "./builtin.js";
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
// itself away and hands the same error back. Node, finding no listener, does
// what it always does. When the app, its framework or its process manager
// listens, what happens next is theirs to decide, and this package only
// reports.
//
// The same question is asked about unhandled rejections. With no listener for
// `unhandledRejection`, Node (in its default mode) raises the rejection as an
// uncaught exception; with one, it does nothing more. Promise libraries ask
// too, for their own promises, and print the rejection themselves when nobody
// listens. Earlier versions always listened, and did in Node's place what Node
// would have done. That is a copy of Node, and each review found another case
// where the copy was wrong: a library's promise taken for one of Node's, a
// test runner that passes the event on by hand, a line printed that nobody
// would have printed.
//
// So this package listens for rejections only while something else does. The
// answer to the question is then "yes" with it or without it, and all it does
// is report. While nothing else listens it is not a listener either: Node
// raises the rejection as an uncaught exception, and that is watched like any
// other.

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
// `unhandledRejection` listener (see onRejection).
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
function othersOn(event: string, ours?: Listener, oursIsOn = false): Listener[] {
  try {
    return (process.listeners(event as "uncaughtException") as Listener[]).filter(
      (listener) =>
        listener !== ours && listener.name !== "domainUncaughtExceptionClear",
    );
  } catch {
    // `process.listeners` has been replaced by something that fails. This is
    // called from where Node deals with a crash, and an error thrown in there
    // ends the process with that error in place of the app's own. How many
    // listeners there are can still be asked.
    try {
      const others = process.listenerCount(event) - (oursIsOn ? 1 : 0);
      return others > 0 ? [unseen] : [];
    } catch {
      // Not to be known. Taken as "somebody is listening", so that nothing
      // about the process is decided here.
      return [unseen];
    }
  }
}

/** Stands for listeners that are there but could not be looked at. */
const unseen: Listener = function unseen() {};

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/**
 * Node's own test for a rejection reason that it raises as it is: an object
 * with a stack of its own. Anything else it wraps in an error of its own.
 */
const isErrorLike = (value: unknown): boolean =>
  isObject(value) && Object.prototype.hasOwnProperty.call(value, "stack");

/** Whether the app has taken uncaught exceptions over altogether. */
const captured = (): boolean =>
  typeof process.hasUncaughtExceptionCaptureCallback === "function" &&
  process.hasUncaughtExceptionCaptureCallback();

/** Whether the process is already on its way out. */
const exiting = (): boolean =>
  (process as { _exiting?: unknown })._exiting === true;

/**
 * What a rejection that Node raised as an uncaught exception is reported as.
 *
 * A reason that is an error is raised as it is. For anything else Node raises
 * an error of its own, whose message says what kind of thing the reason was
 * ("#<Object>") or, for a string, the string. That part is the event: the
 * sentence around it is the same for every rejection there is.
 */
function reasonOf(error: unknown): unknown {
  try {
    if (!isObject(error)) return error;
    const { code, message } = error as { code?: unknown; message?: unknown };
    if (code !== "ERR_UNHANDLED_REJECTION" || typeof message !== "string") return error;
    const found = /The promise rejected with the reason "([\s\S]*)"\.$/.exec(message);
    return found ? found[1] : error;
  } catch {
    return error;
  }
}

/** An error, about as Node prints one that ends the process. */
function printed(error: unknown): string {
  try {
    if (!isObject(error) && typeof error !== "function") return String(error);
    const util = builtin<typeof import("node:util")>("node:util");
    if (util) return util.inspect(error);
  } catch {
    // Printed some other way, below.
  }
  try {
    const stack = isObject(error) ? (error as { stack?: unknown }).stack : undefined;
    return typeof stack === "string" ? stack : String(error);
  } catch {
    return "Error";
  }
}

/** Write a line to stderr before anything else happens. */
function say(text: string): void {
  try {
    const fs = builtin<typeof import("node:fs")>("node:fs");
    if (fs) {
      fs.writeSync(2, `${text}\n`);
      return;
    }
  } catch {
    // Said some other way, below.
  }
  try {
    console.error(text);
  } catch {
    // Nowhere to say it.
  }
}

/**
 * Whether a promise is one of the runtime's own, and not a promise library's
 * object. Only asked on Bun (see onRejection).
 */
function isOwnPromise(value: unknown): boolean {
  const types = builtin<typeof import("node:util")>("node:util")?.types;
  if (types && typeof types.isPromise === "function") return types.isPromise(value);
  return Object.prototype.toString.call(value) === "[object Promise]";
}

/**
 * What Node's warning about an unhandled rejection said, as something to
 * report: an error's stack, or what kind of thing the reason was.
 */
function fromWarning(text: string): unknown {
  if (!/\n\s+at /.test(text)) return text;
  // The first line is the error's name, then (for Node's own errors) its code
  // in brackets, then the message.
  const firstLine = text.split("\n", 1)[0];
  const message = firstLine.replace(/^[A-Za-z_$][\w$.]*(?: \[[^\]]*\])?: /, "");
  return { message, stack: text };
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
  const reportAll = (thrown: unknown, last: boolean): Promise<unknown> => {
    const seen = new Set<string>();
    return Promise.all(all.map((report) => report(thrown, last, seen)));
  };

  const mode = rejectionMode();
  const NOTHING = {};
  // True from the moment a crash is being handed back (see handBack).
  let ending = false;
  // The error that was handed back, while it is on its way round again.
  let returned: unknown = NOTHING;
  // The crash `hold` was made a listener for, and where Node said it came from.
  let awaited: unknown = NOTHING;
  let awaitedOrigin = "uncaughtException";
  // Whether `hold` is a listener right now.
  let holding = false;

  // Rejections that were reported and may yet come round as uncaught
  // exceptions: an app's own listener may throw the reason again. The
  // exception is then the same event as the rejection. It is not reported a
  // second time, and the report already on its way is the one that is waited
  // for.
  type Expected = { sent: Promise<unknown> };
  const comingRound = new Map<object, Expected[]>();
  const expectAgain = (error: unknown, sent: Promise<unknown>): void => {
    if (!isObject(error)) return;
    const expected: Expected = { sent };
    const list = comingRound.get(error);
    if (list) list.push(expected);
    else comingRound.set(error, [expected]);
    // Whatever throws it again does so within this turn of the event loop or
    // the next. After that the same error object turning up is a new event: an
    // app may well throw one error twice.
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
    if (origin === "unhandledRejection" || mode === "strict") {
      // Node raised a rejection as this exception, or (in "strict" mode) may
      // be in the middle of dealing with one: an exception thrown by the
      // app's own listener for rejections comes from in there too, with the
      // origin of any other exception. A request started from inside Node's
      // handling of rejections can end the process with a failed assertion
      // (Node 22.13 to 22.19, in "strict" mode). So the report starts a turn
      // later.
      const what = origin === "unhandledRejection" ? reasonOf(error) : error;
      return new Promise((resolve) => {
        setImmediate(() => resolve(reportAll(what, last)));
      });
    }
    return reportAll(error, last);
  };

  // Bun ends the process over a rejection nobody listens for, as Node does,
  // but raises nothing first: there is no exception to watch for. So there
  // this package listens for rejections all the time, and holds one back
  // itself (see onRejection), until the first time it has handed one back.
  const bun = typeof process.versions?.bun === "string";
  const holdsRejections = bun && mode === "throw";
  let always = holdsRejections;

  // Whether this package is a listener for `unhandledRejection` right now, and
  // how it comes to be one or stops being one. Set up further down, where
  // rejections are.
  let listening = false;
  let settle = (): void => {};
  let othersForRejections = (): number => 0;

  /**
   * Whether a rejection with this reason, made now, would be raised again as
   * the same crash. Only then can a crash that came as a rejection go back as
   * one.
   *
   * Not everything Node raises with that origin went through its handling of
   * rejections: an ES module that fails as the program's entry point is raised
   * directly, in every mode, with whatever was thrown. Made into a rejection,
   * a string would come back wrapped in an error this package does not know
   * for its own; an error would go to the app's listener for rejections, which
   * Node never called for it; and where Node only warns about rejections or
   * ignores them, it would not come back at all. Each of those was a crashed
   * program that ended with exit code 0, or did not end.
   */
  const raisedAgain = (error: unknown): boolean => {
    if (!bun && !isErrorLike(error)) return false;
    if (mode === "strict") return true;
    return mode === "throw" && othersForRejections() === 0;
  };

  /**
   * The report is on its way: wait for it (not long), then stop being what
   * holds the process back and hand the error to Node again, from a fresh
   * turn of the event loop.
   */
  const handBack = (error: unknown, origin: string, sent: Promise<unknown>): void => {
    ending = true;
    let done = false;
    // The program runs on while the report is on its way, and may end itself
    // in that time: a shutdown handler that calls `process.exit(0)`, say.
    // Without this package it had ended already, with this error printed and
    // exit code 1. That much is still owed.
    const endedSomeOtherWay = (): void => {
      say(printed(error));
      process.exitCode = 1;
    };
    process.on("exit", endedSomeOtherWay);
    const giveBack = (): void => {
      if (done) return;
      done = true;
      clearTimeout(giveUp);
      setImmediate(() => {
        process.removeListener("exit", endedSomeOtherWay);
        // Taken away here, in the turn that hands the error back, and not when
        // the wait ended: a second crash in between would put `hold` back and
        // leave it there, and the error handed back would then be handled, by
        // `hold`, which does nothing with it. The crashed process stayed up,
        // with nothing printed.
        release();
        returned = error;
        // From here on a crash is a crash of its own, and no longer "a second
        // one while the first is on its way out". (A turn later was too late:
        // if something else has begun to listen, the process lives on, and
        // what goes wrong in its listener was swallowed.)
        ending = false;
        setImmediate(() => {
          // Only reached if the process outlives what follows: the same error
          // thrown again later is then a new event.
          returned = NOTHING;
        });
        if (origin === "unhandledRejection") {
          // On Bun this package's own listener is what held the rejection
          // back (see onRejection). With nobody else listening, it goes now.
          always = false;
          settle();
          if (raisedAgain(error)) {
            // It came as a rejection and goes back as one, so that it is
            // raised the way it was the first time: printed as a rejection
            // is, and with the same origin for whoever is told.
            void Promise.reject(error);
            return;
          }
        }
        throw error;
      });
    };
    const giveUp = setTimeout(giveBack, LAST_REPORT_MS);
    void sent.then(giveBack, giveBack);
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
    handBack(error, origin, report(error, origin, true));
  };
  /**
   * Run one of this package's listeners so that nothing it throws gets out.
   * They are called from where Node deals with a crash: an error thrown in
   * there ends the process with that error, and exit code 7, in place of the
   * app's own.
   */
  const quietly =
    (listener: Listener): Listener =>
    (...given: unknown[]): void => {
      try {
        listener(...given);
      } catch {
        // Nothing of this package's is worth that.
      }
    };
  const held = quietly(hold);
  const release = (): void => {
    if (!holding) return;
    process.removeListener("uncaughtException", held);
    holding = false;
  };

  // Node calls this first, for every uncaught exception, before any listener
  // for `uncaughtException`. Who is listening is settled here, while a
  // listener added with `once` is still in place: by the time a listener of
  // ours was called, it had taken itself away.
  const watch: Listener = (error: unknown, origin: string): void => {
    // This package's own throw, on its way to Node.
    if (Object.is(error, returned)) return;
    // Thrown while the process is already ending (by an `exit` listener).
    // There is no later turn of the event loop in which to hand anything back,
    // or for a report to leave in: held back, the error would be swallowed.
    if (exiting()) return;
    if (captured()) {
      // The app has taken uncaught exceptions over altogether (or a domain
      // with an error handler has): Node hands them this one and tells no
      // listener. Theirs to decide what becomes of the process.
      void report(error, origin, false);
      return;
    }
    if (othersOn("uncaughtException", held, holding).length > 0) {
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
    process.on("uncaughtException", held);
    holding = true;
    setImmediate(() => {
      // Node goes on to call `hold` at once. If it has not (this event was
      // emitted by hand, and no exception followed), there is nothing to hold.
      if (!Object.is(awaited, error)) return;
      awaited = NOTHING;
      if (!ending) release();
    });
  };
  process.on("uncaughtExceptionMonitor", quietly(watch));

  // In "strict" mode Node raises a rejection as an uncaught exception before
  // anything else, and the watching above reports it. With no listener here,
  // what Node does next (its warning, the app's own listeners) is as it is
  // without this package.
  if (mode === "strict") return;

  // In "warn" mode: the rejections this listener has reported whose warning
  // from Node is still to come.
  let heardAndWarned = 0;

  // The promises already heard about. One rejection can arrive twice: raised
  // again by hand, or by two routes at once (Next.js 16 can hold this listener
  // in its own list and on the process).
  const heard = new WeakSet<object>();

  const onRejection: Listener = (reason: unknown, promise?: unknown): void => {
    // An event with nothing in it. zone.js raises these (0.14 and later).
    if (reason === undefined && promise === undefined) return;
    if (isObject(promise)) {
      if (heard.has(promise)) return;
      heard.add(promise);
    }

    const others = othersOn("unhandledRejection", onRejection, listening);
    if (holdsRejections && always && !ending && others.length === 0 && isOwnPromise(promise)) {
      // Bun, and nobody else is listening: without this package the process
      // would now end. It is held back, by this listener being one, until the
      // report has left. Then this listener steps aside for good and the
      // rejection goes back to Bun. (If something else comes to listen later,
      // this listens again beside it.)
      handBack(reason, "unhandledRejection", reportAll(reason, true));
      return;
    }

    // Somebody else is listening: what becomes of the process is theirs to
    // decide.
    expectAgain(reason, reportAll(reason, false));
    // Told to warn, Node warns about this rejection as well as telling the
    // listeners. That warning is not a second event (see the end of this file).
    if (mode === "warn" && isOwnPromise(promise)) heardAndWarned += 1;

    if (
      others.length === 1 &&
      others[0].name === "filteringUnhandledRejectionHandler" &&
      (globalThis as unknown as Record<symbol, unknown>)[NEXT_REJECTION_FILTER] === true &&
      othersOn("unhandledRejection").includes(onRejection)
    ) {
      // Next.js 16: the one other listener is Next's own, which prints a
      // rejection when the app has no listener for it. It keeps the app's
      // listeners in a list of its own, and this one is in that list (it is
      // what `listeners()` answers with): counted as the app's, so Next stays
      // silent, and the line is printed here.
      try {
        console.error("Unhandled Rejection:", reason);
      } catch {
        // A reason that cannot be printed.
      }
    }
  };

  // True while this package itself adds or removes its listener, so that the
  // two listeners further down can tell that from somebody else's doing.
  let byUs = false;
  const add = (): void => {
    byUs = true;
    try {
      // First in line, so that the report is on its way before a listener
      // that ends the process is called.
      if (typeof process.prependListener === "function") {
        process.prependListener("unhandledRejection", onRejection);
      } else {
        process.on("unhandledRejection", onRejection);
      }
    } catch {
      // Not a listener, then.
    } finally {
      byUs = false;
    }
  };
  const remove = (): void => {
    byUs = true;
    try {
      process.removeListener("unhandledRejection", onRejection);
    } catch {
      // Still a listener, then, and nothing to be done about it from here.
    } finally {
      byUs = false;
    }
  };
  /** How often this package's listener is registered, where that can be seen. */
  const copies = (): number | undefined => {
    try {
      return (process.listeners("unhandledRejection") as Listener[]).filter(
        (listener) => listener === onRejection,
      ).length;
    } catch {
      return undefined;
    }
  };
  othersForRejections = (): number =>
    othersOn("unhandledRejection", onRejection, listening).length;

  // Listen if anything else does: once, and not at all otherwise. Whatever is
  // there is put right, also what this package did not do itself: a framework
  // that takes every listener away and puts them back (Next.js 16, when its
  // own is removed) registers this one a second time, and a copy left behind
  // when the others had gone would be the only listener, for good.
  settle = (): void => {
    const wanted = always || othersForRejections() > 0;
    const there = copies();
    if (there === undefined) {
      // Not to be seen: go by what this package did itself.
      if (wanted && !listening) add();
      else if (!wanted && listening) remove();
    } else {
      for (let surplus = there - (wanted ? 1 : 0); surplus > 0; surplus--) remove();
      if (wanted && there === 0) add();
    }
    listening = wanted;
  };

  process.on("newListener", (event: unknown, listener: unknown) => {
    if (event !== "unhandledRejection" || byUs) return;
    if (listener === onRejection) {
      // This package's listener, about to be registered by something else (a
      // framework putting back the listeners it took away). The copy that is
      // there goes first, so that there are never two; whether one is wanted
      // at all is looked at once this one is in place.
      remove();
      listening = true;
      process.nextTick(settle);
      return;
    }
    // Something else is about to listen for rejections (Node says so before
    // the listener is added): from then on this package can, too.
    if (!listening) {
      add();
      listening = true;
    }
  });
  process.on("removeListener", (event: unknown, listener: unknown) => {
    if (event !== "unhandledRejection" || byUs) return;
    if (listener === onRejection) {
      // Taken away by something that clears the listeners for this event.
      process.nextTick(settle);
      return;
    }
    // The last of the others may just have gone (a listener added with `once`
    // takes itself away before it is called). Then this package goes too:
    // alone, it would be the reason Node did nothing about the next rejection.
    settle();
  });
  settle();

  if (mode === "warn" || mode === "warn-with-error-code") {
    // Told to warn about rejections, Node raises no exception for one, and
    // while nothing else listens this package is not told either (it is not a
    // listener then: in "warn-with-error-code" mode it would be the reason
    // Node neither warned nor set the exit code, and in any mode the reason a
    // promise library kept its own rejections to itself). So the report is
    // made from the warning. Node gives two for each rejection: the reason (an
    // error's stack, or what kind of thing it was), then a general one, which
    // always comes and so marks the end of that rejection.
    let reason: string | undefined;
    process.on("warning", (warning: unknown) => {
      try {
        if (!isObject(warning)) return;
        const { name, message } = warning as { name?: unknown; message?: unknown };
        if (name !== "UnhandledPromiseRejectionWarning" || typeof message !== "string") return;
        if (!message.startsWith("Unhandled promise rejection. This error originated")) {
          reason = message;
          return;
        }
        const text = reason;
        reason = undefined;
        if (heardAndWarned > 0) {
          // Reported already, when the listener above was told of it.
          heardAndWarned -= 1;
          return;
        }
        if (text !== undefined) void reportAll(fromWarning(text), false);
      } catch {
        // A warning that cannot be read is not worth a crash.
      }
    });
  }
};
