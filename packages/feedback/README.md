# @catch.dev/feedback

In-app bug reporting for the web. Drops a floating button into the bottom-right of your
app. A click on it takes a screenshot (the browser asks the user what to share), and the
user can draw on it to point at the problem, type a note, and send it straight to your
catch.dev dashboard (**App → Feedback**).

It is the web sibling of the native [Apple](https://github.com/catchdotdev/catchdev-apple)
and [Android](https://github.com/catchdotdev/catchdev-android) feedback SDKs and speaks the
same wire contract. Zero runtime dependencies, framework-agnostic, and rendered inside a
Shadow DOM so it never collides with your app's styles.

## Install

### npm

```bash
npm install @catch.dev/feedback
```

```ts
import { CatchDev } from '@catch.dev/feedback';

CatchDev.start('ck_your_access_key');
```

### CDN (`<script>`)

```html
<script
  src="https://unpkg.com/@catch.dev/feedback@VERSION/dist/feedback.iife.js"
  data-key="ck_your_access_key"
></script>
```

Put a real version in place of `VERSION`: a tag without one runs whatever is published
next. For the same reason, add an
[`integrity`](https://developer.mozilla.org/docs/Web/Security/Subresource_Integrity)
attribute together with `crossorigin="anonymous"` (without it the browser refuses a
script checked this way), or copy the file and serve it from your own site.

Without a path, the address serves the same file: unpkg and jsDelivr are pointed at it.
In a bundler, `@catch.dev/feedback/dist/feedback.iife.js` is the file to copy.

The script auto-starts from `data-key` and exposes `window.CatchDev`. It also reads
`data-url` (endpoint), `data-environment`, `data-screenshot="off"` and
`data-contact-field="on"`. Loaded as a module (`type="module"`) it does not auto-start;
call `CatchDev.start()` yourself. Loaded twice (a tag manager that fires twice), the
second copy leaves the first in place.

## Who sent a report

Where your site signs someone in, and after `start` on a page that opens with someone signed
in, pass your own user id and their email:

```ts
CatchDev.setUser(user.id, user.email);
```

Each report then says who sent it. The email is what lets you answer: a report with one has
**Reply by email** in your dashboard, which opens your own mail app. Catch itself never writes
to it.

When they sign out without the page reloading, forget them:

```ts
CatchDev.setUser();
CatchDev.setMetadata({});
```

## API

```ts
CatchDev.start(apiKey, options?);     // or CatchDev.start({ apiKey, ...options })
CatchDev.setUser(id, email);          // who is signed in, see above
CatchDev.setMetadata({ plan: 'pro' });// custom key/values (sent as JSON `meta`)
CatchDev.putMetadata('cartId', '42'); // merge a single key
CatchDev.setEnvironment('production');
CatchDev.presentReporter();           // open the reporter manually (call from a click)
CatchDev.isLauncherEnabled = false;   // hide the floating button
CatchDev.isContactFieldEnabled = true; // show the Contact email field
CatchDev.isDebugLoggingEnabled = true;
CatchDev.onFeedbackSent = (r) => console.log(r);
CatchDev.traceparent();               // a header for your app's own requests, see Traces
```

### `start` options

| option | default | notes |
| --- | --- | --- |
| `endpoint` | `https://api.catch.dev` | where reports go: `/api/v1/feedback/report` is added to it. A full `https://` address, or a path on your own site that starts with `/` (`/feedback-proxy`, which sends to `/feedback-proxy/api/v1/feedback/report` on your site's own address, whatever a `<base>` element says). Plain `http` is accepted for `localhost` only |
| `environment` | — | tag reports with an environment name |
| `appVersion` / `appBuild` | — | your release version (no reliable web source) |
| `user` | — | `{ id?, email? }` |
| `launcher` | `true` | show the floating button |
| `screenshot` | `true` | capture the page when the reporter opens; `false` never asks for the screen |
| `contactField` | `false` | show a **Contact email** field in the reporter; an address typed there is sent in place of the user's email (see [Contact email](#contact-email)) |
| `shortcut` | `false` | e.g. `'ctrl+shift+f'` to open the reporter |
| `debug` | `false` | console diagnostics, prefixed `[CatchDev]` |
| `onFeedbackSent` | — | `(result) => void` delivery callback |

## Screenshots

Capture uses the browser-native `navigator.mediaDevices.getDisplayMedia()` — no
dependencies, and the captured canvas is not tainted, so cross-origin content is included.
It needs a secure context (HTTPS or `localhost`) and a click (or the shortcut). The browser
asks what to share every time the reporter opens: Chrome and Edge offer the current tab,
Firefox and Safari ask for a window or the whole screen, and the picture then shows
whatever is on it. Phones and tablets cannot share their screen: there the reporter opens
without a picture and says nothing about one. If the user says no, or capture fails, the
reporter says so and the note is still sent.

The user sees the picture before anything is sent and can remove it with **Remove
screenshot**. Nothing on the page is masked or left out of the picture. If your app shows
data that must not leave it in a picture, turn capture off for everyone with
`screenshot: false` (`data-screenshot="off"` on the script tag): the browser is then never
asked for the screen, and a report carries the note only.

## Contact email

The email you set with `user` or `setUser(id, email)` goes with every report. To let people
leave an address to be answered at, for example on pages where nobody is signed in, turn on
the reporter's **Contact email** field: `contactField: true`,
`CatchDev.isContactFieldEnabled = true` or `data-contact-field="on"`. It is off by default
and read each time the reporter opens. The field is marked optional and starts empty.

- An address typed there is the report's email, in place of the one you set.
- Left empty, the email you set is sent. With none set, the report has no email.
- What is typed is sent without a format check, with spaces around it removed.

The iOS and Android reporters' Contact email field works the same way.

## The reporter

It opens as a modal dialog above everything on the page, your own modal dialogs included.
Cancel and Escape close it. A click beside it closes it too, but only while nothing has
been written or drawn. Once a report has arrived it says **Report sent**, and closes two
seconds later (at once with **Done**).

Keys pressed in the reporter stay in it: the page's own keyboard shortcuts (a video
player's space bar, Escape on the page's own dialog) do not hear them.

The launcher and the reporter are added at the end of `<body>`, which React hydrating the
whole document leaves alone. A script tag that runs while the page is still being parsed
(in `<head>`, at the start of `<body>`, `async`) adds the launcher once the page has been
parsed. Both are put back if the page replaces or empties its body (Turbo, pjax), or
renders a whole new `<html>`. Where the browser has popovers the launcher's button is in
the top layer, so a transform on the body does not move it out of the window; that
popover is inside the widget's shadow root, where the page's own CSS (rules for every
`[popover]` or `::backdrop`) does not reach it.

## Sending

A report goes to the endpoint over https, with your access key in a header, and without
the page's cookies or its address (no `Referer`). A redirect is treated as a failure, not
followed, and so is an answer that is not the API's (a proxy's page, an empty answer): a
report is only called sent once the server has said it stored it. An attempt is given
up on, and tried once more, when it takes longer than a minute plus the time a slow
connection needs to upload the screenshot. The user can close the reporter at any point
(Cancel or Escape), which stops the send; leaving or closing the page while a report is
on its way asks first. Sending again from the same reporter does not create a second
report. `onFeedbackSent` is called with the outcome of every send, except one the user
cancelled.

When the server asks for a pause (`429`), the user is told to try again in a moment, and
Send waits until the time the server gave (`retry-after`, at most an hour) has passed, in
any reporter opened meanwhile too. Nothing is sent again by itself.

### What `onFeedbackSent` is told

`{ ok: true, id }` once the server has stored the report, or `{ ok: false, error }`:

| `error.kind` | meaning |
| --- | --- |
| `Server` | the server answered `status`: `401`/`403` for a key it does not take, `429` when it asks for a pause, `5xx`. A `2xx` here is an answer that was not the API's (a proxy's page, an empty answer) |
| `RateLimited` | nothing was sent: the pause the server asked for (an earlier `429`) is not over. `retryAfterMs` is what is left of it |
| `Transport` | no answer, after one more try |
| `NotStarted` | `start()` was not called |

### What a report carries

The note, the screenshot, the user, the contact address and your metadata, and with them
the page's path, the page's trace (see [Traces](#traces)), the browser and its major
version, the screen size, the language, and the operating system.

The system's version is sent only where it is known. Chrome and Edge give it when asked,
on https pages. A user agent string often does not: on every Mac it says 10.15, Windows
11 says it is Windows 10, and Chrome on Android says Android 10; from such a string only
the system's name is sent. One version is inferred rather than given: Safari 26 and later
on an iPhone or iPad says iOS 18.6 whatever the system, so the version sent there is
Safari's own, which on iOS is the system's. Where even the system cannot be told (an iPad,
or an iPhone asking for the desktop site, both send a Mac's user agent), none is sent. An
app's web view on Android is named Android WebView, not Chrome.

The widget works on pages with a strict Content-Security-Policy, including one that
requires Trusted Types. Allow the endpoint in `connect-src`.

## Traces

A report names the [W3C Trace Context](https://www.w3.org/TR/trace-context/) trace the
page was in when the reporter opened. Send that trace with the page's requests to your own
servers, and an error they report while answering one names it too:

```ts
import { traceparent } from '@catch.dev/feedback';

await fetch('/api/orders', { headers: { traceparent: traceparent() } });
```

`CatchDev.traceparent()` is the same function, for a page with the script tag. The tag may
not have run (a blocker, a network error or a Content-Security-Policy can stop it), so add
the header only when it did, and the request goes out either way:

```js
const traced = window.CatchDev ? { traceparent: window.CatchDev.traceparent() } : {};
await fetch('/api/orders', { headers: traced });
```

Each call puts the page's trace in a header with a new span id. Each time the widget (or Catch's error
tracker) needs the trace, it compares the page's path with the one found the time before:
the same path keeps the trace, and a different one starts a new trace. Nothing watches the
page in between, so a page that leaves a path and comes back, with nothing asking for the
trace on the way, keeps the first trace.

A router that loads the next page's data before it changes the address, such as React
Router's data routers, Remix, SvelteKit's `load` and TanStack Router, sends those requests
with the trace of the page before. An error your server reports while answering one is
linked to the page the user came from, not to the page that shows the error.

Catch's error tracker uses the same trace on the same page when the copy of it that started
first there is `@catch.dev/core` 1.1.0 or later, or the script tag
(`@catch.dev/browser-script`) 1.1.0 or later. An older one reports the page's errors
without a trace.

A page left open on one path keeps adding to that one trace, and some tracing backends cap
the size of a trace. Only a span id goes in the header: Catch records no span for the page,
so in your tracing tools the server's span names a parent that never arrives.

`traceparent({ sampled: false })` sets the header's sampled flag to `00` instead of the
default, `01`. Catch reads the trace either way; the flag tells your tracing tools whether
to record it. `01` says the request is sampled, so a server whose sampler follows its
caller, as OpenTelemetry's default (`ParentBased`) does, records every request that
carries the header, even if it keeps only a share of the traces it starts itself. With
`00` it records none of them.

A request to another origin with this header needs the server to answer the browser's
check first (a preflight), with `traceparent` among the headers it allows: see
[Traces](https://www.npmjs.com/package/@catch.dev/core#traces) in `@catch.dev/core`.
