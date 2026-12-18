# @catch.dev/react

[catch.dev](https://catch.dev) error tracking for React: the tracker itself, and an
error boundary that reports what fails while rendering.

```bash
npm install @catch.dev/react
```

```tsx
import { ErrorBoundary, init } from '@catch.dev/react';

init('YOUR_ACCESS_KEY', '1.4.2', 'production');

export function App() {
  return (
    <ErrorBoundary fallback={<p>Something went wrong.</p>}>
      <Routes />
    </ErrorBoundary>
  );
}
```

`init` reports uncaught errors and unhandled promise rejections. The boundary reports
errors thrown while rendering its children and shows `fallback` in their place.

| Prop | |
|---|---|
| `fallback` | what to show once a child has failed to render |
| `onError(error, info)` | called for each error the boundary catches |

`identify`, `log` and `traceparent` are exported too. `traceparent()` is a header for
the requests your app makes to its own servers, so that an error they report names the
page's trace (see [Traces](https://www.npmjs.com/package/@catch.dev/core#traces)). What is collected and stored, and how to turn
parts of it off, is described in
[`@catch.dev/core`](https://www.npmjs.com/package/@catch.dev/core).

It is safe to import where there is no page: when a component is rendered on a server,
`init` does nothing there. The package is marked `'use client'`, so with React Server
Components (the Next.js app router) a server component can import and render
`ErrorBoundary`; call `init` from a client component. It loads with `import` and with
`require()`, and is tested with React 18 and 19.

## License

Apache-2.0
