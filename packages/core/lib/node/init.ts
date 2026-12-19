import type { LogFunction, LogActivityFunction } from "../log";
import { logAndWait } from "../log";
import { builtin } from "./builtin.js";
import { programEnds, programGoesOn, stopWaiting, whenSending } from "./fetch.js";
import { rejectionMode, rejectionModeGiven } from "./rejections.js";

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

// What marks this package's listener for 'beforeExit' on Bun, in whichever
// copy of it (see the end of the file).
const OUT_OF_WORK = Symbol.for("catch.dev/out-of-work");
const isOutOfWork = (listener: unknown): boolean =>
  typeof listener === "function" && OUT_OF_WORK in listener;

// On Bun, where each thread keeps what this package does as the thread ends
// itself, which each copy of the package adds to (see watchExit).
const ENDING = Symbol.for("catch.dev/ending");

// Next.js 16 sets this once it has put its own handler in front of every
// `unhandledRejection` listener (see onRejection).
const NEXT_REJECTION_FILTER = Symbol.for("next.unhandledRejectionFilter");

type Listener = (...args: any[]) => void;

/**
 * On Bun: the turn of the event loop that a crash being held back came in.
 * Bun, left to itself, ends the process over a crash only once that turn is
 * over: it prints the crash, runs what else is due in the turn, and prints
 * every other crash of the turn too. Those come here, with the reports of
 * them, and go back to Bun after the first. `handled`: for a rejection made
 * in the program's last callback, whether the app has handled it since (see
 * onRejection).
 */
type Turn = {
  after: { thrown: boolean; value: unknown; handled?: () => boolean }[];
  sent: Promise<unknown>[];
};

/**
 * On Bun: for a rejection made in the program's last callback, whether the
 * app has handled it, which is decided once the app's own listeners for
 * `beforeExit` have been told (see decide in init).
 */
type Verdict = { handled: boolean; decided: boolean };

/**
 * On Bun: where a crash came, which decides what Bun, left to itself, runs
 * after it (see handBack). In a turn of the event loop; as the program
 * started (an exception at the top level of its code), with no rest of its
 * turn; or once the event loop had run out of work, where this package has
 * Bun deal with a rejection that Bun deals with only after `beforeExit` (see
 * the end of this file).
 */
type Came = "inTurn" | "atStart" | "atEnd";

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

/**
 * Whether `listener` was called by the runtime itself, with nothing of a
 * program's below it. Bun calls a listener for `beforeExit` straight from its
 * event loop; `process.emit()` called by hand leaves itself and its caller
 * below. Counted whatever the app has made of how a stack is written
 * (`Error.prepareStackTrace`) and how much of one is kept
 * (`Error.stackTraceLimit`), and both are left as they were.
 */
function calledByTheRuntime(listener: Listener): boolean {
  const errors = Error as ErrorConstructor & {
    prepareStackTrace?: unknown;
    captureStackTrace?: (into: object, above?: Listener) => void;
  };
  if (typeof errors.captureStackTrace !== "function") return true;
  const prepare = errors.prepareStackTrace;
  const limit = errors.stackTraceLimit;
  try {
    errors.stackTraceLimit = 10;
    errors.prepareStackTrace = (_: unknown, frames: unknown[]) => frames.length;
    const into: { stack?: unknown } = {};
    errors.captureStackTrace(into, listener);
    return into.stack === 0;
  } catch {
    return true;
  } finally {
    try {
      errors.prepareStackTrace = prepare;
      errors.stackTraceLimit = limit;
    } catch {
      // Left as they could be.
    }
  }
}

/**
 * On Bun, the number of the timer or immediate made last, by anyone: Bun
 * numbers setTimeout, setInterval and setImmediate in one sequence, as they
 * are made, and a timer turns into its number (Bun 1.3). Asked of a timer of
 * this package's, cleared at once, so never run. Not a number where that
 * cannot be had.
 */
function newestTimer(): number {
  try {
    const probe = setTimeout(() => {}, 0);
    clearTimeout(probe);
    const number = Number(probe);
    return Number.isSafeInteger(number) ? number : NaN;
  } catch {
    return NaN;
  }
}

/** Whether `ours` is the last listener for `event`, the one told last. */
function lastOn(event: string, ours: Listener): boolean {
  try {
    const all = process.listeners(event as "exit") as Listener[];
    return all[all.length - 1] === ours;
  } catch {
    return false;
  }
}

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/**
 * Node's own test for a rejection reason that it raises as it is: an object
 * with a stack of its own. Anything else it wraps in an error of its own.
 */
const isErrorLike = (value: unknown): boolean =>
  isObject(value) && Object.prototype.hasOwnProperty.call(value, "stack");

/** Whether this is Bun, which runs this build as Node does. */
const bun = typeof process !== "undefined" && typeof process.versions?.bun === "string";

/**
 * Run `job` once the code that is running now is done.
 *
 * On Bun from a microtask, not process.nextTick: once a program has used that,
 * Bun runs what its listeners for 'beforeExit' queue (an async one's code
 * after its first `await`), which it never runs otherwise (Bun 1.3), and this
 * package is not to be what makes it. On Node from process.nextTick: Node
 * 22.13 and later throw from queueMicrotask while they raise the second and
 * later rejections of a turn.
 */
const soon = (job: () => void): void => {
  if (bun) queueMicrotask(job);
  else process.nextTick(job);
};

/**
 * Have Bun write out an error's stack now, for a report that starts later.
 *
 * Bun writes the text of a stack the first time it is asked for it. Once it
 * has dealt with a program that failed as it started (a top-level `await` that
 * rejected), what it writes from then on starts with "Error" and leaves the
 * message out. Asked for at once, the stack is whole, and stays so.
 */
const stackNow = (value: unknown): void => {
  if (!bun || !isObject(value)) return;
  try {
    void (value as { stack?: unknown }).stack;
  } catch {
    // A stack that cannot be read is reported as it is.
  }
};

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

/**
 * An uncaught error as Bun prints one thrown from process.nextTick, where the
 * package hands a crash back (see handBack). An error: its line of source,
 * then `error:` and the frames, which is how Bun.inspect writes it. Any other
 * value: `error:` and the value, then the value as Bun shows it.
 */
function bunsWay(error: unknown, inspect: (value: unknown) => unknown): string {
  if (isErrorLike(error)) return String(inspect(error));
  const shown = typeof error === "string" ? error : String(inspect(error));
  if (isObject(error) || typeof error === "function") return `error\n${shown}`;
  const said = typeof error === "symbol" ? (error.description ?? "") : String(error);
  return `error: ${said}\n${shown}`;
}

/**
 * Print an error to stderr, about as Node prints one that ends the process,
 * and before anything else happens.
 */
function sayError(error: unknown): void {
  try {
    const fs = builtin<typeof import("node:fs")>("node:fs");
    const util = builtin<typeof import("node:util")>("node:util");
    const inspect = bun
      ? (globalThis as { Bun?: { inspect?: unknown } }).Bun?.inspect
      : undefined;
    if (fs && typeof inspect === "function") {
      fs.writeSync(2, `${bunsWay(error, inspect as (value: unknown) => unknown)}\n`);
      return;
    }
    if (fs && util) {
      const text =
        !isObject(error) && typeof error !== "function"
          ? String(error)
          : util.inspect(error);
      fs.writeSync(2, `${text}\n`);
      return;
    }
  } catch {
    // Said some other way, below.
  }
  try {
    // Node before 20.16 and 22.3 hands out no module of its own (see
    // builtin). `console.error` prints an error the way Node itself does.
    console.error(error);
  } catch {
    // Nowhere to say it.
  }
}

// What the runtime's own promises inherit from, whatever the global `Promise`
// is by now: a library may have replaced it (zone.js does, and so does an app
// that makes Bluebird the global one), but an async function always returns
// one of the runtime's.
let ownPromises: object | null | undefined;
const ownPromisePrototype = (): object | null => {
  if (ownPromises === undefined) {
    try {
      ownPromises = Object.getPrototypeOf((async () => {})()) as object | null;
    } catch {
      ownPromises = null;
    }
  }
  return ownPromises;
};

/**
 * Whether a promise is one of the runtime's own, and not a promise library's
 * object.
 */
function isOwnPromise(value: unknown): boolean {
  const types = builtin<typeof import("node:util")>("node:util")?.types;
  if (types && typeof types.isPromise === "function") return types.isPromise(value);
  // Node before 20.16 and 22.3 hands out no module of its own this way. What
  // a promise says it is proves nothing (a library's says "Promise" too);
  // what it inherits from does.
  const prototype = ownPromisePrototype();
  return (
    prototype !== null &&
    isObject(value) &&
    Object.prototype.isPrototypeOf.call(prototype, value)
  );
}

/**
 * Reject a promise with `error` and leave it unhandled, for the runtime to
 * find. The promise is an async function's, which is the runtime's own
 * whatever the global `Promise` is by now: a library's promise would tell the
 * library, which prints the rejection and lets the process run on.
 */
function rejectForTheRuntime(error: unknown): Promise<never> {
  return (async () => {
    throw error;
  })();
}

/** Throw `error`, from a callback of process.nextTick (see handBack). */
function throwAgain(error: unknown): never {
  throw error;
}

/**
 * Whether this is the process's main thread, and not a worker thread. On Bun
 * as Bun says it: a program that has loaded node:worker_threads counts as one
 * that has used process.nextTick (see soon).
 */
