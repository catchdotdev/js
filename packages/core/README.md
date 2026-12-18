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

It loads with `import` and with `require()`, on Node 18 or later, and comes with its
types.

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

## Traces

`traceparent()` returns a [W3C Trace Context](https://www.w3.org/TR/trace-context/)
header. Send it with a page's requests to your own servers, and an error a server reports
while it answers one names the same trace as the page's own errors.

```ts
import { traceparent } from '@catch.dev/core';

const orders = await fetch('/api/orders', { headers: { traceparent: traceparent() } });
```

In a browser, the page has one trace at a time, and its errors carry it. Each call to
`traceparent()` puts that trace in a header with a new span id. Each time Catch needs the
trace (a call to `traceparent()`, an error to report), it compares the page's path with the
one it found the time before. The same path keeps the trace, and a different one starts a
new trace; a change to the query string or the fragment doesn't. Nothing watches the page
in between, so a page that leaves a path and comes back, with nothing asking for the trace
on the way, keeps the first trace. The feedback widget,
[`@catch.dev/feedback`](https://www.npmjs.com/package/@catch.dev/feedback), uses the same
trace on the same page, so a report names it too.

A router that loads the next page's data before it changes the address, such as React
Router's data routers, Remix, SvelteKit's `load` and TanStack Router, sends those requests
with the trace of the page before. An error your server reports while answering one is
linked to the page the user came from, not to the page that shows the error and its own
errors.

The page's errors carry its trace when the copy of Catch that started first on the page is
`@catch.dev/core` 1.1.0 or later, or the script tag (`@catch.dev/browser-script`) 1.1.0 or
later. The hooks that catch the page's errors belong to that copy, so an older script tag
that starts first reports uncaught errors without a trace.

On the server, the header comes in with the request:

- The Express package, and the NestJS package for HTTP requests, report an error with the
  trace of the request it happened in.
- With Next.js, your own code reports the error. The `onRequestError` hook and the route
  handler in [its README](https://www.npmjs.com/package/@catch.dev/next#on-the-server)
  pass the request's header. A hook of your own that doesn't pass it reports errors
  without a trace.
- Elsewhere, give `log` the request's header in `meta`, as `traceparent`. The event then
  carries the trace and the caller's span, and the header itself is not sent. Where the
  request's headers are an object, as in Node's `http`, Express and Fastify:

  ```ts
  log(caught.message, 'orders', undefined, undefined, caught, {
    traceparent: req.headers.traceparent,
  });
  ```

  Where the request is a Fetch API `Request`, as in `Bun.serve`, Deno, Hono (`c.req.raw`)
  and Next.js route handlers, `request.headers.traceparent` is `undefined`. Ask for the
  header by name:

  ```ts
  log(caught.message, 'orders', undefined, undefined, caught, {
    traceparent: request.headers.get('traceparent'),
  });
  ```

  A value that is not one valid `traceparent` header, such as two of them joined by a
  comma, is left out.
- A server with OpenTelemetry continues the same trace in its own spans.

On a server, `traceparent()` starts a new trace on every call and keeps nothing: a server
answers many requests at once, so the trace of an error there is the one of the request it
was answering.

**In a worker**, as on a server, `traceparent()` starts a new trace on every call and keeps
nothing. Catch started there with `init` reports what your code passes to `log`, with no
trace unless your code passes one:

- In a service worker's `fetch` handler, pass the header of the request it is answering,
  `event.request.headers.get('traceparent')`, as a server does.
- In a worker that a page sends messages to, have the page send its header with the
  message, and pass that:

  ```ts
  // On the page
  worker.postMessage({ task, traceparent: traceparent() });

  // In the worker
  self.onmessage = ({ data }) => {
    try {
      run(data.task);
    } catch (error) {
      const caught = error instanceof Error ? error : new Error(String(error));
      log(caught.message, 'worker', undefined, undefined, caught, {
        traceparent: data.traceparent,
      });
    }
  };
  ```

An error that a dedicated worker doesn't catch goes to its page, and the page's copy of
Catch reports it with the page's trace, unless the page cancels the `error` event on the
`Worker` first.

`traceparent({ sampled: false })` sets the header's sampled flag to `00` instead of the
default, `01`. Catch reports the trace either way; the flag tells your tracing tools
whether to record it. `01` says the request is sampled, so a server whose sampler follows
its caller, as OpenTelemetry's default (`ParentBased`) does, records every request that
carries the header, even if it keeps only a share of the traces it starts itself. With
`00` it records none of them.

Because a trace lasts as long as the page stays on one path, a page left open on one path
(a dashboard that polls, say) keeps adding to that one trace, and some tracing backends
cap the size of a trace.

Only a span id goes in the header: Catch records no span for the page and sends none to
your tracing tools. In Jaeger, Tempo or Honeycomb, the server's span then names a parent
that never arrives.

**Requests to another origin.** A `traceparent` header turns a cross-origin request into
one the browser checks first. It sends an `OPTIONS` request (a preflight), which costs a
round trip, and then the request itself only if the server's answer:

- has a 2xx status,
- names the page's origin in `Access-Control-Allow-Origin` (or says `*`),
- and lists `traceparent` in `Access-Control-Allow-Headers` (or says `*`).

A request with credentials (`credentials: 'include'`, which sends cookies) also needs
`Access-Control-Allow-Credentials: true`, and there `*` counts as neither an origin nor a
header: name them. If your API has never had to answer a preflight, make it answer
`OPTIONS` this way before your pages add the header: until then the browser refuses every
request that carries it. Add the header only to requests to servers you run.

## What is sent, and what is stored

Each event carries the message, the stack trace, the source file, line and column, the
time, your version and environment, and the access key. In a browser it also carries:

| | |
|---|---|
| `userAgent`, `language` | from the browser |
| `visitorId` | a random id, kept in `localStorage` under `catchdev.visitorId`, so one browser counts as one visitor |
| `userId` | only after `identify()`, kept under `catchdev.userId` |
| `traceId` | the page's trace (see [Traces](#traces)): a random id, kept in the page's memory until Catch finds the page on another path |

An event reported with a request's `traceparent` header carries that trace's id and the
caller's span id instead.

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
  code to 1, as the crash would have.
- Above an uncaught exception, Node prints the line of source it was thrown from.
  Handed back by the SDK, the error is thrown from the SDK's file, so that is the line
  shown. Above an unhandled rejection Node shows a line of its own
  (`node:internal/process/promises`), where it shows the line that made the error as
  long as nothing has read the error's stack; the SDK has read it, to report it. The
  error, its message and its stack are as they were.
- A listener for `uncaughtExceptionMonitor` sees a crash that the SDK held back twice:
  when it happened, and when the SDK hands it back.
- With `--unhandled-rejections=strict`, Node also prints its warning about the
  rejection before the process ends. If your app listens for `unhandledRejection` in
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

Bun deals with these errors in its own way, and this package is tested on it only in
passing. What the SDK does there:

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
    report may not have left by then. If your listener throws the rejection again,
    it is reported once, whatever it was rejected with.

What Bun prints can differ from what it prints without the SDK: above an error it
shows where the SDK handed it back and not your own frames, and of several rejections
in one turn it prints one, which need not be the first. And if the program calls `process.exit(0)` while a report
is on its way, the exit code stays 0 there.

## Settings in Node.js

`CATCH_API_KEY`, `CATCH_VERSION`, `CATCH_ENVIRONMENT` and `CATCH_BASE_URL` are used for
whatever `init()` was not given. They are read when an event is sent, so it does not
matter whether your `.env` file is loaded before or after the import.

## The access key

The key names your app. It is not a secret: in a browser anyone can read it. It only
lets events be sent.

## License

Apache-2.0
