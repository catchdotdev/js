# @catch.dev/next

[catch.dev](https://catch.dev) error tracking for Next.js, in the browser and on the
server.

```bash
npm install @catch.dev/next
```

## In the browser

```tsx
'use client';

import Catch from '@catch.dev/next';

Catch.init('YOUR_ACCESS_KEY', '1.4.2', 'production');

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <Catch.ErrorBoundary fallback={<p>Something went wrong.</p>}>
      {children}
    </Catch.ErrorBoundary>
  );
}
```

`Catch.init` reports uncaught errors and unhandled promise rejections in the page. The
boundary reports errors thrown while rendering. A client component is also rendered on
the server first; `init` does nothing there.

## On the server

Put the settings in the environment, all three. A route handler has a copy of the SDK of its
own, which doesn't see what another file gave `init`:

```bash
CATCH_API_KEY=YOUR_ACCESS_KEY
CATCH_VERSION=1.4.2
CATCH_ENVIRONMENT=production
```

Next.js deals with the errors your server code throws, so report them from its own hook, in
`instrumentation.ts` beside the `app` folder (Next.js 15 or later):

```ts
import type { Instrumentation } from 'next';
import Catch from '@catch.dev/next/node';

export function register() {
  Catch.init(
    process.env.CATCH_API_KEY,
    process.env.CATCH_VERSION,
    process.env.CATCH_ENVIRONMENT,
  );
}

export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  const caught = error instanceof Error ? error : new Error(String(error));
  Catch.log(caught.message, context.routePath, undefined, undefined, caught, {
    method: request.method,
    route: context.routePath,
    traceparent: request.headers.traceparent,
  });
};
```

That covers server components, route handlers and server actions. An error your code catches
itself is yours to report:

```ts
import Catch from '@catch.dev/next/node';

export async function GET(request: Request) {
  try {
    return Response.json(await loadOrders());
  } catch (error) {
    const caught = error instanceof Error ? error : new Error(String(error));
    Catch.log(caught.message, 'orders', undefined, undefined, caught, {
      traceparent: request.headers.get('traceparent'),
    });
    return Response.json({ error: 'Could not load orders' }, { status: 500 });
  }
}
```

`traceparent` puts the error in the trace of the request it happened in, when the request
has a W3C `traceparent` header. In the browser, `Catch.traceparent()` gives the page's
requests to your API that header, so the errors on both sides name one trace. See
[Traces](https://www.npmjs.com/package/@catch.dev/core#traces) in `@catch.dev/core`.

On a host that freezes your server between requests, as Vercel and AWS Lambda do, a report
can wait until the next request, and is lost if the host stops the server first.

`init`, `log`, `identify`, `traceparent` and (for the browser) `ErrorBoundary` are also
named exports. `init` sets the tracker up in the browser, so it belongs in a client
component (a file that starts with `'use client'`), as above. The boundary can also be
rendered straight from a server component, imported by name:
`import { ErrorBoundary } from '@catch.dev/next'`.

In the app router, server code that imports `@catch.dev/next` gets the same functions
as from `@catch.dev/next/node`, so `log` can be called from a route handler either
way. Elsewhere on a server (the pages router's API routes, `instrumentation.ts`), import
`@catch.dev/next/node`.

Tested with Next.js 14, 15 and 16, with React 18 and 19. `react` and `next` are your
app's own copies: this package bundles neither. What is
collected and stored is described in
[`@catch.dev/core`](https://www.npmjs.com/package/@catch.dev/core).

## License

Apache-2.0
