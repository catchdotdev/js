# Changelog

## Unreleased

Changes on main that no version on npm has yet. Raising a package's version releases
them: move them under that version's heading in the same change.

### @catch.dev/core

Bun

- An event sent from Bun says so: its `runtime` is `bun`. It used to say `node`.
- A crash is printed as Bun prints it without the SDK, with the program's own line of
  source and frames. It used to show the line of the SDK that handed it back, and none of
  the program's frames.
- Every crash of one turn of the event loop is printed, and its report leaves before the
  process ends, as Bun prints them all without the SDK. One used to be printed.
- A program that calls `process.exit()` while the report of its crash leaves ends with
  exit code 1, as the crash would have made it. It used to end with the code it gave, 0
  for none. Called in the rest of the crash's own turn of the event loop, which Bun runs
  too, `process.exit()` ends the process with its code, as without the SDK. A worker
  thread ends with exit code 1 in both cases, also where a library such as signal-exit
  (which execa and write-file-atomic load) has put a `process.reallyExit` of its own in
  front of the SDK's (unless it did so after the SDK last sent anything, or has put back
  the one it found as it loaded, and the worker then ends with a `process.exit` taken
  before `init()`), and its parent hears the exit code, not the error (Bun, left to
  itself, ends it at the crash and tells its parent, with exit code 0 after a
  rejection). Its report arrives only if it had left by then.
- Where the app's own listener for `exit` ends the main thread itself, with a code of
  its own, while the report of a crash leaves, the error is printed, and the program
  ends with that code, as without the SDK. It used to end with the error unprinted.
- Where something that `process.exit()` runs throws as a program ends itself while the
  report of its crash leaves, such as a handler of signal-exit's, that error is printed
  too, or the parent of a worker thread hears it, and the thread ends with exit code 1
  at once, as Bun ends it at the crash without the SDK. So also where the app's own
  listener for `exit` ends it with a code of its own, where `process.exit()` was called
  from an async function, and where the app took every listener for `exit` away first.
  Where the app catches that error as it comes out of `process.exit()`, the thread ends
  with exit code 1 once the code that caught it has returned. The program used to run
  on until the crash's report was answered, and that error was not printed.
- Bun 1.3 tells the listeners for `exit` only in the first thread of a process to end,
  and a worker thread with the SDK set up counts. In any other thread with the SDK set
  up, the main thread's included, the SDK tells them as the thread ends itself with
  `process.exit()`, with the code it gave, and a crash it holds then still ends the
  thread with exit code 1 and is printed, unless a library such as signal-exit has put a
  `process.reallyExit` of its own in front of the SDK's after the SDK last sent
  anything, or has put back the one it found as it loaded, and the thread ends with a
  `process.exit` taken before `init()`. What a listener throws is printed, or goes to
  the app's listener for `uncaughtException` where one is there by then, and the next is
  told, also while a crash is held, as Bun does in the main thread. They are told only
  the first time the thread ends itself, as Bun tells them in the first thread. Once
  such a worker had ended, the main thread's listeners were never told, and it ended
  with the code it gave, its error unprinted.
- In a worker thread that is the first of its process to end, a listener for `exit`
  that throws as the worker ends itself while the report of a rejection leaves no longer
  kills the whole process (SIGTRAP, nothing printed): its error is printed and the next
  listener is told, as while the report of an exception leaves.
- A program that fails as it starts ends with exit code 1, as without the SDK. A
  `process.exit()` it had queued used to set the code.
- A rejection made in a program's last callback (an `async main()` that fails as a
  script ends) is reported, in a worker thread too, unless the app listens for
  `beforeExit` there and starts no work as it is told, or ends the worker before the
  report has left. Bun ended the process as soon as it had told the SDK of it, so the
  report never left. The process then ends as without the SDK: with exit code 1 and the
  error printed, also where an async listener of the app's for `beforeExit` ends it
  after an `await`, or where what that listener starts ends it with a code of its own.
  Where that listener handles the rejection, it is not reported, and the process goes on
  as without the SDK, but for work of that listener's that makes no timer, and where the
  code that handles it comes after an `await` and also ends the process (the README says
  more). What that listener starts runs to its end, and after a crash for 2 seconds at
  most. A report that gets no answer is given up after 2 seconds, in a worker thread
  too, and is not sent again.
