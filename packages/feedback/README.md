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

## API

```ts
CatchDev.start(apiKey, options?);     // or CatchDev.start({ apiKey, ...options })
CatchDev.setUser(id, email);          // attach an end-user identity
CatchDev.setMetadata({ plan: 'pro' });// custom key/values (sent as JSON `meta`)
CatchDev.putMetadata('cartId', '42'); // merge a single key
CatchDev.setEnvironment('production');
CatchDev.presentReporter();           // open the reporter manually (call from a click)
CatchDev.isLauncherEnabled = false;   // hide the floating button
CatchDev.isContactFieldEnabled = true; // show the Contact email field
CatchDev.isDebugLoggingEnabled = true;
CatchDev.onFeedbackSent = (r) => console.log(r);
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
Cancel and Escape close it (Escape goes to the reporter only, not to the page's own
handlers). A click beside it closes it too, but only while nothing has been written or
drawn. Once a report has arrived it says **Report sent**, and closes two seconds later
(at once with **Done**).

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

Each report also carries the page's path, the browser and its major version, the screen
size, the language, and the operating system. The system's version is sent only where it
is known to be right. Chrome and Edge give it when asked, on https pages. A user agent
string often does not: on every Mac it says 10.15, Windows 11 says it is Windows 10, and
Chrome on Android says Android 10. From such a string only the system's name is sent.

The widget works on pages with a strict Content-Security-Policy, including one that
requires Trusted Types. Allow the endpoint in `connect-src`.