function mainThread(): boolean {
  const bunSays = (globalThis as { Bun?: { isMainThread?: unknown } }).Bun?.isMainThread;
  if (typeof bunSays === "boolean") return bunSays;
  return (
    builtin<{ isMainThread?: unknown }>("node:worker_threads")?.isMainThread !== false
  );
}

/** On Bun: what is done as a thread ends itself (see watchExit). */
type Ending = {
  /** What each copy of this package does then. */
  told: Array<() => void>;
  /** What each copy does where the thread did not end after all. */
  goOn: Array<() => void>;
  /** Puts this package's process.reallyExit back in front. */
  keepOnTop: () => void;
  /** The thread ends with exit code 1, whatever code it is given (see endWithOne). */
  withOne: () => void;
  /**
   * Whether the app's process.exit() is running. What is thrown now goes back
   * into it: a listener for 'exit' threw it, or a process.exit() of a
   * listener's that what it runs failed.
   */
  running: () => boolean;
  /** Whether a listener for 'exit' of the app's is what ends the thread. */
  byListener: () => boolean;
  /** Whether this package is telling the listeners for 'exit' (see tell). */
  telling: () => boolean;
};

/**
 * On Bun: what is done as a thread, the main one or a worker, ends itself. Put
 * in place once in each thread, however many copies of this package there
 * are: each adds what it does to the first's (see ENDING). Bun's
 * process.exit() ends a thread through process.reallyExit, as the process has
 * it at that moment, whichever process.exit the app calls: also one that it
 * took before init() ran (`const { exit } = process`, an import from
 * 'node:process', a bound copy), and not one that a test runner put in its
 * place and that does not end the thread (Bun 1.3). This package's
 * process.reallyExit:
 *
 * - Tells the thread's listeners for 'exit' where Bun did not, with the code
 *   given, as Bun tells them. Bun 1.3 tells them only in the first thread of a
 *   process to end, the main thread included, where a worker thread counts
 *   once it has listened for any event of the process (as this package's
 *   does), and sets process._exiting as it tells them. Where there are none,
 *   it tells nobody and leaves process._exiting as it was, and so does this
 *   package. It tells them as Bun does, with Bun's own process.emit: not with
 *   one that a library put on the process in its place (signal-exit does),
 *   which Bun does not call. Whether to tell them is decided once in a
 *   thread, by the first of this package's process.reallyExit to run, as Bun
 *   tells them only the first time a thread ends itself, also where none
 *   listened then: a library's handler that runs before the next one
 *   (signal-exit's do) may add a listener, which Bun would not tell, and where
 *   the thread does not end after all (below), process._exiting is put back as
 *   it was, as Bun leaves it in such a thread, and they are not told again.
 *   (What a listener throws: see watch, in init(). A thread that runs out of
 *   work ends with no process.reallyExit, and its listeners are not told.)
 * - Gives up this package's requests that are still on their way, and starts
 *   none from then on (see programEnds): Bun 1.3 does not end a worker that
 *   ends itself once it has run out of work while a request is open, and then
 *   tells its listeners for 'beforeExit' again. A thread that ends itself while
 *   it has work to do ends at once, as on Node: what had not left by then
 *   never does. Where what it hands on to throws, the thread does not end, and
 *   the error goes on as a crash of the app's: requests are started again (see
 *   programGoesOn), so that it is reported. (Where this package holds a crash
 *   then, see the goOn hook in init().)
 * - Does what `own` asks for, in the copy of this package that installed
 *   the hooks: in a worker thread, prints a crash that is held while its
 *   report leaves, and ends the worker with exit code 1 (see handBack). Also
 *   where a listener for 'exit' that ends the thread itself is told before
 *   this package's.
 * - Ends the thread with exit code 1 where this package asks for it (see
 *   endWithOne), also where it is called again: Bun ends a worker with the
 *   code of the last call, and a listener for 'exit' that calls process.exit()
 *   makes one before Bun's own.
 *
 * A library may put a process.reallyExit of its own in front of it, one that
 * calls the process.reallyExit the library took as it loaded: signal-exit,
 * which execa and write-file-atomic use, does that the first time it is asked
 * to do something as the process ends, and what it calls is Bun's own where
 * it loaded before init(). So this package puts one of its own back in front
 * (see keepOnTop) as process.exit() is called, as a request of this package's
 * starts (see whenSending: also for a process.exit taken before init() ran,
 * which does not pass through this package's), and where it asks for exit
 * code 1. Each of those hands on to what it was put in front of, as Bun has
 * them all call each other without this package: two versions of signal-exit
 * loaded after init(), with a request of this package's between them, each
 * run what they were given.
 */
function watchExit(own?: () => number | undefined): Ending | undefined {
  if (!bun) return undefined;
  try {
    const shared = globalThis as unknown as Record<symbol, Ending | undefined>;
    const there = shared[ENDING];
    if (there) {
      if (Array.isArray(there.told)) there.told.push(programEnds);
      if (Array.isArray(there.goOn)) there.goOn.push(programGoesOn);
      if (typeof there.keepOnTop === "function") whenSending(there.keepOnTop);
      return there;
    }
    type Call = (this: unknown, ...given: unknown[]) => unknown;
    const host = process as unknown as { reallyExit?: unknown; exit?: unknown; _exiting?: unknown };
    const first = host.reallyExit;
    const exitBefore = host.exit;
    const inherited = (Object.getPrototypeOf(process) as { emit?: unknown } | null)?.emit;
    const emit = typeof inherited === "function" ? inherited : process.emit;
    if (typeof first !== "function" || typeof exitBefore !== "function") return undefined;
    if (typeof emit !== "function") return undefined;
    const listened = (): boolean => {
      try {
        return process.listenerCount("exit") > 0;
      } catch {
        return true;
      }
    };
    let one = false;
    // How many of the app's calls to process.exit() are running (see host.exit
    // below), and how many times this package is telling the listeners for
    // 'exit' (see tell).
    let exits = 0;
    let telling = 0;
    // Whether this package has decided whether to tell the listeners for
    // 'exit' in this thread (see inFront).
    let toldThem = false;
    const told: Array<() => void> = [programEnds];
    const goOn: Array<() => void> = [programGoesOn];
    const ours = new WeakSet<object>();
    /**
     * Tells the listeners for 'exit' in Bun's place, with Bun's own
     * process.emit: what a listener throws is an uncaught exception, and the
     * next is told, as where Bun tells them itself (see watch, in init()).
     */
    const tell = (code: unknown): void => {
      telling += 1;
      try {
        emit.call(process, "exit", code);
      } finally {
        telling -= 1;
      }
    };
    /**
     * A process.reallyExit of this package's, in front of `below`. One further
     * down, which `below` calls in turn, does the same again: each step is
     * done once however often it is asked for, and whether to tell the
     * listeners for 'exit' only by the first.
     */
    const inFront = (below: Call): Call => {
      const ending = function (this: unknown, ...given: unknown[]): unknown {
        // Whether this call set process._exiting, as it told the listeners.
        let setIt = false;
        if (!toldThem && host._exiting === false) {
          // Bun tells them the first time the thread ends itself, and at no
          // later time, also where none listened then.
          toldThem = true;
          if (listened()) {
            setIt = true;
            host._exiting = true;
            tell(given[0]);
          }
        }
        for (const end of told) {
          try {
            end();
          } catch {
            // Then as that copy would have it.
          }
        }
        try {
          if (own?.() === 1) one = true;
        } catch {
          // Then with the code given.
        }
        try {
          return below.apply(this, one ? [1] : given);
        } catch (error) {
          if (setIt) host._exiting = false;
          for (const back of goOn) {
            try {
              back();
            } catch {
              // Then as that copy would have it.
            }
          }
          throw error;
        }
      };
      ours.add(ending);
      return ending;
    };
    const keepOnTop = (): void => {
      try {
        const now = host.reallyExit;
        if (typeof now !== "function" || ours.has(now)) return;
        host.reallyExit = inFront(now as Call);
      } catch {
        // Then where it is.
      }
    };
    host.reallyExit = inFront(first as Call);
    host.exit = function exit(this: unknown, ...given: unknown[]): unknown {
      keepOnTop();
      exits += 1;
      try {
        return (exitBefore as Call).apply(this, given);
      } finally {
        exits -= 1;
      }
    };
    const made: Ending = {
      told,
      goOn,
      keepOnTop,
      withOne: () => {
        one = true;
        keepOnTop();
      },
      running: () => exits > 0,
      // A process.exit() called in another, or while this package tells the
      // listeners.
      byListener: () => exits > 1 || telling > 0,
      telling: () => telling > 0,
    };
    shared[ENDING] = made;
    whenSending(keepOnTop);
    return made;
  } catch {
    // Then as Bun does it.
    return undefined;
  }
}

/**
 * What a reason is remembered by: the value itself, and for one that is no
 * object (a number, nothing at all) its text. The text is all the runtime
 * keeps of such a reason when it raises the rejection as an uncaught
 * exception ('The promise rejected with the reason "503"'), and the value is
 * what an app's listener throws again.
 */
const keyOf = (value: unknown): unknown =>
  isObject(value) || typeof value === "function" || typeof value === "string"
    ? value
    : String(value);

/**
 * Whether what the runtime said of a reason it raised is what it says of an
 * object: "#<Object>" or "[object Array]" on Node, "[object Object]" on Bun.
 */