- What an async listener of the app's for `beforeExit` does after an `await` runs only
  where Bun runs it without the SDK: in a program that has used `process.nextTick`,
  directly or through a module such as `node:http`, or while something is still running,
  a report on its way included. The SDK used `process.nextTick` once the app added a
  listener for rejections after `init()`, or put the SDK's back, and, with
  `--unhandled-rejections=strict`, to send what the app logs, which now goes with `fetch`.
- The stack of a program that failed as it started, in a top-level `await`, keeps its
  message.
- A worker thread that ends itself with `process.exit()` from a listener for
  `beforeExit` ends with its code once what the SDK is sending is answered, and 10
  seconds after it left at most (Bun 1.3 does not end such a worker while a request is
  open), whichever `process.exit` it calls, one taken before `init()` included, and also
  where a library such as signal-exit has put a `process.reallyExit` of its own in front
  of the SDK's. It used to wait for good where that listener logged a line and then
  ended the worker, and Bun told it again each time: it sent its line over a hundred
  times.
- A listener of the app's for `beforeExit` that logs a line as a rejection made in the
  program's last callback is reported is told once, as without the SDK. It used to be
  told twice, and its line was sent twice.
- A request that gets no answer is given up after 10 seconds also in a worker thread
  that its parent ended with `terminate()` once it had run out of work, where Bun runs
  none of the worker's timers. Such a worker, and its parent, used to wait for good.

Node.js

- A worker thread that crashes, and ends itself with `process.exit()` while the report
  leaves, ends with exit code 1, and its parent's `Worker` emits `error`, as without the
  SDK, also where the worker's code catches what `process.exit()` throws, and where it
  then calls `process.exit()` again. The parent used to hear only the exit code. On
  Node 20.16 and later, and 22.3 and later.

## @catch.dev/feedback 0.1.1

- The reporter opens on a page that stands still. Chrome shares the tab, but may send no
  picture of it until something on the page is drawn anew. So the reporter often never
  opened, while the button stayed hidden and the tab stayed shared. The widget now has the
  page drawn anew, with a line too faint to see, until the picture is taken.
- The picture is of the whole page. With a browser window smaller than the screen, Chrome
  scales the page up as it begins to share it, and the widget could catch it halfway: the
  page small in one corner and the rest black, or a part of it magnified. It now waits 0.4
  seconds for the page to settle.
- Someone who ends the sharing before the picture is taken gets the reporter without one,
  and it says so. A small black square used to be attached.
- A browser that sends no picture within 5 seconds no longer holds the reporter up: it
  opens without one and says so, the button comes back and the sharing ends.

## First release on npm

`@catch.dev/core` 1.0.5, `@catch.dev/react` 0.0.5, `@catch.dev/next` 1.0.8,
`@catch.dev/nest` 1.0.12, `@catch.dev/express` 1.0.6, `@catch.dev/browser-script` 1.0.20
and `@catch.dev/feedback` 0.1.0. Some of the changes below change what an app sees;
those are marked **changed**.

### @catch.dev/core 1.0.5

Delivery

