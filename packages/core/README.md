# @catch.dev/core

The [catch.dev](https://catch.dev) error tracker for JavaScript. It runs in browsers and
in Node.js. The React, Next.js, Express and NestJS packages are built on it.

```bash
npm install @catch.dev/core
```

```ts
import { init, log, identify } from '@catch.dev/core';

init('YOUR_ACCESS_KEY', '1.4.2', 'production');
```

`init(key, version?, environment?, baseUrl?, options?)` starts it. From then on:

- **In a browser** it reports uncaught errors and unhandled promise rejections. It
  listens with `addEventListener`, so your own `window.onerror` keeps working.
- **In Node.js** it reports uncaught exceptions and unhandled promise rejections, and
  the process then does what it would have done without the SDK. With no listener of
  your own that means Node prints the error and exits with code 1, a moment later (once
  the report has left, 2 seconds at most). If your app has its own `uncaughtException`
  or `unhandledRejection` listener, the SDK reports and leaves the rest as it is, exit
  code included (a listener that ends the process at once leaves the report no time:
  see below). The same goes for a framework that keeps its server running through
  such errors, as Next.js does. More, and what Node's other `--unhandled-rejections`
  modes mean for it, under [Crashes in Node.js](#crashes-in-nodejs).

Bundlers pick the browser build on their own. To name one, import
`@catch.dev/core/browser` or `@catch.dev/core/node`.

It loads with `import` and with `require()`, on Node 18 or later and on [Bun](#bun), and
comes with its types.

## Reporting by hand

```ts
try {
  await chargeCard(order);
} catch (error) {
  const caught = error instanceof Error ? error : new Error(String(error));
  log(caught.message, 'checkout', undefined, undefined, caught, { orderId: order.id });
}
```

`log(message, source?, line?, column?, error?, meta?)` never throws and never waits for
the network. `meta` is a flat map; values are sent as strings.

## Users

```ts
identify(user.id); // after sign-in (browser)
identify(''); // after sign-out
```

In a browser the id is attached to later events. On a server `identify` does nothing: a
process serves many users at once, so pass the user with the event (`meta.userId`), which
is what the Express package does for you.

## What is sent, and what is stored

Each event carries the message, the stack trace, the source file, line and column, the
time, your version and environment, and the access key. In a browser it also carries:

| | |
|---|---|
| `userAgent`, `language` | from the browser |
| `visitorId` | a random id, kept in `localStorage` under `catchdev.visitorId`, so one browser counts as one visitor |
| `userId` | only after `identify()`, kept under `catchdev.userId` |

An error in a script written into the page itself names the page's own address as its
file, query string included. The server records the address the event came from and an
approximate location derived from it. No cookies are set and none are sent.

When the visitor clicks, types or touches, a `ping` says that the site is in use, at most
once every five minutes from a page. The dashboard then shows your app as live before it
has sent an error. A ping carries no id and no browser details, and makes none. The server
stores nothing of it but when your access key last sent one.

Both are yours to turn off:

```ts
init(key, version, environment, undefined, {
  trackActivity: false, // no pings
  rememberVisitor: false, // nothing in localStorage; ids last for the page only
});
```

Turning `rememberVisitor` off also removes what an earlier visit stored under those two
keys. Turning it on later (once the visitor has agreed, say) keeps the ids from that
point. Nothing is written to storage before `init()` is called.

## Delivery

An event is sent once, right away. If that fails it is tried again on a timer, five
times in all, a minute apart at first and further apart after that. A request that gets
no answer in 10 seconds counts as failed. At most 30 failed events wait at once and at
most 120 events a minute are sent. Nothing blocks your code, and nothing is printed to
the console. A host that freezes the process between requests, as AWS Lambda and Vercel do,
freezes an event that hasn't left yet with it: it goes out with the next request, and is lost
if the host stops the process first.

Without an access key nothing is sent.

## Crashes in Node.js

Node ends a process over an error that nobody listens for, and so does a process
manager or another crash reporter that finds no listener but its own. A listener of the
SDK's that was always there would be counted by all of them, and a crashed process
would stay up. So the SDK listens as little as it can:

- **Uncaught exceptions.** The SDK is not a listener for `uncaughtException`. It
  watches, and becomes one only for a crash that nobody else is listening for, for as
  long as its report takes to leave (2 seconds at most). Then it takes itself away and
  hands the error back to Node, which prints it and ends the process as it always does.
- **Unhandled rejections.** The SDK listens for `unhandledRejection` only while
  something else does: your app, your framework, a test runner. Then it reports, and
  what happens next is theirs. While nothing else listens, neither does the SDK: Node
  raises the rejection as an uncaught exception (in its default mode), and that is
  reported like any other crash.

An app that has taken uncaught exceptions over altogether
(`process.setUncaughtExceptionCaptureCallback()`, which is also what a `domain` with an
error handler does) is handed each one as it comes, and the SDK reports it. A
rejection inside such a domain goes to the domain and to nobody else, and is not
reported.

**A listener of yours that ends the process at once** (`process.exit(1)` in the
listener itself, after logging) leaves the report no time to leave: nothing is sent.
The SDK does not hold a process back that your code has decided to end. Give it a
moment, as you would for your own logs: end the process from a `setTimeout` of a
second or so, or let it end by itself.

So whatever decides by asking who listens gets the answer it gets without the SDK:

- **A process manager** such as PM2 in cluster mode, which ends a crashed process and
  starts a new one unless your app has a listener of its own, still does. PM2 ends the
  process at once, so the SDK's report of that crash may not have left.
- **Another crash reporter** such as Sentry still ends the process once its own report
  has left, which usually leaves time for this one's too.
- **A promise library** that raises `unhandledRejection` for its own promises
  (Bluebird, Q, zone.js) prints or keeps quiet as it does by itself.
- **A test runner** that passes a rejection on to the listeners behind its own (Mocha)
  finds the ones your code added and no other.

Which rejections are reported follows from that:

| Node was started with | A rejection nobody handled is reported |
|---|---|
| nothing (the default), or `--unhandled-rejections=throw` | as the crash it becomes, or when something listens for `unhandledRejection` |
| `--unhandled-rejections=strict` | as the crash it becomes |
| `--unhandled-rejections=warn` or `warn-with-error-code` | from Node's warning about it, or when something listens |
| `--unhandled-rejections=none` | only when something listens: Node tells nobody else |

The mode is read from the command line and from `NODE_OPTIONS` as they are when the
SDK is first loaded (not from a `node.config.json`). It decides what is reported, and
how a program that failed as it started is handed back to Node. An app that changes
`NODE_OPTIONS` before it loads the SDK can be read wrongly, and so can a worker thread,
which is given its parent's copy of the variable while Node keeps to the mode the
process was started in. Rejections may then go unreported; a program that fails as it
starts still ends as it does without the SDK, with Node's warning about it printed
first where Node only warns.

A rejection of a promise library's own promise is reported when something listens for
`unhandledRejection`, in any mode but `strict`. (zone.js from 0.14 on tells listeners
that there was a rejection and not what it was, so there is nothing to report.) To
have the SDK told of every rejection, add a listener of your own; in the default mode
that also means the process no longer ends over one, which is Node's rule and not the
SDK's.

What does differ from a process without the SDK:

- **The program runs on while the report of a crash leaves**, for 2 seconds at most:
  timers fire, requests are answered, and Node goes on to do what it would have done
  next (a pending rejection is raised, a warning printed). A listener for
  `uncaughtException` that is added in that time is handed the crash, and decides
  what becomes of the process. If the program ends in that time by itself (a shutdown
  handler that calls `process.exit(0)`), the SDK prints the error and sets the exit
  code to 1, as the crash would have; a listener of yours for `exit` is still told the
  code your program gave. In a worker thread it ends the worker with exit code 1 and
  tells its parent, whose `Worker` emits `error`, as the crash would have; code of
  yours that catches what `process.exit()` throws there (a `try`/`catch` around it) is
  handed the error first, and the worker still ends so, also where that code calls
  `process.exit()` again. If it throws an error of its own instead (one with the crash
  as its `cause`), that is the error the parent hears. Where something began to listen
  for `exit` after the crash, the error is printed and the parent hears only the exit
  code, and so it is on Node before 20.16 (and 22 before 22.3), which have no
  `process.getBuiltinModule` for the SDK to tell a worker by.
- Above an uncaught exception, Node prints the line of source it was thrown from.
  Handed back by the SDK, the error is thrown from the SDK's file, so that is the line
  shown. Above an unhandled rejection Node shows a line of its own
  (`node:internal/process/promises`), where it shows the line that made the error as
  long as nothing has read the error's stack; the SDK has read it, to report it. The
  error, its message and its stack are as they were.
- A listener for `uncaughtExceptionMonitor` sees a crash that the SDK held back twice:
  when it happened, and when the SDK hands it back.
- With `--unhandled-rejections=strict`, Node also prints its warning about the
  rejection before the process ends (and tells a listener for `warning` of it). If your app listens for `unhandledRejection` in
  that mode (and not for `uncaughtException`), the process ends at once, as it does
  without the SDK, and the rejection is not reported: there is no moment for a report
  to leave in.
- Two crashes are left to Node and not reported. A process started with
  `--abort-on-uncaught-exception` aborts before any JavaScript is told. And an error
  thrown while the process is already exiting (in an `exit` listener) ends it at once:
  there is no later moment for a report to leave in.
- An `uncaughtException` event that your code emits by hand is not reported: only
  what Node raises is. An `unhandledRejection` event emitted by hand is reported when
  something listens for it, as a promise library's is.
- Under Next.js 16, which keeps your listeners for rejections in a list of its own and
  prints a rejection when that list is empty: a listener that your code puts in front
  with `prependOnceListener` after `init()` has left the list by the time the SDK is
  asked, and the line Next prints for an empty list is printed although yours ran.

Bun ([below](#bun)) deals with rejections in its own way. What the SDK does there:

- **Left to itself** (no `--unhandled-rejections`), Bun ends a process over an
  unhandled rejection without raising an exception first. So the SDK listens for
  rejections all the time, holds one that nobody else listens for until its report
  has left, then steps aside and gives it back to Bun. The process ends with exit
  code 1 and the error is reported. A listener of yours that is in front of the
  SDK's (`prependListener`, `prependOnceListener`) has been told of a rejection
  before the SDK is, and the rejection is left to it, also when it has gone by
  then (added with `prependOnceListener`, or a test runner that steps aside to
  pass the rejection on). Bun never says that a listener has been removed, so one
  put in front and later taken away with `off()` is noticed one rejection late:
  that rejection is reported, and the process does not end over it.

  Bun 1.3 deals with a rejection made in the program's last callback (an
  `async main()` that fails as a script ends) only after it has emitted
  `beforeExit`, and then ends the process at once. The SDK has Bun deal with it as
  `beforeExit` is emitted, while the report can still leave: the process ends once
  the report has left, with exit code 1 and the error printed as before. In that
  time, what an async listener of yours for `beforeExit` does after an `await` runs,
  as Bun runs it while anything is still running, and if it ends the process, the
  exit code is still 1 and the error is printed; as with any listener of yours that
  ends the process at once, the report may not have left by then. (Bun, left to
  itself, runs that code only in a program that has used `process.nextTick`,
  directly or through a module that does, such as `node:http`. There, a listener
  that ends the process ends it with its own code, and the error is not printed.)
  Your listener is told once, as without the SDK. Where it starts work, such as a timer,
  Bun runs only what is due at once (`setImmediate`, a timer of 0 ms) and tells your
  listener again; with the SDK all of that work runs to its end, watched as any other,
  and your listener is then told again. The SDK sees that your listener started work by
  the timers and immediates it makes (`setTimeout`, `setImmediate`, `Bun.sleep()`): work
  that makes none, such as a file read or a request, counts only while it outlasts the
  report, and a timer that it unrefs (`unref()`) counts too, though without the SDK Bun
  runs such a timer only while something else is running. The process then ends with
  exit code 1, also where that work ends it with a code of its own (`process.exit(0)`; a
  listener for `exit` that the work adds first is told that code), and at most 2 seconds
  after the crash where that work would keep it going (a server, an interval). A report
  that gets no answer is given up after 2 seconds too, and is not sent again. A listener
  for `exit` is told 1, as on Node, where Bun tells it 0 or the code your app set. The
  SDK ends the process with the `process.exit` there was when `init()` ran, so one that
  a test runner puts in its place later does not keep it going. If your listener for
  `beforeExit` handles the rejection (`Promise.allSettled` over the work it started, or
  a `.catch` it adds), the process goes on, as it does without the SDK, and ends with
  your code; the rejection is not reported. Where your listener then works in steps, one
  each time it is told, a step that makes no timer or immediate and is done within a few
  milliseconds (reading a file, `fs.stat`, `zlib.gzip`) is the last that runs: the SDK
  ends the process before your listener is told again. The same holds where it handles
  the rejection after an `await`, which without the SDK lets it pass only in a program
  that has used `process.nextTick`, but not where the code that handles it there also
  ends the process: Bun says that the rejection was handled only once that code has run,
  and it counts as not handled. Bun decides once it has told those listeners, and so
  does the SDK: a rejection handled only later, in a `setImmediate` or a timer that your
  listener started, ends the process with exit code 1. Of several such rejections, the
  ones it leaves unhandled are reported, and printed or handed to a listener for
  `unhandledRejection` that it adds, as without the SDK. When your app listens for
  `unhandledRejection` itself, the SDK leaves such a rejection to Bun, and it is not
  reported. Once Bun has emitted `beforeExit`, it tells no listener of an exception,
  yours included: one thrown in your listener for `beforeExit`, or in work it started,
  is printed and ends the process with exit code 1, and is not reported (Bun 1.3). A
  rejection there is reported. In a worker thread Bun does nothing with such a
  rejection: the worker ends with exit code 0, and its parent hears nothing. The SDK
  reports it, and the worker ends as it does without the SDK, at most 2 seconds later
  where the report gets no answer (see [below](#bun) for a worker that its parent ends
  with `terminate()` meanwhile). While your app listens for `beforeExit` in a worker,
  the SDK leaves such a rejection to Bun: where your listener starts work, Bun tells the
  worker's parent of it (its `Worker` emits `error`) and ends the worker, and the SDK
  reports it; where your listener starts none, Bun drops it, and it is not reported. Bun
  never says that a listener has gone, so once yours have (taken away with `off()`, or
  added with `once()` and told), the SDK does not take their place again.
- **Started with `--unhandled-rejections`** (on the command line or in `BUN_OPTIONS`;
  Bun does not read `NODE_OPTIONS`), Bun raises, warns or ends the process as Node
  does in that mode, and the SDK does what it does on Node, with these differences:
  - Bun never says that a listener has been removed (it has no `removeListener`
    event). With `throw`, a listener of yours for `unhandledRejection` added with
    `once()` is seen to have gone as soon as Bun is done with the rejection it was
    called for, and Bun deals with the next ones itself. Otherwise (one taken away
    with `off()` or `removeAllListeners()`, or added with `once()` in another mode)
    the SDK finds out at the next rejection: it reports that one and gives it back
    to Bun at once, which then does with it what it does when nobody listens (a
    listener of yours added after it is not handed it). Bun deals with the one given
    back after the other rejections of that turn. With `throw`, a listener of yours
    for `uncaughtException` is then handed those first, and one that ends the
    process with a code taken from the first error it is handed can end it with
    another code. Until then, code that asks who listens (a promise library,
    `process.listeners()`) counts the SDK's listener, and a promise library's
    rejection in that time is reported and not printed by the library. A listener
    that your code puts in front of the SDK's (`prependListener`) and then takes away
    is noticed one rejection late: that rejection is reported, and not given back.
  - Where Bun only warns (`warn`, `warn-with-error-code`), a rejection is reported
    only when something listens for it. Bun prints a warning only while nothing
    listens for warnings, so the SDK does not listen for them there.
  - With `strict`, Bun tells your listener for rejections about a rejection after
    raising it, also when nothing listens for `uncaughtException`. Node ends the
    process first in that case; Bun ends it once your listener has run, and the
    report may not have left by then. While it is on its way, what an async listener
    of yours for `beforeExit` does after an `await` may run. If your listener throws
    the rejection again, it is reported once, whatever it was rejected with.
  - With `throw` and `strict`, when the turn of the event loop that made a rejection
    also threw an exception that nothing handles, Bun ends the process over the two
    and tells no listener of the rejection, a listener for `uncaughtExceptionMonitor`
    included. With the SDK, which holds the exception while it is reported, they are
    told of it, and one that ends the process with a code of its own ends it with that
    code.
  - With `throw` and `strict`, Bun raises a rejection made in the program's last
    callback once the event loop is done, and tells no listener of it, yours
    included (Bun 1.3). It is printed, the exit code is 1, and it is not reported.
    While a request of the SDK's is on its way (the report of an earlier crash,
    or what your app logged), the event loop is not done, as it is not while a
    request of your app's is: Bun then raises such a rejection in its turn and
    hands it to your listener for `uncaughtException`, as Node does, and it is
    reported.

What Bun prints, and tells your listeners, with the SDK is what it does without it, with
these differences:

- An error is shown where it was made, where Bun showed where it was thrown. Bun does
  that for an error whose stack nothing has read, and the SDK reads it, to report it.
  Mostly the column of the first frame, and the caret under the line of source, are a
  few characters off; an error that a listener of yours throws again is shown with the
  frames of where it was made. The frame of an anonymous function is written without
  `<anonymous>`, and the frames of Bun's own code (`native:`) are shown.
- A thrown value that is not an error (a string, a number, an object) is printed again
  under Bun's `error` line, where Bun showed the line it was thrown from: an error
  carries where it was made, and other values carry nothing. So is the error that Bun
  raises for a rejection of such a value (`UnhandledPromiseRejection`), where the SDK
  hands it back with the other crashes of its turn.
- Where Bun prints a warning about a rejection (`warn`, `warn-with-error-code`,
  `strict`), the warning about a rejection made in the same turn as a crash comes before
  the crash's error instead of after it. With `strict`, it is printed also where Bun,
  without the SDK, ends the process over an exception of that turn before it warns.
- With `--unhandled-rejections=throw`, Bun prints the error it raises from a rejection,
  then what the promise was rejected with: an error twice, and any other value once in
  the error Bun wraps it in (`ERR_UNHANDLED_REJECTION`) and once as it is. With the SDK
  it prints the first only. The report has the value as it is.
- A rejection made in the program's last callback, in a program that has never used
  `process` itself: Bun prints it as it prints one made earlier, twice with `throw`, and
  followed by its warnings with `strict`. The SDK uses `process`, and Bun then prints the
  error once, as it does in any program that uses `process`.
- A listener for `uncaughtExceptionMonitor` is told of a crash twice, as on Node. A
  rejection that Bun raised as an exception (with `throw` or `strict`, and a program
  that fails as it starts) is called an `uncaughtException` the second time.
- Bun runs the rest of the turn of the event loop a crash came in before it ends the
  process, and so does the SDK: every crash of that turn is printed and reported, and a
  `process.exit()` there ends the process with its code (with exit code 1 if it gives
  none), before the report has left. If the program ends itself later, while a report is
  on its way (`process.exit(0)` in a shutdown handler), the SDK prints the error, and
  the exit code is 1, as the crash would have made it, also where something began to
  listen for `exit` after the crash (it is told the code the program gave), and where
  something that `process.exit()` runs throws, such as a handler of signal-exit's, also
  where `process.exit()` was called from an async function: that error is printed too
  (the parent of a worker thread hears it), and where your code catches it as it comes
  out of `process.exit()`, the program ends with exit code 1 once that code has
  returned. Where a listener for `exit` of yours that was there before the crash ends
  the program itself then, with a code of its own, the program ends with that code, as
  it does without the SDK, and the error is printed (a worker thread ends with 1, see
  below); where what that runs throws, its error is printed too, the next listener is
  told, and the program ends with exit code 1, the crash's. What a listener for `exit`
  of yours throws then is printed too, before the crash where that listener was there
  before the crash (Bun prints the crash first), and also in a worker thread, where Bun
  prints nothing and tells the parent of the crash.
- In a worker thread, Bun ends the worker at a crash and tells its parent, whose
  `Worker` emits `error`; the worker's exit code is 1 after an exception, and 0 after a
  rejection. With the SDK, the worker runs on while the report leaves. If it ends itself
  in that time, in the crash's turn or later, it ends at once with exit code 1, also
  where your listener for `exit` ends it again with a code of its own, and the error is
  printed; its listeners for `exit` are told the code it gave (in a worker that is not
  the first thread of the process to end too, see [Bun](#bun)), and its parent hears
  only the exit code, not the error. The report arrives if it had left by then, which it
  seldom has where the worker ends itself in the crash's turn or soon after: it has to
  be sent first, which took 20 to 50 milliseconds to a server on the same machine, and
  takes longer to one across the internet.
- Where that turn ends is not quite where Bun ends it. Left to itself, Bun also runs a
  little of what comes straight after: after a rejection, the timers then due, and after
  an exception, what the turn's `setImmediate` callbacks queue. A program that ends
  itself there keeps its own code without the SDK, and ends with exit code 1 with it.
  A crash there is printed by Bun without the SDK; with it, it is reported and not
  printed.
  The other way round, once the report has left, the SDK hands the crash back to Bun,
  which runs a little past that turn too: a program that ends itself then keeps its own
  code. A program that fails as it starts (an exception at the top level of its code)
  has no rest of its turn: once Bun has told the listeners, it runs nothing more of it,
  and with the SDK a program that ends itself after that ends with exit code 1. Except
  with `throw` and `strict`, where the SDK can't tell such a failure from a rejection: a
  `process.exit()` in what the program had queued keeps its code.

## Settings in Node.js

`CATCH_API_KEY`, `CATCH_VERSION`, `CATCH_ENVIRONMENT` and `CATCH_BASE_URL` are used for
whatever `init()` was not given. They are read when an event is sent, so it does not
matter whether your `.env` file is loaded before or after the import.

## Bun

Bun runs the Node.js build. `init()`, `log()`, the settings, delivery and crashes work as
described above, and each event says it came from Bun: its `runtime` is `bun`, where
Node's is `node`. The package is tested on Bun 1.3 with real Bun programs, each run beside
the same program on Node, or on Bun without the SDK.

- **`Bun.serve`** answers an error thrown in a request with a 500 of its own, prints it,
  and goes on serving. Nothing else in the process is told of it, so the SDK reports
  nothing. Report it from the server's `error` handler:

  ```ts
  Bun.serve({
    fetch(request) {
      // ...
    },
    error(error) {
      log(error.message, 'server', undefined, undefined, error);
      return new Response('Something went wrong', { status: 500 });
    },
  });
  ```

  A rejection that nobody awaited in a request is reported, and Bun goes on serving.
  Servers built on `node:http`, Express among them, work as they do on Node, and so
  does `@catch.dev/nest` on Nest's Express and Fastify platforms.
- **A `.env` file** in the folder the program starts in is read by Bun itself, so the
  settings can be there. A variable that is already set wins over the file, also when it
  is set to nothing.
- **An error that an async function makes after an `await`** and returns without throwing
  it has no stack on Bun 1.3, and its event has none either. Throw it and catch it, or
  log it in the function that makes it.
- **`bun build`** bundles the Node.js build for `--target=bun` and `--target=node`, and a
  program made into one file with `--compile` reports as Bun.
- **`process.exitCode`** reads 0, where it reads `undefined` on Node, once a crash
  that the SDK held back has been handed to a listener for `uncaughtException` that your
  app added while the report left. Bun keeps an exit code once one has been set, and the
  SDK sets 1 while it holds a crash, as Bun does as it prints one. The SDK then puts back
  the code from before the crash, so where your app set 1 itself in that time, or Bun
  did for a rejection it warned about (`--unhandled-rejections=warn-with-error-code`),
  the process ends with 0.
- **Once Bun has emitted `beforeExit`**, it ends the process over an uncaught exception
  at once and tells no listener, yours included (Bun 1.3). An exception thrown in work
  that a `beforeExit` listener started is printed, and not reported. A rejection there
  is reported.
- **A worker thread that ends itself** with `process.exit()` ends at once, as on Node,
  whichever `process.exit` it calls, also one that your app or a library took before
  `init()` ran (`import { exit } from 'node:process'`, `const { exit } = process`), and
  also where a library such as signal-exit, which execa and write-file-atomic load, has
  put a `process.reallyExit` of its own in front of the SDK's: what it logged that has
  not left by then is not sent, and nothing is sent from then on. The report of a crash
  that has not been answered is given up too. Except where it ends itself from a
  listener for `beforeExit`, or from work that listener started: Bun 1.3 does not end
  such a worker while a request is open, your app's own included, and tells that
  listener again each time it ends the worker. So the worker ends once what the SDK is
  sending is answered, and 10 seconds after it left at most (where catch.dev can't be
  reached and the connection does not fail, 10 seconds later than without the SDK), and
  the SDK's own requests don't make Bun tell that listener again. Where your listener
  logs and then ends the worker in the same callback, Bun tells it once more before the
  worker ends, as it does any such listener that starts work and then ends the worker. A
  `process.exit` that does not end the worker, such as one that a test runner puts in
  place, changes nothing: what the worker logs after it is sent. A copy of version 1.0.5
  of the SDK in the same worker, which a library may bring with it, still keeps the
  worker going while a request of that copy's is open.
- **Listeners for `exit`** are told by Bun 1.3 only in the first thread of a process to
  end, the main thread included. A worker thread counts where it ends itself with
  `process.exit()`, and also where it ends otherwise once it has listened for any event
  of `process`, which one with the SDK set up always has. Bun tells those of no other
  thread. Where the SDK is set up in such a thread, it tells them as the thread ends
  itself with `process.exit()`, with the code it gave, as Bun does; where it holds a
  crash then, the thread ends with exit code 1 and the error is printed. What a listener
  throws is printed, or goes to your listener for `uncaughtException` where one is there
  by then, and the next is told, as Bun does in the main thread. As Bun does in the
  first thread, the SDK tells them only the first time the thread ends itself: where it
  does not end after all (what `process.exit()` runs throws, and your code catches it),
  none is told as it ends later, not even one added since. (In a worker thread that is
  the first of its process to end, where Bun tells them itself, a listener that throws
  kills the whole process with SIGTRAP, with nothing printed, where nothing listens for
  `uncaughtException`: with the SDK as without it. While the SDK holds a crash, it takes
  that error, prints it, and the next listener is told, except where the crash is a
  rejection, the worker ends itself with a `process.exit` taken before `init()`, and a
  listener of yours ends it again, and what that runs throws.) Nothing tells them where
  the thread runs out of work, or where the SDK is not set up in it, or where a library
  such as signal-exit has put a `process.reallyExit` of its own in front of the SDK's
  after the SDK last sent anything, or has put back the one it found as it loaded
  (signal-exit does once its last handler is removed), and the thread then ends with a
  `process.exit` taken before `init()`: that passes the SDK by, and a crash it holds
  then is not printed, and does not change the exit code (its report arrives if it had
  left). A thread that ends itself with a `process.reallyExit()` call of its own (Bun's
  function that `process.exit()` calls once it has told the listeners) has them told by
  the SDK, with the code it gave. Bun, left to itself, tells them then only in the main
  thread, and only where it is the first thread of its process to end: they are told a
  second time there, by Bun, with the code it ends with.
- **A worker thread that its parent ends with `terminate()`** once the worker has run out
  of work (while your listener for `beforeExit` runs, or while the SDK reports a rejection
  made in the worker's last callback) ends once what the SDK is sending is answered, and
  10 seconds after it left at most. Bun 1.3 runs nothing more of such a worker's, and
  does not end it while a request is open, your app's own included.

## The access key

The key names your app. It is not a secret: in a browser anyone can read it. It only
lets events be sent.

## License

Apache-2.0
