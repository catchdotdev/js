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
  src="https://unpkg.com/@catch.dev/feedback/dist/feedback.iife.js"
  data-key="ck_your_access_key"
></script>
```

The script auto-starts from `data-key` and exposes `window.CatchDev`.

## API

```ts
CatchDev.start(apiKey, options?);     // or CatchDev.start({ apiKey, ...options })
CatchDev.setUser(id, email);          // attach an end-user identity
CatchDev.setMetadata({ plan: 'pro' });// custom key/values (sent as JSON `meta`)
CatchDev.putMetadata('cartId', '42'); // merge a single key
CatchDev.setEnvironment('production');
CatchDev.presentReporter();           // open the reporter manually (call from a click)
CatchDev.isLauncherEnabled = false;   // hide the floating button
CatchDev.isDebugLoggingEnabled = true;
CatchDev.onFeedbackSent = (r) => console.log(r);
```

### `start` options

| option | default | notes |
| --- | --- | --- |
| `endpoint` | `https://api.catch.dev` | override for self-hosted / local |
| `environment` | — | tag reports with an environment name |
| `appVersion` / `appBuild` | — | your release version (no reliable web source) |
| `user` | — | `{ id?, email? }` |
| `launcher` | `true` | show the floating button |
| `shortcut` | `false` | e.g. `'ctrl+shift+f'` to open the reporter |
| `debug` | `false` | console diagnostics, prefixed `[CatchDev]` |
| `onFeedbackSent` | — | `(result) => void` delivery callback |

## Screenshots

Capture uses the browser-native `navigator.mediaDevices.getDisplayMedia()` — no
dependencies, and the captured canvas is not tainted, so cross-origin content is included.
It requires a secure context (HTTPS or `localhost`), a user gesture, and a one-time
"share this tab" permission prompt. Where capture is unavailable (denied, insecure context,
or mobile browsers), the reporter still sends a text-only report.