- A failed send no longer freezes the page or the server. Failed events were retried in
  a loop that never paused: every five minutes, with one failed event waiting, the page
  (or a Node server's event loop) stopped for up to a minute at a time. Retries now run
  on a timer: an event is tried five times in all, with growing gaps.
- An answer with an empty body counts as delivered. It used to be parsed as JSON, fail,
  and be sent again.
- A request that gets no answer in 10 seconds is given up on and retried later.
- At most 120 events a minute are sent, and at most 30 failed ones wait.
- **changed** `line` and `column` are sent as they are: empty when unknown, and the
  column is the column (it used to repeat the line). The server groups events by them
  when it cannot resolve the first stack frame, so such errors show up as new issues
  once after upgrading.
- Nothing is sent without an access key, and nothing is printed to the console. The
  access key and every message used to be.
- Requests never carry cookies.

Node.js

- **changed** A process that hits an uncaught exception ends as it would without the
  SDK. The SDK is no longer a listener for `uncaughtException`, which is what used to
  keep a crashed process running. It watches, and for a crash that nobody else listens
  for it holds the process back until the report has left (2 seconds at most), then
  hands the error back: Node prints it and exits with code 1, or tells a worker's
  parent. An app with its own `uncaughtException` listener decides for itself, as
  before.
- A process manager or another crash reporter that ends a crashed process only when
  it finds no listener but its own (PM2 in cluster mode, Sentry) finds none of the
  SDK's, and goes on as it does without it. Where such a listener ends the process at
  once, as PM2's does, the SDK's report may not have left.
- **changed** The SDK listens for `unhandledRejection` only while something else does,
  and then only reports. It used to listen all the time, which kept a process running
  through rejections that end it without the SDK. While nothing else listens, Node
  does with a rejection what it does by itself. In its default mode that is to raise
  it as an uncaught exception: reported and handed back like any other crash, and
  printed by Node as it prints a rejection. An app that listens for
  `uncaughtException` gets each rejection there, with the origin Node gives it. A
  program that fails as it starts (an ES module that throws, or awaits a promise that
  rejects) ends with the error printed and exit code 1, in every mode.
- With `--unhandled-rejections=warn` or `warn-with-error-code`, Node's warnings and its
  exit code are Node's own, and the report is made from the warning. With `none`, Node
  tells only the listeners: a rejection is reported when the app has one.
- A promise library that raises `unhandledRejection` for its own promises (Bluebird,
  Q, zone.js) finds the listeners it finds without the SDK, and prints or keeps quiet
  as it does by itself. Its rejections are reported when something listens for them
  (zone.js from 0.14 on does not say what was rejected, so there is nothing to report).
  The same goes for a test runner that passes a rejection on by hand (Mocha). Where
  the global `Promise` is such a library's (zone.js, or Bluebird set as the global
  one), a process still ends over a rejection of one of Node's own promises.
- With `--unhandled-rejections=strict` a rejection ends the process, or goes to the
  app's own `uncaughtException` listener, as it does without the SDK. One that the
  app's own listener for rejections then throws again is reported once, whatever it
  was rejected with. Reports are sent
  with Node's own http client where there is one to be had (Node 20.16 and 22.3
  onwards): in that mode, on Node 22.13 and later, `fetch` stops working in a process
  once a rejection has been raised.
- Next.js keeps its server running through an unhandled rejection and prints it. Both
  stay as they are; the rejection is reported.
- A listener of the app's that ends the process at once (`process.exit(1)` inside an
  `uncaughtException` listener) leaves the report no time: nothing is sent. The README
  said such errors are reported; it now says what to do about it.
- If a program ends by itself while the report of its crash is on its way (a shutdown
  handler that calls `process.exit(0)`), the error is printed and the exit code is 1,
  as the crash would have had it.
- Left to Node, and not reported: an error thrown while the process is already
  exiting, and a rejection in a process started with `--abort-on-uncaught-exception`.
  An app that has taken uncaught exceptions over
  (`process.setUncaughtExceptionCaptureCallback`) is handed every one as it comes, and
  each is reported.
- **changed** Only what Node itself raises is reported. An `uncaughtException` event
  that code emits by hand (`process.emit`) is left alone.
- On Bun, which ends a process over an unhandled rejection without raising an
  exception first, the SDK holds the rejection until its report has left, then steps
  aside and gives it back to Bun. One that a listener of the app's in front of the
  SDK's has handled (`prependOnceListener`, a test runner passing it on) is left to
  it. Started with `--unhandled-rejections`, Bun raises,
  warns or ends the process as Node does in that mode, and the SDK does what it does
  on Node, except that Bun never says that a listener has been removed. Once the
  app's listener for rejections has gone, the SDK steps aside: with `throw`, as soon
  as one added with `once()` has been called; otherwise at the next rejection, which
  it reports and gives back to Bun at once, for Bun to deal with as it does when
  nobody listens. Where Bun only warns, a rejection is reported when something
  listens for it.
