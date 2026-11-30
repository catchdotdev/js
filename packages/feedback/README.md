# @catch.dev/feedback

In-app bug reporting for the web. Drops a floating button into the bottom-right of your
app; when a user clicks it they can capture a screenshot of the current tab, draw on it to
highlight the problem, type a note, and send it straight to your catch.dev dashboard
(**App → Feedback**).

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

The script auto-starts from `data-key` and exposes `window.CatchDev`. It also reads
`data-url` (endpoint), `data-environment`, `data-screenshot="off"` and
`data-contact-field="on"`. Loaded as a module (`type="module"`) it does not auto-start;
call `CatchDev.start()` yourself.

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
| `endpoint` | `https://api.catch.dev` | override for self-hosted / local: a full `https://` address, or a path on your own site that starts with `/` (`/feedback-proxy`), which is sent to as your site's own address whatever a `<base>` element says. Plain `http` is accepted for `localhost` only |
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
It requires a secure context (HTTPS or `localhost`), a user gesture, and a one-time
"share this tab" permission prompt. Where capture is unavailable (denied, insecure context,
or mobile browsers), the reporter still sends a text-only report.

The user sees the picture before anything is sent and can remove it with **Remove
screenshot**. If your app shows data that must not leave it in a picture, turn capture off
for everyone with `screenshot: false`.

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

## Sending

A report goes to the endpoint over https, with your access key in a header and without
the page's cookies. A redirect is treated as a failure, not followed. An attempt is given
up on, and tried once more, when it takes longer than a minute plus the time a slow
connection needs to upload the screenshot. The user can close the reporter at any point
(Cancel or Escape), which stops the send. Sending again from the same reporter does not
create a second report. `onFeedbackSent` is called with the outcome of every send,
except one the user cancelled.

The widget works on pages with a strict Content-Security-Policy, including one that
requires Trusted Types. Allow the endpoint in `connect-src`.
