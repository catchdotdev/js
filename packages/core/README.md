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
  or `unhandledRejection` listener, or Node was started with another
  `--unhandled-rejections` mode, the SDK reports and leaves the rest as it is, exit
  code included. The same goes for a framework that keeps its server running through
  such errors, as Next.js does. More under [Crashes in Node.js](#crashes-in-nodejs).

Bundlers pick the browser build on their own. To name one, import
`@catch.dev/core/browser` or `@catch.dev/core/node`.

It loads with `import` and with `require()`, on Node 18 or later, and comes with its
types.

## Reporting by hand

```ts
try {
  await chargeCard(order);
} catch (error) {
  log(error.message, 'checkout', undefined, undefined, error, { orderId: order.id });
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

The server records the address the event came from and an approximate location derived
from it. No cookies are set and none are sent.

To count active visitors, a `ping` event is sent when the visitor clicks, types or
touches, at most once every five minutes.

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
the console.

Without an access key nothing is sent.

## Crashes in Node.js

The SDK is not a listener for `uncaughtException`. It watches, and becomes one only for
a crash that nobody else is listening for, for as long as its report takes to leave.
So whatever decides by counting the listeners gets the answer it would get without the
SDK:

- **A process manager** such as PM2 in cluster mode, which ends a crashed process and
  starts a new one unless your app has a listener of its own, still does. PM2 ends the
  process at once, so the SDK's report of that crash may not have left.
- **Another crash reporter** such as Sentry still ends the process once its own report
  has left, which usually leaves time for this one's too.

What does differ from a process without the SDK:

- The error Node prints at the end is thrown from the SDK's file, so the line of source
  shown above it is the SDK's. The error, its message and its stack are yours.
- A listener for `uncaughtExceptionMonitor` sees a crash that the SDK held back twice:
  when it happened, and when the SDK throws it again.
- An unhandled rejection that the SDK passes on to your `uncaughtException` listener
  arrives with the origin `uncaughtException`, where Node says `unhandledRejection`.
- With `--unhandled-rejections=strict`, Node also prints its warning about the
  rejection before the process ends. If your app listens for `unhandledRejection` in
  that mode, the process ends at once, as it does without the SDK, and the report may
  not have left.
- A promise library that raises `unhandledRejection` for its own promises (Bluebird, Q)
  is told that somebody listened. One that would have printed the rejection, as
  Bluebird does, then stays quiet, so the SDK prints it, and reports it.
- An `uncaughtException` event that your code emits by hand is not reported: only what
  Node raises is.

## Settings in Node.js

`CATCH_API_KEY`, `CATCH_VERSION`, `CATCH_ENVIRONMENT` and `CATCH_BASE_URL` are used for
whatever `init()` was not given. They are read when an event is sent, so it does not
matter whether your `.env` file is loaded before or after the import.

## The access key

The key names your app. It is not a secret: in a browser anyone can read it. It only
lets events be sent.

## License

Apache-2.0