- **changed** `identify()` does nothing on a server. It used to send a `ping` event,
  which counted nobody: an event from a server has no visitor.
- `CATCH_API_KEY`, `CATCH_VERSION`, `CATCH_ENVIRONMENT` and `CATCH_BASE_URL` are read
  when they are needed. They used to be read when the package was first imported, so
  an app that loads its `.env` file after its imports sent nothing.

Browser

- **changed** The browser keeps its ids under its own names, `catchdev.visitorId` and
  `catchdev.userId`. It used to read and overwrite `vid` and `userId`, names an app may
  use itself, and sent the app's own `userId` with every event. Visitors get a new
  anonymous id once. The old two keys are left as they are: they may be the app's.
- Your `window.onerror` is left in place; errors are listened for with
  `addEventListener`.
- A promise rejected with nothing, or with something that is not an `Error`, is
  reported instead of throwing inside the SDK.
- The script-tag settings are read from the real `<script>` element only. An element
  named `currentScript` injected into the page could point the SDK at another server.
- **changed** An activity ping is marked as one (`type: "activity"`) and carries nothing
  about the visitor. It was an event called `ping`, with their ids and browser, which the
  server could not tell from an app's own `log("ping")`.
- New options: `trackActivity: false` (no activity pings) and `rememberVisitor: false`
  (nothing stored in the browser). Script tag: `data-activity="off"`,
  `data-remember-visitor="off"`. Nothing is written to storage before `init()`.
- The browser build can be loaded where there is no page (server rendering) without
  failing, and keeps no visitor or user there.
- Two copies on one page (the script tag twice, or the tag and a bundled copy) report
  an error once.
- `import '@catch.dev/core'` resolves to the browser build in bundlers.

### @catch.dev/nest 1.0.12

- **changed** Requests are answered as Nest answers them without the filter, because
  the filter now is Nest's own: it extends the built-in filter of the NestJS you have
  installed, and that answers, through your app's HTTP adapter. It used to answer
  every error with the exception's own message (database errors, file paths) in a
  body of its own shape, and failed on the Fastify adapter.
- **changed** Give the filter the app: `new CatchGlobalExceptionFilter(app)`, or
  register it as an `APP_FILTER` provider and Nest supplies what it needs.
  `new CatchGlobalExceptionFilter(key)` still works: Nest's filter still decides what
  to answer, the package writes it, and says so once in the log.
- Global exception filters of the app's own keep answering what they answer. A filter
  that catches everything, registered after them, is the one Nest gives every
  exception to: the app's filters never ran. This one now hands an exception on to
  the filter of the app that Nest would have picked without it, and reports it if the
  request ends as a server error. Registered before a filter of the app that catches
  everything, it is never called, and says so once in the log.
- New `reportException(exception, host)`, to call from an exception filter of your
  own: for what a filter bound with `@UseFilters()` answers, which no global filter
  sees. It reports a request once however many filters call it, and outside HTTP
  each exception once for each message (the handlers of one event that fail are each
  reported), whenever they call it (a filter may answer after an `await`).
- It takes a microservice as it takes an app
  (`new CatchGlobalExceptionFilter(microservice)`), and outside HTTP does not report
  what an app throws to answer its client (`RpcException`, `WsException`), nor what a
  filter that the app has for that kind of exception answers there. A microservice
  connected to an HTTP app is asked when it shares the app's filters
  (`inheritAppConfig`), as Nest has it.
- What is answered with a status below 500 is not reported. The report is made once
  the response has finished, by the status the client got. Work that fails after the
  client has gone is reported too. A request that comes to the filter twice (the
  answer could not be sent) is reported once, for the exception it ended with.
- Reports carry the declared route, not the requested address.
- In a GraphQL resolver it reports and leaves the answer to Nest.
- NestJS 12 no longer warns at every start about a constructor it cannot fill.
- An app that ends up with two copies of NestJS has its `HttpException`s answered as
  what they are, and not with 500.
