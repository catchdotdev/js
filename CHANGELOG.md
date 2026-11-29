# Changelog

## Unreleased

Changes since the versions in each `package.json`. Some change what an app sees; those
are marked **changed**.

### @catch.dev/core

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
  SDK. Once the report has left (2 seconds at most) the SDK takes its listener away and
  throws the error again, so Node prints it and exits with code 1, or tells a worker's
  parent. The SDK's listener used to be what kept a crashed process running. An app
  with its own `uncaughtException` listener decides for itself, as before.
- **changed** The same for an unhandled promise rejection, in Node's default mode. An
  app that listens for `uncaughtException` gets each rejection there, as it does
  without the SDK. With `--unhandled-rejections=warn`, `warn-with-error-code` or
  `none`, or when the app has its own `unhandledRejection` listener, the rejection is
  reported and the process carries on as Node has it, exit code included.
- With `--unhandled-rejections=strict` a rejection ends the process, or goes to the
  app's own `uncaughtException` listener, as it does without the SDK. Reports are sent
  with Node's own http client where there is one to be had (Node 20.16 and 22.3
  onwards): in that mode, on Node 22, `fetch` stops working in a process once a
  rejection has been raised.
- Next.js keeps its server running through an unhandled rejection, and from 16 on
  prints it. Both stay as they are; the rejection is reported.
- Beside another crash reporter the process still ends. Two reporters that each ask
  "is mine the only listener?" would both stand back; the SDK's listener carries the
  mark Sentry's Node SDK leaves out of that count.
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
- New options: `trackActivity: false` (no activity pings) and `rememberVisitor: false`
  (nothing stored in the browser). Script tag: `data-activity="off"`,
  `data-remember-visitor="off"`. Nothing is written to storage before `init()`.
- The browser build can be loaded where there is no page (server rendering) without
  failing, and keeps no visitor or user there.
- Two copies on one page (the script tag twice, or the tag and a bundled copy) report
  an error once.
- `import '@catch.dev/core'` resolves to the browser build in bundlers.

### @catch.dev/nest

- **changed** Requests are answered as Nest answers them without the filter: the same
  status, body, headers and log line. On NestJS 11.2 and later that is Nest's own doing
  (the filter hands each exception back to it); on earlier versions the filter answers
  as NestJS 10's built-in filter does. It used to answer every error with the
  exception's own message (database errors, file paths) in a body of its own shape,
  and failed on the Fastify adapter.
- What is answered with a status below 500 is not reported.
- Reports carry the declared route, not the requested address.
- In a GraphQL resolver it reports and leaves the answer to Nest.
- Installs beside NestJS 11 and 12 as well as 10 (the peer range allowed 10 only). It
  is tested against all three, on the Fastify and on the Express adapter, by asking
  each route of the same app with and without the filter.

### @catch.dev/express

- **changed** `Catch.identify(res, id)` only records the user for that request. It also
  used to send a `ping` event.
- Errors with a 4xx status are not reported. Reports carry the method and the declared
  route.

### @catch.dev/react

- The `ErrorBoundary` reports on its own. It used to report only when given a `log`
  prop.
- New `fallback` prop.
- The package is marked `'use client'`, so a server component (the Next.js app router)
  can import and render the boundary directly.

### @catch.dev/next

- React is no longer bundled into the package. It was: the browser build was 37 kB, and
  the `ErrorBoundary` was built on a second copy of React instead of the app's. `react`,
  `next`, `@catch.dev/react` and `@catch.dev/core` are the app's own.
- `next@^12` is no longer a hard dependency.
- Named exports alongside the default one, with their types.

### @catch.dev/browser-script

- **changed** `window.CatchDevErrors` (`identify`, `log`) is the script's name on the
  page. `window.identify` is still set, unless the page's own code has defined one.
- Installs with npm: the package no longer depends on `workspace:*`.

### @catch.dev/feedback

- Cancel and Escape work while a report is being sent, and stop it. A send that got no
  answer used to leave a dialog over the page that could not be closed.
- A send is given up on (and tried once more) after a minute plus the time a slow
  connection needs to upload the screenshot.
- Sending again from the same reporter is the same report: the server keeps one.
- Reports are sent over https only (plain http for localhost), never follow a redirect,
  and never carry cookies. The endpoint can be a path on your own site.
- The user can remove the screenshot before sending. `screenshot: false`
  (`data-screenshot="off"`) turns screenshots off for the whole app.
- The launcher appears on pages whose Content-Security-Policy requires Trusted Types.
- The script tag's settings are read from the real `<script>` element only (see core).
- Closing the reporter gives focus back to the button that opened it.

### All packages

- Apache-2.0 `LICENSE` in every published package.
- Published files, types and runtime dependencies corrected (build tools were listed as
  runtime dependencies; three packages published their sources instead of their build).
- The packages name the versions of each other they need, in place of `*`.
- The tests run against NestJS 10, 11 and 12, React 18 and 19, and Next.js 14, 15
  and 16.
- Every package loads with `import` and with `require()`, with types for both: each
  ships a CommonJS build beside its ES module one. A CommonJS project (what `nest new`
  sets up, most Express apps, Jest in its default mode) could not load them before
  Node 22.12. Loaded both ways in one Node process, `@catch.dev/core` is still one copy.
