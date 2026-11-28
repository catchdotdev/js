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
  or `unhandledRejection` listener, or Node was started with
  `--unhandled-rejections=warn`, `warn-with-error-code` or `none`, the SDK reports and
  leaves the rest as it is, exit code included. One limit: with
  `--unhandled-rejections=strict` an unhandled rejection ends the process as usual but
  is not reported, because Node (22) never sends a request started at that point.

Bundlers pick the browser build on their own. To name one, import
`@catch.dev/core/browser` or `@catch.dev/core/node`.

The package is an ES module and needs Node 18 or later. From a CommonJS project,
`require('@catch.dev/core')` works on Node 22.12 or later.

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

## Settings in Node.js

`CATCH_API_KEY`, `CATCH_VERSION`, `CATCH_ENVIRONMENT` and `CATCH_BASE_URL` are used for
whatever `init()` was not given. They are read when an event is sent, so it does not
matter whether your `.env` file is loaded before or after the import.

## The access key

The key names your app. It is not a secret: in a browser anyone can read it. It only
lets events be sent.

## License

Apache-2.0