const isObjectText = (text: unknown): boolean =>
  typeof text === "string" && /^(?:#<[^<>]*>|\[object [^\][]*\])$/.test(text);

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
    watchExit();
    return;
  }
  const all: Reporter[] = [logAndWait];
  shared[SHARED] = all;
  // process.exit as it was when this package started. On Bun it is what ends
  // a process over a crash that came where the event loop had run out of work
  // (see handBack): a test runner may have replaced it since, with one that
  // does nothing or throws, and Bun, left to itself, ends such a process
  // whatever process.exit is.
  const exitAsAtStart = process.exit;
  // In a worker thread on Bun, while a crash is held back: what is done as
  // the worker ends itself (see handBack).
  let exitAsked: (() => number | undefined) | undefined;
  // In the main thread on Bun, while crashes are held back: what each does as
  // the program ends itself (see printOwed in handBack).
  const printAtExit = new Set<() => void>();
  // On Bun, while crashes are held back: what each does where the thread
  // began to end and did not, after all (see notEnded in handBack).
  const whenNotEnded = new Set<() => void>();
  // On Bun: an error went uncaught once the thread had begun to end, and
  // nothing takes it. Bun ends the thread over it, with exit code 1 (see
  // watch).
  let endingOverIt = false;
  // On Bun: the thread began to end itself while a crash was held, and did
  // not end (see the goOn hook below).
  let ended = false;
  // On Bun: what is done as a thread ends itself (see watchExit).
  const ourExit = watchExit(() => {
    for (const print of printAtExit) print();
    return exitAsked?.();
  });
  // On Bun: whether a call that ends the thread is running, and whether a
  // listener for 'exit' of the app's is what ends it (see watchExit).
  const endRunning = (): boolean => {
    try {
      return ourExit?.running() === true;
    } catch {
      return false;
    }
  };
  const endedByListener = (): boolean => {
    try {
      return ourExit?.byListener() === true;
    } catch {
      return false;
    }
  };
  const tellingThem = (): boolean => {
    try {
      return ourExit?.telling() === true;
    } catch {
      return false;
    }
  };
  // The exit code that the app has given, or 0.
  const theirs = (): number => {
    const code = Number(process.exitCode ?? 0);
    return Number.isInteger(code) ? code : 0;
  };
  const reportAll = (thrown: unknown, last: boolean): Promise<unknown> => {
    const seen = new Set<string>();
    return Promise.all(all.map((report) => report(thrown, last, seen)));
  };

  const mode = rejectionMode();
  const NOTHING = {};
  // What a crash waits for where no report of it could be started. An async
  // function's promise, so the runtime's own whatever `Promise` is by now.
  const nothingToWaitFor: Promise<unknown> = (async () => undefined)();
  // True from the moment a crash is being handed back (see handBack).
  let ending = false;
  // The error that was handed back, while it is on its way round again, and
  // whether it has been seen to come round.
  let returned: unknown = NOTHING;
  let cameBack = false;
  // On Bun: the crashes of its turn that were thrown again after it (see
  // handBack), until each has come round.
  const thrownAfterIt: unknown[] = [];
  // On Bun: while a crash is held back, the turn of the event loop it came in
  // (see handBack).
  let sameTurn: Turn | undefined;
  // On Bun: whether the event loop has run out of work ('beforeExit'), until
  // something runs again (see the end of this file).
  let loopDone = false;
  // On Bun: whether this package is having Bun deal with the rejections it
  // left waiting when the event loop ran out of work (see the end of this
  // file).
  let draining = false;
  // On Bun: for each crash held back as the event loop ran out of work, what
  // marks that the app's own listeners for 'beforeExit' have all been told of
  // it (see handBack and the end of this file).
  const toldAtEnd: Array<() => void> = [];
  // On Bun: the rejections among such crashes, each with what marks that the
  // app has handled it since (see onRejection).
  const whenHandled = new WeakMap<object, () => void>();
  // On Bun: what puts this package's listener for 'beforeExit' where it
  // belongs, once a listener has been added for it (see the end of this file).
  let putInPlace: (() => void) | undefined;
  // On Bun: as a crash held back where the event loop ran out of work is left
  // to the app's own listeners for 'beforeExit', the number of the newest timer
  // or immediate (see newestTimer); and whether they made any as they were
  // told (see decide).
  let newestBeforeTelling: number | undefined;
  let startedWhileTold = false;
  // On Bun: once what came where the event loop had run out of work has been
  // dealt with, how the process ends the next time it runs out of work (see
  // handBack and the end of this file): with `code`, before the app's own
  // listeners for 'beforeExit' are told again ("before"), or once they have
  // been told ("after"). Unset, it goes on as it does without this package.
  let atEndNext: { code: () => number; when: "before" | "after" } | undefined;
  // Bun, left to itself, tells the app's listeners for 'beforeExit' once, and
  // again only after work that they started. What this package did since is
  // work too (a report, a turn of the event loop), and once it is done they
  // would be told again where they started nothing: so the process ends as
  // soon as it runs out of work, before they are. Unless something of the
  // app's still keeps it going then (what they started, a server): a timer
  // that does not keep the process going runs only if something else does.
  // (Bun runs it only where that is more than a few milliseconds off: work
  // that ends sooner is taken for none.) Then the process goes on as it does
  // without this package (`busy` "goOn"), or, after a crash ("after"), it
  // ends once those listeners have been told again, as Bun ends it. So too
  // where they made a timer or an immediate as they were told (`started`, see
  // decide), however soon it ran: a listener that works through a queue a
  // step at a time is told again after each step.
  const endSoon = (code: () => number, busy: "goOn" | "after", started = false): void => {
    if (started) {
      atEndNext = busy === "goOn" ? undefined : { code, when: "after" };
      return;
    }
    const next: { code: () => number; when: "before" | "after" } = { code, when: "before" };
    atEndNext = next;
    try {
      const stillBusy = setTimeout(() => {
        if (atEndNext !== next) return;
        if (busy === "goOn") atEndNext = undefined;
        else next.when = "after";
      }, 0);
      (stillBusy as { unref?: () => unknown }).unref?.();
    } catch {
      // Then it ends as soon as it runs out of work.
    }
  };
  // Ends the process now, with process.exit as it was (see exitAsAtStart).
  // Should that not end it, the code is set at least.
  const endNow = (code: number): void => {
    process.exitCode = code;
    try {
      exitAsAtStart.call(process, code);
    } catch {
      // Then with that code, once nothing is left to run.
    }
  };
  // On Bun, from a listener for 'exit': the thread ends with exit code 1,
  // whatever code it was given. Bun takes the code from process.exit() before
  // it tells the listeners for 'exit', and does not look at process.exitCode
  // again: it ends the thread with process.reallyExit(code) once it has told
  // them all (Bun 1.3, whose process.exit() fails without it), and this
  // package's gives it 1 (see watchExit). Every listener is still told, with
  // the code given, also one added after this one.
  const endWithOne = (): void => {
    ourExit?.withOne();
  };
  // On Bun, once a crash that came where the event loop had run out of work
  // has been printed: the process ends with exit code 1, whatever ends it.
  // What the app's listeners for 'beforeExit' started may still end it with a
  // code of its own (process.exit(0) once a flush is done).
  const keepOne = (code?: unknown): void => {
    process.exitCode = 1;
    if (code !== 1) endWithOne();
  };
  // On Bun: what waits for the app's own listeners for 'beforeExit' to have
  // been told, for each rejection that the event loop ran out of work with
  // (see reportAtEnd).
  let waitingAtEnd: Array<() => void> = [];
  const decide = (): void => {
    // Whether the app's listeners made a timer or an immediate as they were
    // told (see endSoon): what their microtasks made has been made by now too.
    // Counted from the number of the newest one before they were told, and
    // that of one made here, the next after them. (This package makes none in
    // between: a line that they log is sent without a timer, see post().)
    if (newestBeforeTelling !== undefined) {
      startedWhileTold = newestTimer() - newestBeforeTelling > 1;
      newestBeforeTelling = undefined;
    }
    const waiting = waitingAtEnd;
    waitingAtEnd = [];
    for (const go of waiting) go();
  };
  // Bun, left to itself, deals with a rejection made in the program's last
  // callback once it has told those listeners, and one that they handled by
  // then (a `.catch` added there, Promise.allSettled over the work the app
  // started) is no crash: it passes, and nothing is printed. This package has
  // Bun deal with such rejections before it tells them, while a report can
  // still leave (see the end of this file), and decides in the first turn
  // after the telling: by then Bun has said which of them were handled
  // ('rejectionHandled'), also where the handling was after an `await`, and
  // none of what the listeners started has run. One that was handled is not
  // reported, and the program goes on as it does without this package. One
  // that was not is a crash, and its report leaves now.
  const reportAtEnd = (reason: unknown, verdict: Verdict): Promise<unknown> =>
    new Promise((resolve) => {
      const go = (): void => {
        verdict.decided = true;
        resolve(verdict.handled ? undefined : reportAll(reason, true));
      };
      try {
        if (waitingAtEnd.length === 0) setImmediate(decide);
        waitingAtEnd.push(go);
      } catch {
        // Then it is reported at once.
        go();
      }
    });
  // The crash `hold` was made a listener for, and where Node said it came from.
  let awaited: unknown = NOTHING;
  let awaitedOrigin = "uncaughtException";
  // Whether `hold` is a listener right now.
  let holding = false;

  /**
   * Reports on their way, each kept for two turns of the event loop under
   * what it reported, for when the same event turns up again in another
   * shape. It is then not reported a second time, and the report already on
   * its way is the one that is waited for.
   *
   * Kept by what was reported, whatever it is (see keyOf): a string or a
   * number that turns up again is taken for the one just reported. (Two
   * unrelated crashes with the same text in the same turn then count as one,
   * which is the cheaper mistake: kept by object only, every such reason was
   * reported twice.)
   */
  const forTwoTurns = () => {
    const kept = new Map<unknown, Promise<unknown>[]>();
    return {
      keep(value: unknown, sent: Promise<unknown>): void {
        const key = keyOf(value);
        const list = kept.get(key);
        if (list) list.push(sent);
        else kept.set(key, [sent]);
        // Whatever brings it round again does so within this turn of the
        // event loop or the next. After that the same error object turning up
        // is a new event: an app may well throw one error twice.
        setImmediate(() =>
          setImmediate(() => {
            const left = kept.get(key);
            if (!left) return;
            const at = left.indexOf(sent);
            if (at >= 0) left.splice(at, 1);
            if (left.length === 0) kept.delete(key);
          }),
        );
      },
      take(value: unknown): Promise<unknown> | undefined {
        const key = keyOf(value);
        const list = kept.get(key);
        if (!list) return undefined;
        const sent = list.shift();
        if (list.length === 0) kept.delete(key);
        return sent;
      },
    };
  };
  // Rejections that were reported and may yet come round as uncaught
  // exceptions: an app's own listener for rejections may throw the reason
  // again. The exception is then the same event as the rejection.
  const thrownAgain = forTwoTurns();
  // Rejections that this package gave back to Bun (see onRejection), which Bun
  // raises as uncaught exceptions where it was told to. They were reported
  // when they came.
  const givenBack = forTwoTurns();

  // In "strict" mode: the report of a rejection that the runtime has just
  // raised for a reason that is an object but no error, while it goes on to
  // tell the listeners for rejections about it (see report).
  let raisedJustNow: Promise<unknown> | undefined;

  /** Report what the runtime has raised as an uncaught exception. */
  const report = (error: unknown, origin: string, last: boolean): Promise<unknown> => {
    const rejection = origin === "unhandledRejection";
    const what = rejection ? reasonOf(error) : error;
    // A rejection raised by the runtime is an event of its own, also when it
    // has the reason of one reported a moment ago (one error can be rejected
    // twice), unless it is one that this package gave back. Only an exception
    // is taken for a rejection thrown again. (For a reason that is no error,
    // the runtime raises an error of its own, which says what the reason was.)
    let already: Promise<unknown> | undefined;
    if (rejection) {
      already = givenBack.take(error) ?? (what === error ? undefined : givenBack.take(what));
    } else {
      // Of an object reason the runtime's error keeps only what kind of
      // thing it was ("#<Object>"), and a listener that throws the reason
      // again throws the object: an object with no stack of its own thrown
      // first thing after the raise is that same rejection.
      const justNow = raisedJustNow;
      raisedJustNow = undefined;
      already =
        thrownAgain.take(error) ??
        (justNow !== undefined && isObject(error) && !isErrorLike(error) ? justNow : undefined);
    }
    if (already) return already;
    if (rejection || mode === "strict") {
      // The runtime raised a rejection as this exception, or (in "strict"
      // mode) may be in the middle of dealing with one: an exception thrown
      // by the app's own listener for rejections comes from in there too,
      // with the origin of any other exception. A request started from inside
      // Node's handling of rejections can end the process with a failed
      // assertion (Node 22.13 to 22.19, in "strict" mode). So the report
      // starts a turn later, with the stack as it is now.
      stackNow(what);
      const sent = new Promise<unknown>((resolve) => {
        setImmediate(() => resolve(reportAll(what, last)));
      });
      // In "strict" mode the runtime goes on to tell the listeners for
      // rejections about one it has raised: Bun always, Node when the process
      // lived through it (an app's listener for exceptions). One of them may
      // throw the reason again, and that is this same event.
      if (rejection && mode === "strict") {
        thrownAgain.keep(what, sent);
        // Whatever was taken for the rejection raised before this one is
        // over: the runtime has told the listeners about that one. (Node
        // raises all the rejections of a turn, and tells the listeners about
        // each, before it runs anything queued with process.nextTick.)
        raisedJustNow = undefined;
        if (
          what !== error &&
          isObjectText(what) &&
          othersOn("unhandledRejection").length > 0
        ) {
          // Only for a reason that was an object, and only while something
          // listens for rejections: nothing else can throw it again, and an
          // object thrown by anything else is an exception of its own.
          //
          // Until the runtime has told the listeners, which it does before it
          // runs anything queued with process.nextTick (and the cleanup that
          // an app's handler for exceptions queues that way comes after this).
          // Not queueMicrotask: Node 22.13 and later throw from it
          // (ERR_INVALID_ASYNC_ID) where they raise the second and later
          // rejections of one turn, and a report that throws is a crash that
          // is not handed back. Set only once its end is on its way.
          try {
            process.nextTick(() => {
              if (raisedJustNow === sent) raisedJustNow = undefined;
            });
            raisedJustNow = sent;
          } catch {
            // Then not at all.
          }
        }
      }
      return sent;
    }
    return reportAll(error, last);
  };

  // Bun, left to itself, ends the process over a rejection nobody listens
  // for, as Node does, but raises nothing first: there is no exception to
  // watch for. So there this package listens for rejections all the time, and
  // holds one back itself (see onRejection), until the first time it has
  // handed one back.
  //
  // Only where Bun is left to itself. Started with `--unhandled-rejections`,
  // Bun does what Node does in that mode (raises an exception first where the
  // mode says so, warns where it says so), and what is right for Node is
  // right there: a listener that is always on would take every rejection that
  // the app's own listener for exceptions is waiting for. With one
  // difference: Bun never says when a listener goes (it has no
  // `removeListener` event), so this package can be left as the only
  // listener, and finds that out only when a rejection comes (see
  // onRejection).
  const holdsRejections = bun && !rejectionModeGiven();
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
   *
   * Never on Bun, for what Bun itself raised: it wraps the error it made for
   * a reason that is no error in another one, each time round, and none of
   * them is the one that was handed back. That was a process that never
   * ended, and a report for every turn it took.
   */
  const raisedAgain = (error: unknown): boolean => {
    if (bun || !isErrorLike(error)) return false;
    if (mode === "strict") return true;
    return mode === "throw" && othersForRejections() === 0;
  };

  /**
   * The report is on its way: wait for it (not long), then stop being what
   * holds the process back and hand the error to the runtime again, from a
   * fresh turn of the event loop. `asRejection` is asked in that turn: whether
   * the error goes back as a rejection. Otherwise it is thrown. On Bun, the
   * other crashes of its turn go back after it (see Turn), and `came` says
   * where the crash came (see Came). `setsCode`: on Bun, the exit code is set
   * to 1 while it is held, as Bun sets it as it prints an exception.
   * `handledSince`: on Bun, whether the app has handled the rejection since,
   * in what its listeners for 'beforeExit' did (see onRejection).
   */
  const handBack = (
    error: unknown,
    sent: Promise<unknown>,
    asRejection: () => boolean,
    came: Came = "inTurn",
    setsCode = false,
    handledSince: () => boolean = () => false,
  ): void => {
    ending = true;
    let done = false;
    // Whether `done` was set as the thread ended itself (see asked), which it
    // may not do after all (see notEnded).
    let doneAtEnd = false;
    // On Bun, whether the thread began to end itself while the crash was held,
    // and did not (see notEnded).
    let didNotEnd = false;
    // On Bun, whether what is owed has been printed as the thread ends (see
    // endedSomeOtherWay, printOwed and asked).
    let printed = false;
    const crashedAt = Date.now();
    const turn: Turn | undefined = bun ? { after: [], sent: [] } : undefined;
    // Bun had run out of work: it ends the process when this turn is over,
    // whatever was started in it (see the end of this file).
    const lastTurn = loopDone;
    // A rejection that a worker thread made in its last callback. Bun drops
    // it: the worker ends as if nothing had happened, and its parent hears
    // nothing. Reported, and then dropped as Bun drops it.
    const dropped = came === "atEnd" && !mainThread();
    // Where the event loop had run out of work: whether Bun is still telling
    // the listeners for 'beforeExit' (see endedSomeOtherWay).
    let telling = came === "atEnd";
    if (telling) {
      toldAtEnd.push(() => {
        telling = false;
      });
    }
    const codeBefore = process.exitCode;
    if (setsCode) process.exitCode = 1;
    if (turn) {
      // A program that failed as it started has no rest of its turn: once Bun
      // has told the listeners, it ends the process and runs nothing more.
      // Where the event loop had run out of work, the turn is what is left of
      // `beforeExit`: the app's own listeners for it.
      if (came !== "atStart") {
        sameTurn = turn;
        setImmediate(() => {
          if (sameTurn === turn) sameTurn = undefined;
        });
      }
      // By the time this report is done, the others of its turn have come.
      const all = (): Promise<unknown> => Promise.all(turn.sent);
      sent = sent.then(all, all);
    }
    // What is still owed of the crash and of the others of its turn: all of
    // them, but for a rejection that the app has handled since, where the
    // event loop had run out of work (see onRejection). The crash comes first,
    // a rejection where the event loop had run out of work.
    const owed = (): Turn["after"] => {
      const left: Turn["after"] = handledSince()
        ? []
        : [{ thrown: came !== "atEnd", value: error }];
      for (const entry of turn?.after ?? []) if (!entry.handled?.()) left.push(entry);
      return left;
    };
    // The program runs on while the report is on its way, and may end itself
    // in that time: a shutdown handler that calls `process.exit(0)`, say.
    // Without this package it had ended already, with this error printed and
    // exit code 1. That much is still owed.
    const endedSomeOtherWay = (code?: unknown): void => {
      // On Bun, an 'exit' that somebody emitted by hand. Bun sets
      // process._exiting as it tells these listeners, and so does this package
      // where it tells them in Bun's place (see watchExit). Nothing is ending,
      // and the crash is handed back once its report is done.
      if (bun && (process as { _exiting?: unknown })._exiting === false) return;
      // In a worker thread on Bun, as where the worker ends itself (see
      // asked).
      if (bun && !mainThread()) {
        if (asked() !== undefined && code !== 1) endWithOne();
        return;
      }
      // Bun, left to itself, never deals with what came where the event loop
      // had run out of work if the program ends itself first, in a listener
      // for `beforeExit`; in a worker thread, it never deals with it at all.
      // Nothing is printed then, and the exit code is the program's. Only as
      // Bun tells those listeners: what they leave for later (an async one's
      // code after its first `await`) Bun runs only in a program that has used
      // process.nextTick, and the crash is then lost if that code ends the
      // process. It runs now because the report keeps the process going, and a
      // program that ends itself there still owes the crash, as on Node (named
      // in the README). Unless the app has handled the rejections there:
      // nothing is owed then, and of some, only what it has not handled.
      if (telling && turn && sameTurn === turn) return;
      // Bun 1.3 tells these listeners a second time where the app ends the
      // first thread of its process to end with a process.reallyExit() call
      // of its own, after this package has told them (see watchExit).
      if (bun && printed) return;
      const left = owed();
      if (left.length === 0) return;
      // In a worker thread, Node prints nothing of a crash: it ends the worker
      // with exit code 1 and tells its parent, whose Worker emits 'error'.
      // Thrown from the last listener for 'exit', the crash still is, once
      // this package has stepped aside as it does to hand it back. (Bun does
      // nothing with what a worker's listener for 'exit' does, but for a
      // throw, after which the parent never hears that the worker ended.)
      if (
        !bun &&
        !mainThread() &&
        !captured() &&
        othersOn("uncaughtException", held, holding).length === 0 &&
        lastOn("exit", endedSomeOtherWay)
      ) {
        done = true;
        clearTimeout(giveUp);
        process.removeListener("exit", endedSomeOtherWay);
        release();
        returned = error;
        cameBack = false;
        ending = false;
        process.exitCode = 1;
        // Thrown out of process.exit(), where the app can catch it (a
        // try/catch, a promise chain's .catch): the worker then ran on, its
        // crash neither printed nor handed back, and its parent never heard
        // that it ended. So, unless it has come round by then, it is thrown
        // again where nothing of the app's can catch it: from a microtask,
        // once the code that caught it is done (not from process.nextTick,
        // which does nothing once the process is exiting), and from
        // process.reallyExit, through which Node ends the worker, should that
        // code end it itself (a catch that calls process.exit() again, which
        // tells no listener a second time). Each sets exit code 1 again: Node
        // ends a worker that is already exiting with the code that was set.
        const again = (): void => {
          if (cameBack) return;
          process.exitCode = 1;
          throw error;
        };
        try {
          queueMicrotask(again);
        } catch {
          // Node 22.13 and later throw from it while they raise the second
          // and later rejections of a turn, where the app's own listener for
          // rejections can be what ends the worker. Then from the next turn.
          setImmediate(again);
        }
        const host = process as unknown as { reallyExit?: unknown };
        const reallyExit = host.reallyExit;
        if (typeof reallyExit === "function") {
          const instead = function (this: unknown, ...given: unknown[]): unknown {
            if (host.reallyExit === instead) host.reallyExit = reallyExit;
            again();
            try {
              return reallyExit.apply(this, given);
            } catch {
              // Node is ending the worker over the crash. Left to itself, it
              // ran a library's handlers (signal-exit's) as it told the
              // listeners for 'exit' then, and ignored what they threw; here,
              // they run from the library's process.reallyExit, which throws
              // what they threw, and a throw there ends the worker with exit
              // code 7. Called again, the library ends it: it runs its
              // handlers once.
              return reallyExit.apply(this, given);
            }
          };
          host.reallyExit = instead;
        }
        throw error;
      }
      printed = true;
      for (const { value } of left) sayError(value);
      // Still in the turn of the crash. Bun, left to itself, would have run
      // what ended the process too, and ended it with that code. Not where
      // Bun had run out of work: it ends the process with this crash then.
      if (turn && sameTurn === turn && !lastTurn) return;
      process.exitCode = 1;
      // Bun takes the code from process.exit() before it tells the listeners,
      // and does not look at process.exitCode again (see endWithOne).
      if (bun && code !== 1) endWithOne();
    };
    process.on("exit", endedSomeOtherWay);
    // In a worker thread on Bun, as the worker ends itself, as long as the
    // crash is held: from this package's listener for 'exit', or from its
    // process.reallyExit (see watchExit), whichever comes first. A listener
    // for 'exit' of the app's that is told first and ends the worker itself
    // makes the second come first. Bun, left to itself, had ended the worker
    // over the crash already, and told its parent, with none of its later
    // code run, what ends it included. So what is owed is printed, and the
    // worker ends with exit code 1. Its report is given up there if it has
    // not been answered, as everything else of this package's on its way (see
    // programEnds), and its parent hears no 'error'.
    const asked = (): number | undefined => {
      // A rejection made in the worker's last callback, which Bun drops: the
      // worker ends with its own code, and nothing is printed. Such a worker
      // has no listener for 'beforeExit' of the app's (see putInPlace), so
      // nothing of the app's ends it there. Its parent may, with terminate():
      // Bun then tells the listener for 'exit' once the worker is done.
      if (done || dropped) return undefined;
      const left = owed();
      if (left.length === 0) return undefined;
      done = true;
      doneAtEnd = true;
      printed = true;
      clearTimeout(giveUp);
      process.removeListener("exit", endedSomeOtherWay);
      for (const { value } of left) sayError(value);
      process.exitCode = 1;
      return 1;
    };
    if (bun && !mainThread()) exitAsked = asked;
    // In the main thread on Bun, as the program ends itself while the crash
    // is held, where this package's listener for 'exit' has not printed what
    // is owed: a listener for 'exit' of the app's that Bun tells first and
    // that ends the program itself (a process.exit(7) of its own) leaves the
    // others untold. Bun, left to itself, had printed the crash, and ended the
    // process with the code that listener gave. So does this package.
    const printOwed = (): void => {
      if (done || printed) return;
      if (telling && turn && sameTurn === turn) return;
      const left = owed();
      if (left.length === 0) return;
      printed = true;
      for (const { value } of left) sayError(value);
      // Not where that listener ended it. Otherwise this package's listener
      // was not told: the app took the listeners for 'exit' away, this
      // package's too, whether or not it put one of its own back. Bun, left to
      // itself, had ended the process with exit code 1. Not in the turn of the
      // crash, as for the listener above.
      if (endedByListener() || (turn && sameTurn === turn && !lastTurn)) return;
      process.exitCode = 1;
      endWithOne();
    };
    if (bun && mainThread()) printAtExit.add(printOwed);
    // On Bun, where the thread began to end itself while the crash was held,
    // and did not: what ends it threw (a handler of signal-exit's, say). The
    // crash is handed back in the next turn (see back): what was on its way
    // was given up as the thread began to end (see programEnds). Also where
    // `asked` took it for dealt with. Not one that came where the event loop
    // had run out of work, which is handed back at once (see giveBack): here,
    // from inside process.reallyExit.
    const notEnded = (): void => {
      didNotEnd = true;
      if (doneAtEnd) {
        doneAtEnd = false;
        done = false;
      }
      giveBack();
    };
    if (came !== "atEnd") whenNotEnded.add(notEnded);
    // On Bun, the other crashes of the turn, after this one: thrown again as
    // they were thrown, rejected again as they were rejected, once this
    // package has stepped aside for rejections. Not in a worker thread, where
    // the first one ends the worker (see below): those were reported.
    const theRest = (): void => {
      try {
        if (!turn || turn.after.length === 0 || !mainThread()) return;
        let rejecting = false;
        if (turn.after.some(({ thrown }) => !thrown)) {
          always = false;
          settle();
          // Unless something has come to listen for rejections meanwhile,
          // which Bun never told of these.
          rejecting = othersForRejections() === 0;
        }
        for (const { thrown, value } of turn.after) {
          if (thrown || !rejecting) {
            thrownAfterIt.push(value);
            process.nextTick(throwAgain, value);
          } else {
            rejectForTheRuntime(value);
          }
        }
      } catch {
        // They were reported.
      }
    };
    // Hands the crash back, or what is left of it (see giveBack).
    const back = (): void => {
      process.removeListener("exit", endedSomeOtherWay);
      if (exitAsked === asked) exitAsked = undefined;
      printAtExit.delete(printOwed);
      whenNotEnded.delete(notEnded);
      // Taken away here, in the turn that hands the error back, and not when
      // the wait ended: a second crash in between would put `hold` back and
      // leave it there, and the error handed back would then be handled, by
      // `hold`, which does nothing with it. The crashed process stayed up,
      // with nothing printed.
      release();
      returned = error;
      cameBack = false;
      // From here on a crash is a crash of its own, and no longer "a second
      // one while the first is on its way out". (A turn later was too late:
      // if something else has begun to listen, the process lives on, and
      // what goes wrong in its listener was swallowed.)
      ending = false;
      // Only reached if the process outlives what follows: the same error
      // thrown again later is then a new event.
      const forget = (): void => {
        setImmediate(() => {
          returned = NOTHING;
          thrownAfterIt.length = 0;
        });
      };
      if (dropped) {
        // Steps aside as for a rejection given back (see onRejection), and
        // gives nothing back: the worker goes on as it does without this
        // package, and ends with its own code. (The app has no listener for
        // 'beforeExit' of its own in this worker, see putInPlace: nothing of
        // the app's is told again.) The other rejections of its turn were
        // reported too.
        try {
          asRejection();
        } catch {
          // Nothing of this package's is worth a crash.
        }
        forget();
        return;
      }
      const left = owed();
      if (left.length === 0) {
        // Handled by the app in what its listeners for 'beforeExit' did: Bun,
        // left to itself, lets such rejections pass, and the process goes on
        // to its end, with the app's code. So it does here (see endSoon),
        // and this package goes on as before.
        if (bun && came === "atEnd") endSoon(theirs, "goOn", startedWhileTold);
        forget();
        return;
      }
      // On Bun, where the thread began to end itself while the crash was held,
      // and did not end after all (see notEnded). What is owed was printed as
      // it began to end, and what is left of it is the exit code. Not from
      // process.nextTick, which Bun runs no more once the thread has begun to
      // end, and not as a rejection, which would be printed again.
      if (didNotEnd) {
        forget();
        // What came out of process.exit() went uncaught: Bun ends the thread
        // over it, with exit code 1, and prints it, or the worker's parent
        // hears it (see watch).
        if (endingOverIt) return;
        // The app caught it, and runs on. Ended now, with exit code 1, as it
        // would have been. Where that does not end it either (what ends it
        // throws again), the crash is thrown, and printed a second time:
        // nothing holds it any more, and Bun ends the thread over it.
        if (printed) endNow(1);
        throw error;
      }
      // A listener of the app's that has come since takes the crash, and
      // decides what becomes of the process: the exit code is not the
      // crash's, as it is not where such a listener was there before. Bun
      // keeps a code once it is set (it ignores `undefined`), so one that
      // was never set is put back as 0.
      if (
        setsCode &&
        process.exitCode === 1 &&
        (captured() || othersOn("uncaughtException").length > 0)
      ) {
        process.exitCode = codeBefore ?? 0;
      }
      let rejected = false;
      try {
        rejected = asRejection();
      } catch {
        // Thrown, then: nothing of this package's may be what ends the
        // process in place of the app's own error.
      }
      if (bun && came === "atEnd") {
        forget();
        if (!rejected && othersForRejections() > 0 && left.every(({ thrown }) => !thrown)) {
          // Something has come to listen for rejections while Bun told the
          // app's listeners for 'beforeExit' (one of them added it). Bun,
          // left to itself, deals with these rejections once it has told
          // those listeners, and would have told it of them: so it is told
          // here. (This package's listener has heard of them already.) The
          // process then ends with the app's code (see endSoon).
          for (const { value } of left) heard.add(rejectForTheRuntime(value));
          endSoon(theirs, "goOn", startedWhileTold);
          return;
        }
        // Bun, left to itself, deals with rejections made in the program's
        // last callback once it has told the listeners for 'beforeExit': it
        // prints each and sets exit code 1, runs what those listeners started
        // that is due within a few milliseconds, tells them again, and ends
        // the process. Given back now, in a turn of their own, they would be
        // crashes that Bun tells those listeners of again first, also where
        // they started nothing. So they are printed here, with exit code 1,
        // and the process ends with it (see endSoon): what those listeners
        // started runs to its end (for 2 seconds at most, see below), and they
        // are then told again. (A listener for 'exit' is told 1, or the code
        // that work gave process.exit(), and the process ends with 1 all the
        // same, see keepOne. Bun, left to itself, tells it the code the app
        // had set, or 0.) Not where they were printed as the program began to
        // end itself, and did not end after all: what ends it threw (a handler
        // of signal-exit's, say), and the app caught it.
        if (!printed) for (const { value } of left) sayError(value);
        process.exitCode = 1;
        process.removeListener("exit", keepOne);
        process.on("exit", keepOne);
        // Nothing goes back to Bun, so this package goes on holding
        // rejections while the process runs on: one made in what those
        // listeners started is a crash of its own, reported before Bun
        // ends the process over it.
        always = holdsRejections;
        settle();
        endSoon(() => 1, "after", startedWhileTold);
        // And the program runs on for no longer than a crash waits for its
        // report: 2 seconds after the crash it ends, whatever of the app's
        // is still running. (Not while another crash is held back: that one
        // ends it.)
        try {
          const bound = setTimeout(
            () => {
              if (!ending) endNow(1);
            },
            Math.max(0, crashedAt + LAST_REPORT_MS - Date.now()),
          );
          (bound as { unref?: () => unknown }).unref?.();
        } catch {
          // Then once it runs out of work.
        }
        return;
      }
      if (rejected) {
        // It came as a rejection and goes back as one, so that it is raised
        // the way it was the first time: printed as a rejection is, and
        // with the same origin for whoever is told.
        rejectForTheRuntime(error);
        if (bun) {
          // Bun ends the process over it and raises nothing that could be
          // seen to come round. Before that it prints every crash of the
          // turn, as it does those of the turn this one came in.
          theRest();
          forget();
          return;
        }
        setImmediate(() => {
          if (cameBack) {
            returned = NOTHING;
            return;
          }
          // It was not raised. Then this process is not in the mode it was
          // taken to be in (an app can change NODE_OPTIONS before it loads
          // this package, and a worker thread is given its parent's copy):
          // Node only warned about the rejection, or ignored it. The crash
          // is still owed, so it is thrown, as any other is handed back.
          forget();
          throw error;
        });
        return;
      }
      forget();
      if (bun && mainThread()) {
        // Bun prints an error thrown from here as one thrown from here: this
        // package's line of source, and none of the app's frames. Thrown
        // from process.nextTick, which runs as soon as this returns and
        // before anything else, it prints the error's own stack, as it does
        // without this package. Not in a worker thread: there Bun 1.3 kills
        // the whole process (SIGTRAP, nothing printed) over an error thrown
        // from process.nextTick, where it ends only the worker over one
        // thrown from here.
        let queued = false;
        try {
          process.nextTick(throwAgain, error);
          queued = true;
        } catch {
          // Then from here.
        }
        if (queued) {
          theRest();
          return;
        }
      }
      throw error;
    };
    const giveBack = (): void => {
      if (done) return;
      done = true;
      clearTimeout(giveUp);
      // Where the event loop had run out of work, at once: nothing goes back
      // to Bun from there to be raised in a turn of its own (see above), and
      // in the turn this is called in, what the app's listeners for
      // 'beforeExit' started has not run yet. Done a turn later, a rejection
      // made in that was taken for a second crash while this one was on its
      // way out: reported, and neither printed nor dealt with, where Bun, left
      // to itself, ends the process over it.
      if (bun && came === "atEnd") {
        try {
          back();
        } catch {
          // Nothing of this package's is worth a crash.
        }
        return;
      }
      setImmediate(back);
    };
    const giveUp = setTimeout(() => {
      // On Bun, where the program may run on after a crash that came as the
      // event loop ran out of work (one in a worker thread, one that a
      // listener of the app's is handed), this package's requests that are
      // still on their way are given up on too (see stopWaiting): an open
      // one keeps the program going, and would be taken for work of the
      // app's (see endSoon).
      if (bun && came === "atEnd") stopWaiting();
      giveBack();
    }, LAST_REPORT_MS);
    // A worker thread that dropped a rejection made in its last callback has
    // nothing left to do but send its report, which keeps it going until it
    // is answered. Its parent may end it with terminate(): Bun 1.3 then runs
    // nothing more of it, this timer included, and ended it only once the
    // timer was due, 2 seconds after the rejection.
    if (dropped) {
      try {
        (giveUp as { unref?: () => unknown }).unref?.();
      } catch {
        // Then it ends once the timer is due.
      }
    }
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
      // the first one's report is still waited for. On Bun, one that came in
      // the first one's turn goes back after it (see Turn).
      const sent = report(error, origin, false);
      if (sameTurn) {
        sameTurn.after.push({ thrown: true, value: error });
        sameTurn.sent.push(sent);
      }
      return;
    }
    // Handed back whatever becomes of the report. A report that could not be
    // started kept this listener in place, and the crash was taken for
    // handled: the process ran on.
    let sent: Promise<unknown> | undefined;
    try {
      sent = report(error, origin, true);
    } catch {
      // Nothing to wait for, then.
    }
    // Bun gives this origin to a program that fails as it starts (an
    // exception at the top level of its code, a top-level await that
    // rejected). Where Bun tells this listener of no rejection, only such a
    // failure comes with it: by default (this package hears of rejections
    // first), and where Bun only warns or does nothing. With `throw` and
    // `strict` a rejection that Bun raised comes with it too, and the two
    // can't be told apart.
    const atStart =
      bun &&
      origin === "unhandledRejection" &&
      (holdsRejections ||
        mode === "warn" ||
        mode === "warn-with-error-code" ||
        mode === "none");
    handBack(
      error,
      sent ?? nothingToWaitFor,
      () => origin === "unhandledRejection" && raisedAgain(error),
      atStart ? "atStart" : "inTurn",
      // Bun, left to itself, sets the exit code as it prints an exception (a
      // rejection that it raises as one too), and runs the rest of the turn:
      // what calls `process.exit()` there ends the process with it (see Turn).
      bun,
    );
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
  // On Bun, where what this package's process.reallyExit hands on to throws
  // while a crash is held (see watchExit): the thread has not ended, and the
  // error goes out of process.exit(). A crash held back would take it, `hold`
  // being a listener for 'uncaughtException', and do nothing with it: the
  // program ran on, half ended, and the crash was to be handed back from
  // process.nextTick, which Bun runs no more by then. So the crash is let go
  // of, and handed back in the next turn (see notEnded), and the error goes on
  // as it does without this package (see watch): Bun prints it and ends the
  // thread with exit code 1, and the parent of a worker hears it. Where that
  // process.exit() was called by a listener for 'exit', the error goes back
  // into what ends the thread, which then ends it: with exit code 1, the
  // crash's. (In a worker thread, where nothing would take it there, see
  // watch.)
  ourExit?.goOn.push(() => {
    if (whenNotEnded.size === 0) return;
    ended = true;
    endWithOne();
    release();
    for (const notEnded of whenNotEnded) notEnded();
  });

  // Node calls this first, for every uncaught exception, before any listener
  // for `uncaughtException`. Who is listening is settled here, while a
  // listener added with `once` is still in place: by the time a listener of
  // ours was called, it had taken itself away.
  const watch: Listener = (error: unknown, origin: string): void => {
    // What this package handed back, on its way to Node.
    if (Object.is(error, returned)) {
      cameBack = true;
      return;
    }
    // On Bun: another crash of its turn, thrown again after it.
    const after = thrownAfterIt.findIndex((value) => Object.is(value, error));
    if (after >= 0) {
      thrownAfterIt.splice(after, 1);
      return;
    }
    // Thrown while the process is already ending (by an `exit` listener).
    // There is no later turn of the event loop in which to hand anything back,
    // or for a report to leave in: held back, the error would be swallowed.
    // On Bun, also where the thread began to end itself while a crash was
    // held, and did not (see the goOn hook).
    if (exiting() || ended) {
      // On Bun, whether it goes back into the app's process.exit(): a listener
      // for 'exit' threw it, and Bun's process.emit goes on to tell the next
      // (see watchExit). Otherwise, where the thread did not end after all, Bun
      // ends the thread over it, as without this package (the crash held was
      // let go of then, see the goOn hook).
      const into = endRunning();
      // With nobody listening, it is what ends the process. A crash handed
      // back in a worker thread (see handBack) then need not come round as
      // well: it is not thrown again from what Node ends the worker with,
      // which throwing in would end it with exit code 7. (An app that catches
      // the crash and throws its own, with the crash as its `cause`, says so.)
      if (!captured() && othersOn("uncaughtException", held, holding).length === 0) {
        cameBack = true;
        // On Bun, where a crash is held back, `hold` takes it next, and does
        // nothing with it. Bun, left to itself, prints it (one that a
        // listener for 'exit' throws, and goes on telling the others).
        if (bun && holding) sayError(error);
        // In a worker thread, where this package tells the listeners (see
        // watchExit), or where Bun does while a crash is held that `hold` does
        // not take (a rejection): Bun 1.3 kills the whole process over it
        // (SIGTRAP, nothing printed). A listener added now takes it (Bun
        // counts them after this one), and the next is told. It is printed, as
        // Bun prints it in the main thread. Bun is telling them where the
        // error goes back into the app's process.exit(), and where no end of
        // the thread has failed, as process._exiting is then true only while
        // it ends. Once one has, what comes out of an end into the app's own
        // code is left to Bun, which ends the thread over it (see `into`);
        // and so, there, is what a listener throws as the thread ends with a
        // process.exit taken before init(), which this package does not see
        // running. (Where Bun tells them itself and no crash is held, it is
        // left to Bun, as without this package.)
        else if (bun && !mainThread() && (tellingThem() || (ending && (into || !ended)))) {
          process.once("uncaughtException", () => {});
          sayError(error);
        } else if (bun && !into) endingOverIt = true;
      }
      return;
    }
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

  // Where Node only warns about a rejection, the report is made from the
  // warning (see the end of this file). Not on Bun: it prints a warning only
  // while nothing listens for warnings, so a listener of this package's would
  // silence every warning the process has.
  const fromWarnings = !bun && (mode === "warn" || mode === "warn-with-error-code");

  // In "warn" mode: the rejections this listener has reported whose warning
  // from Node is still to come.
  let heardAndWarned = 0;

  // The promises already heard about. One rejection can arrive twice: raised
  // again by hand, or by two routes at once (Next.js 16 can hold this listener
  // in its own list and on the process).
  const heard = new WeakSet<object>();

  // On Bun: whether a rejection that this package's listener was left alone
  // to hear goes back to Bun (see onRejection). Only where a listener being
  // there changes what Bun does with one: left to itself it ends the process,
  // with `throw` it raises the rejection as an exception, with
  // `warn-with-error-code` it warns and sets the exit code. With `warn` it
  // warns either way (given back, a second time), and with `none` it does
  // nothing either way.
  const givesBack = holdsRejections || mode === "throw" || mode === "warn-with-error-code";

  // On Bun: whether a listener of somebody else's may be in front of this
  // package's (put there with `prependListener` after it). Such a listener is
  // told of a rejection before this one is, and one added with
  // `prependOnceListener` has gone again by then: finding nobody else there
  // does not mean that nobody heard. Looked at once a new listener is in place
  // and at each rejection, and taken to be so in between.
  let inFront = false;

  const lookWhereItIs = (): void => {
    try {
      inFront =
        (process.listeners("unhandledRejection") as Listener[]).indexOf(onRejection) > 0;
    } catch {
      inFront = true;
    }
  };

  // On Bun: for a rejection that Bun deals with as the event loop runs out of
  // work, whether the app has handled it by the time this package decides
  // (see reportAtEnd). Bun says when one is handled (see the end of this
  // file). Once decided, it stays as decided: Bun, left to itself, decides
  // once, and one that the app handles later was a crash all the same.
  const awaitVerdict = (promise: unknown): Verdict => {
    const verdict: Verdict = { handled: false, decided: false };
    if (draining && isObject(promise)) {
      whenHandled.set(promise, () => {
        if (!verdict.decided) verdict.handled = true;
      });
    }
    return verdict;
  };

  const onRejection: Listener = (reason: unknown, promise?: unknown): void => {
    // An event with nothing in it. zone.js raises these (0.14 and later).
    if (reason === undefined && promise === undefined) return;
    if (isObject(promise)) {
      if (heard.has(promise)) return;
      heard.add(promise);
    }

    const others = othersOn("unhandledRejection", onRejection, listening);
    const holdBack =
      holdsRejections &&
      always &&
      others.length === 0 &&
      !inFront &&
      isOwnPromise(promise);
    if (holdBack && ended) {
      // On Bun, where the thread began to end itself while a crash was held,
      // and did not (see the goOn hook): what process.exit() threw, called
      // from an async function. Bun, left to itself, ends the thread over it.
      // This listener steps aside, and the rejection goes back to Bun, which
      // prints it, or the parent of a worker hears it, and ends the thread with
      // exit code 1 before the crash is handed back.
      always = false;
      settle();
      heard.add(rejectForTheRuntime(reason));
      return;
    }
    if (holdBack && ending && sameTurn) {
      // Another rejection that nobody listens for, in the turn of the crash
      // held back. Bun, left to itself, prints every crash of a turn before it
      // ends the process: this one goes back to Bun after the one held, and
      // its report is waited for too (see Turn). (One that comes in a later
      // turn is the program running on while the report leaves: it is
      // reported, as a crash while the first is on its way out.)
      // Where the event loop had run out of work, the app's listeners for
      // 'beforeExit' may handle it, as the first one (below).
      const verdict = awaitVerdict(promise);
      sameTurn.after.push({ thrown: false, value: reason, handled: () => verdict.handled });
      sameTurn.sent.push(draining ? reportAtEnd(reason, verdict) : reportAll(reason, true));
      return;
    }
    if (holdBack && !ending) {
      // Bun, and nobody else is listening: without this package the process
      // would now end. It is held back, by this listener being one, until the
      // report has left. Then this listener steps aside for good and the
      // rejection goes back to Bun. (If something else comes to listen later,
      // this listens again beside it.)
      //
      // Not when a listener may be in front of this one (see inFront): it has
      // been told of the rejection already, and may have gone since (added
      // with prependOnceListener, or a test runner that steps aside to pass
      // the rejection on). Found alone then, this package gave the rejection
      // back, and Bun ended a process that the app had kept.
      //
      // As the event loop runs out of work (see the end of this file), Bun
      // goes on to tell the app's own listeners for 'beforeExit', which may
      // handle the rejection: a `.catch` added there, or Promise.allSettled
      // over the work the app started. Bun, left to itself, then lets it pass,
      // and so does this package, which decides once they have been told (see
      // reportAtEnd). Bun says which were handled only once the microtasks
      // after them have run, and by then an async listener's code after an
      // `await` has run too, which Bun runs without this package only in a
      // program that has used process.nextTick: handled there, it is let pass
      // all the same.
      const verdict = awaitVerdict(promise);
      handBack(
        reason,
        draining ? reportAtEnd(reason, verdict) : reportAll(reason, true),
        () => {
          always = false;
          settle();
          // To Bun as the rejection it was, unless something has come to
          // listen for rejections meanwhile, which Bun never told of this one.
          return othersForRejections() === 0;
        },
        draining ? "atEnd" : "inTurn",
        false,
        () => verdict.handled,
      );
      return;
    }

    // Bun never says when a listener goes, so this one can be the only
    // listener left once the app's has gone (taken away, or added with
    // `once` and called). Bun then took this rejection for handled, by this
    // package, and did nothing of what it was told to do with one that nobody
    // handles: end the process, warn, set the exit code. Who is there is
    // asked here, at each rejection, and not left to an event that never
    // comes.
    const leftAlone =
      bun && !always && others.length === 0 && !inFront && isOwnPromise(promise);
    if (bun) lookWhereItIs();
    if (leftAlone) {
      // Reported, and given back to Bun as the rejection it was, once this
      // listener has stepped aside: Bun does with it what it does with a
      // rejection that nobody listens for, in the mode it was told.
      //
      // Given back at once, from in here. Bun deals with a rejection made now
      // at the end of those it is dealing with, before anything of the app's
      // runs. Given back a turn later (from a setImmediate callback), it was
      // dealt with only after the timers due next, and a listener that the
      // app added in one of them was handed the crash, which Bun never gives
      // it. The price: of several rejections nobody listens for in one turn,
      // Bun deals with this one after the others, where it would have been
      // first. (A listener added with once() is not found out this way, see
      // below; one that the app took away with off() is.)
      const sent = reportAll(reason, false);
      settle();
      if (givesBack) {
        givenBack.keep(reason, sent);
        // Should something come to listen beside this listener before Bun
        // deals with it (an app's listener for exceptions that starts to
        // listen for rejections), this one has heard of it already.
        heard.add(rejectForTheRuntime(reason));
      }
      return;
    }

    // Somebody else is listening: what becomes of the process is theirs to
    // decide.
    thrownAgain.keep(reason, reportAll(reason, false));
    if (bun && !always && mode === "throw") {
      // A listener added with once() goes as it is called, which Bun does not
      // say either. Looked at once Bun is done with this rejection, and before
      // the next: alone then, this listener steps aside, and Bun deals with
      // the next rejection itself, in its turn and as the rejection it is.
      // (Found alone only at that rejection, it was given back, and Bun dealt
      // with it after the others of its turn: an app's listener for
      // exceptions was handed them in another order.) With `throw` only,
      // where Bun reports what it raises to this package anyway: where Bun
      // only warns, this listener stays, to report the next rejection.
      try {
        queueMicrotask(() => settle());
      } catch {
        // Then it is found out at the next rejection.
      }
    }
    // Told to warn, Node warns about this rejection as well as telling the
    // listeners. That warning is not a second event (see the end of this file).
    if (fromWarnings && mode === "warn" && isOwnPromise(promise)) heardAndWarned += 1;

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
    if (event === "beforeExit" && putInPlace && !isOutOfWork(listener)) {
      // Where the new one goes is seen once it is in place.
      soon(putInPlace);
      return;
    }
    if (event !== "unhandledRejection" || byUs) return;
    if (listener === onRejection) {
      // This package's listener, about to be registered by something else (a
      // framework putting back the listeners it took away). The copy that is
      // there goes first, so that there are never two; whether one is wanted
      // at all is looked at once this one is in place.
      remove();
      listening = true;
      soon(settle);
      return;
    }
    // Something else is about to listen for rejections (Node says so before
    // the listener is added): from then on this package can, too. On Bun
    // asked of what is registered, and not only of what this package last
    // did: Bun never says when a listener goes, and `removeAllListeners` may
    // have taken this one away unseen.
    if (!listening || (bun && copies() === 0)) {
      add();
      listening = true;
    }
    if (bun) {
      // Whether the new one goes in front of this package's listener is seen
      // once it is in place.
      inFront = true;
      soon(lookWhereItIs);
    }
  });
  process.on("removeListener", (event: unknown, listener: unknown) => {
    if (event !== "unhandledRejection" || byUs) return;
    if (listener === onRejection) {
      // Taken away by something that clears the listeners for this event.
      soon(settle);
      return;
    }
    // The last of the others may just have gone (a listener added with `once`
    // takes itself away before it is called). Then this package goes too:
    // alone, it would be the reason Node did nothing about the next rejection.
    settle();
  });
  settle();

  if (holdsRejections) {
    // Bun, left to itself, deals with a rejection made in the program's last
    // callback only after it has said that the event loop is out of work
    // ('beforeExit'), and ends the process as soon as it has told the
    // listeners: nothing they start runs. Held back for its report then, the
    // rejection was neither reported nor printed by Bun, and the process ended
    // with exit code 0. So it is dealt with here, where what is started still
    // keeps the process going: draining the microtasks makes Bun deal with the
    // rejections it has waiting. Where none is, that does nothing. Only while
    // nobody else listens for rejections, whose listeners Bun would otherwise
    // let start what it never runs without this package. (Bun 1.3.)
    //
    // In front of the app's own listeners for `beforeExit`: Bun has run every
    // microtask by then but the ones they queue, which it runs only in a
    // program that has used process.nextTick, and which draining here would
    // run. (So this package's listener goes back in front of one that the app
    // puts there. In a worker thread it listens only while the app does not:
    // see putInPlace.) And only when Bun itself says that the event loop is out of
    // work, not when a library emits the event by hand, in the middle of its
    // turn: draining then ran its microtasks out of turn.
    const jsc = builtin<{ drainMicrotasks?: unknown }>("bun:jsc");
    const outOfWork = (): void => {
      try {
        if (!calledByTheRuntime(outOfWork)) return;
        // Whether the process ends now, where what came as the event loop ran
        // out of work last time has been dealt with (see endSoon).
        const next = atEndNext;
        atEndNext = undefined;
        loopDone = true;
        // Until anything runs again: a timer that does not keep the process
        // going, and runs only if something else does.
        const again = setTimeout(() => {
          loopDone = false;
        }, 0);
        (again as { unref?: () => unknown }).unref?.();
        if (typeof jsc?.drainMicrotasks === "function" && othersForRejections() === 0) {
          draining = true;
          try {
            (jsc.drainMicrotasks as () => void)();
          } finally {
            draining = false;
          }
          // A crash held back in that drain is left to the app's own listeners
          // for 'beforeExit' while Bun tells them, and no longer (see handBack).
          // They come after this package's listener: a microtask queued here
          // runs once they have all been told, and before any that they queued.
          // Whatever timer or immediate is made from here on is theirs, until
          // this package decides (see decide).
          if (toldAtEnd.length > 0) {
            const told = toldAtEnd.splice(0);
            startedWhileTold = false;
            newestBeforeTelling = newestTimer();
            queueMicrotask(() => {
              for (const done of told) done();
            });
          }
        }
        // Not where that drain held back a crash of its own, which ends the
        // process itself (see handBack).
        if (next && !ending) {
          const code = next.code();
          process.exitCode = code;
          if (next.when === "before") {
            // Before the app's own listeners are told again, with process.exit
            // as it was (see exitAsAtStart).
            endNow(code);
          } else {
            // Once they have been told again: they come after this one, and a
            // microtask queued here runs once they have all been told, and
            // before any that they queued. Where Bun runs none (nothing left to
            // run, in a program that has not used process.nextTick), it ends
            // the process itself, with this code. (It runs them whenever they
            // have started work.)
            queueMicrotask(() => {
              if (!ending) endNow(code);
            });
          }
        }
      } catch {
        // Then as Bun does it.
      }
    };
    // Another copy of this package's is not one of the app's: two that each
    // went back in front of the other would never stop.
    Object.defineProperty(outOfWork, OUT_OF_WORK, { value: true });
    if (mainThread()) {
      putInPlace = () => {
        try {
          const all = process.listeners("beforeExit") as unknown[];
          const at = all.indexOf(outOfWork);
          // In front already.
          if (at >= 0 && all.slice(0, at).every(isOutOfWork)) return;
          // Behind one of the app's, or taken away with every other (by
          // removeAllListeners, which Bun never says): a framework that does
          // that puts back its own, and this package's goes in front of it.
          if (at >= 0) process.removeListener("beforeExit", outOfWork);
          process.prependListener("beforeExit", outOfWork);
        } catch {
          // Then where it is.
        }
      };
    } else {
      // In a worker thread, only while the app has no listener for
      // 'beforeExit' of its own. Bun 1.3 tells such listeners again after a
      // worker has ended itself from work that one of them started ("flush,
      // then exit", or what it does after an `await`), and leaves out the
      // first of them that time: with this package's in front, the app's was
      // told again, started its work again, and the worker never ended. With
      // this package's behind it, Bun told no listener for 'exit'. So where
      // the app has one, Bun deals with a rejection made in the worker's last
      // callback as it does without this package: once it has told the app's
      // listeners, where they started work (and then this package reports it,
      // as any other), and not at all where they started none. (Bun never
      // says when a listener goes: once the app's have gone, taken away with
      // `off()` or added with `once()` and told, this package's does not come
      // back.)
      putInPlace = () => {
        try {
          const all = process.listeners("beforeExit") as unknown[];
          const there = all.includes(outOfWork);
          if (all.some((listener) => !isOutOfWork(listener))) {
            if (there) process.removeListener("beforeExit", outOfWork);
          } else if (!there) {
            process.on("beforeExit", outOfWork);
          }
        } catch {
          // Then where it is.
        }
      };
    }
    putInPlace();
    // Bun says so when a rejection that its listeners were told of is handled
    // after all.
    process.on("rejectionHandled", (promise: unknown) => {
      try {
        const handled = isObject(promise) ? whenHandled.get(promise) : undefined;
        if (!handled) return;
        whenHandled.delete(promise as object);
        handled();
      } catch {
        // Then it ends the process as a rejection nobody handled.
      }
    });
  }

  if (fromWarnings) {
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
