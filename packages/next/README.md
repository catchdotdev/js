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

```ts
import Catch from '@catch.dev/next/node';

Catch.init(process.env.CATCH_API_KEY);

export async function GET() {
  try {
    return Response.json(await loadOrders());
  } catch (error) {
    const caught = error instanceof Error ? error : new Error(String(error));
    Catch.log(caught.message, 'orders', undefined, undefined, caught);
    return Response.json({ error: 'Could not load orders' }, { status: 500 });
  }
}
```

`init`, `log`, `identify` and (for the browser) `ErrorBoundary` are also named exports.
`init` sets the tracker up in the browser, so it belongs in a client component (a file
that starts with `'use client'`), as above. The boundary can also be rendered straight
from a server component, imported by name:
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