- Installs beside NestJS 11 and 12 as well as 10 (the peer range allowed 10 only), and
  names `@nestjs/core` as a peer beside `@nestjs/common`. It is tested against all
  three, on the Fastify and on the Express adapter, by asking each route of the same
  app with and without the filter.

### @catch.dev/express 1.0.6

- **changed** `Catch.identify(res, id)` only records the user for that request. It also
  used to send a `ping` event.
- Errors with a 4xx status are not reported. Reports carry the method and the declared
  route.

### @catch.dev/react 0.0.5

- The `ErrorBoundary` reports on its own. It used to report only when given a `log`
  prop.
- New `fallback` prop.
- The package is marked `'use client'`, so a server component (the Next.js app router)
  can import and render the boundary directly.

### @catch.dev/next 1.0.8

- React is no longer bundled into the package. It was: the browser build was 37 kB, and
  the `ErrorBoundary` was built on a second copy of React instead of the app's. `react`,
  `next`, `@catch.dev/react` and `@catch.dev/core` are the app's own.
- `next@^12` is no longer a hard dependency.
- Named exports alongside the default one, with their types.
- In the app router, server code that imports the main entry gets the tracker's server
  build (a `react-server` entry). The main entry is a client module, and Next.js does
  not let a route handler call what a client module exports.

### @catch.dev/browser-script 1.0.20

- **changed** `window.CatchDevErrors` (`identify`, `log`) is the script's name on the
  page. `window.identify` is still set, unless the page's own code has defined one.
- Installs with npm: the package no longer depends on `workspace:*`.

### All packages

- Apache-2.0 `LICENSE` in every published package.
- Published files, types and runtime dependencies corrected (build tools were listed as
  runtime dependencies; three packages published their sources instead of their build).
- The packages name the versions of each other they need, in place of `*`.
- The tests run against NestJS 10, 11 and 12, React 18 and 19, and Next.js 14, 15
  and 16.
- Every package but the script tag one loads with `import` and with `require()`, with
  types for both: each ships a CommonJS build beside its ES module one. A CommonJS
  project (what `nest new` sets up, most Express apps, Jest in its default mode) could
  not load them before Node 22.12. Loaded both ways in one Node process, the server
  build of `@catch.dev/core` is still one copy.

### @catch.dev/feedback 0.1.0

The first release: the in-app feedback widget for the web, beside the iOS and Android
reporters.

- A launcher button (or `presentReporter()` from a button of the app's, or a keyboard
  shortcut) opens the reporter: a screenshot of the page, which the user can draw on or
  remove, a note, and an optional **Contact email** field (`contactField: true`).
- The browser asks what to share each time. `screenshot: false` (`data-screenshot="off"`)
  turns screenshots off for the whole app; nothing on a page is masked.
- The reporter is a modal dialog above everything on the page, the page's own modal
  dialogs included. It says **Report sent** when the server has stored the report, and
  only then.
- Reports go over https only (plain http for localhost), never follow a redirect, and
  carry neither the page's cookies nor its address. The endpoint can be a path on the
  app's own site.
- A send that gets no answer is given up on after a minute, plus the time a slow
  connection needs to upload the screenshot, and tried once more. Sending again from the
  same reporter is the same report. After a 429, Send waits for as long as the server
  asked, at most an hour; a Send held back meanwhile reaches the app as `RateLimited`.
- Cancel and Escape work at any time, a send included. Leaving the page while a report is
  on its way asks first.
- Reports name the browser and its major version, and the OS version only where it is
  known: given by the browser (Chrome and Edge, when asked), read from a user agent that
  does not freeze it, or, for Safari 26 on iOS, inferred from Safari's own version.
- Keys pressed in the reporter stay in it: the page's own keyboard shortcuts do not hear
  them.
- One script tag (`data-key`, read from the real `<script>` element only) or the npm
  package, with no dependencies. The tag loaded twice starts one widget, and a bundle
  that imports it keeps it (`sideEffects`). It works on pages whose
  Content-Security-Policy requires Trusted Types, on pages React hydrates as a whole
  document, and on pages that replace their body.
