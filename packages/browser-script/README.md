# @catch.dev/browser-script

The [catch.dev](https://catch.dev) error tracker as one script tag, for pages without a
build step.

```html
<script
  src="https://unpkg.com/@catch.dev/browser-script@VERSION/dist/browser-script.js"
  data-key="YOUR_ACCESS_KEY"
  data-version="1.4.2"
  data-environment="production"
></script>
```

Put a real version in place of `VERSION`. A tag without one runs whatever is published
next. For the same reason, add an
[`integrity`](https://developer.mozilla.org/docs/Web/Security/Subresource_Integrity)
attribute together with `crossorigin="anonymous"` (without it the browser refuses a
script checked this way), or copy the file and serve it from your own site.

It starts on its own and reports uncaught errors and unhandled promise rejections.

| Attribute | |
|---|---|
| `data-key` | your access key (required) |
| `data-version` | your release: the source maps you upload for it are the ones its stack traces are read with |
| `data-environment` | for example `production`, shown with each issue |
| `data-url` | another ingest address, for a self-hosted backend |
| `data-activity="off"` | do not send activity pings |
| `data-remember-visitor="off"` | store nothing in the browser |

## From your own code

```js
if (window.CatchDevErrors) window.CatchDevErrors.identify(user.id); // after sign-in; '' after sign-out
if (window.CatchDevErrors) window.CatchDevErrors.log('Could not load the cart');

const traced = window.CatchDevErrors ? { traceparent: window.CatchDevErrors.traceparent() } : {};
fetch('/api/cart', { headers: traced });
```

The tag may not have run: a blocker, a network error or a Content-Security-Policy can stop
it, and a browser too old for it skips it. Check for it with `if`, as above, so that your own
code and requests go on without it. Not with `?.`: a browser that predates `?.` refuses the
whole script it is in, your request with it. Leave the header out rather than send it empty:
`traceparent: undefined` sends the word `undefined`.

`traceparent()` is a W3C Trace Context header for the requests the page makes to your own
servers: an error they report while answering one then names the page's trace. See
[Traces](https://www.npmjs.com/package/@catch.dev/core#traces) in `@catch.dev/core`, which also says what a request to another origin
needs.

`window.identify` is also set, for pages written against earlier versions, unless the
page's own code has already defined one.

What is collected and stored, and how sending works, is described in
[`@catch.dev/core`](https://www.npmjs.com/package/@catch.dev/core).

## License

Apache-2.0
