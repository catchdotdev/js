# @tinycatch/next

TinyCatch integration for Next.js applications.

## Installation

```bash
npm install @tinycatch/next
# or
yarn add @tinycatch/next
```

## Usage

### API Routes Error Handling

```typescript
// pages/api/example.ts
import { NextApiRequest, NextApiResponse } from 'next';
import { TinyCatch } from '@tinycatch/next';

// Initialize TinyCatch with your API key
TinyCatch.init('your-api-key');

// Option 1: Use the withErrorHandler wrapper
export default TinyCatch.withErrorHandler(
  async (req: NextApiRequest, res: NextApiResponse) => {
    // Your API route logic here
    // Any uncaught errors will be automatically logged to TinyCatch

    // Example error
    if (req.query.error) {
      throw new Error('This is a test error');
    }

    res.status(200).json({ success: true });
  },
);

// Option 2: Use try/catch with the apiErrorHandler
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  try {
    // Your API route logic here

    // Example error
    if (req.query.error) {
      throw new Error('This is a test error');
    }

    res.status(200).json({ success: true });
  } catch (error) {
    TinyCatch.apiErrorHandler(error as Error, req, res);
  }
}
```

### Client-Side Error Handling

```tsx
// pages/_app.tsx
import { AppProps } from 'next/app';
import { ErrorBoundary, TinyCatch } from '@tinycatch/next';

// Initialize TinyCatch with your API key
TinyCatch.init('your-api-key');

function MyApp({ Component, pageProps }: AppProps) {
  return (
    <ErrorBoundary>
      <Component {...pageProps} />
    </ErrorBoundary>
  );
}

export default MyApp;
```

### Server-Side Error Handling

```tsx
// pages/example.tsx
import { GetServerSideProps } from 'next';
import { TinyCatch } from '@tinycatch/next';

export const getServerSideProps: GetServerSideProps = async (context) => {
  try {
    // Your server-side logic here

    // Example error
    if (context.query.error) {
      throw new Error('This is a test error');
    }

    return {
      props: {
        data: 'Your data',
      },
    };
  } catch (error) {
    // Log the error to TinyCatch
    TinyCatch.serverErrorHandler(error as Error, {
      path: context.resolvedUrl,
      params: context.params,
    });

    // Return fallback props
    return {
      props: {
        error: 'An error occurred',
      },
    };
  }
};

function ExamplePage({ data, error }) {
  if (error) {
    return <div>Error: {error}</div>;
  }

  return <div>Data: {data}</div>;
}

export default ExamplePage;
```

## Next.js App Router Support

TinyCatch now supports Next.js App Router with server components. Here's how to use it:

### Client Components

For client components, use the `ClientErrorBoundary` component:

```tsx
'use client';

import { ClientErrorBoundary } from '@tinycatch/next';

export default function MyClientComponent() {
  return (
    <ClientErrorBoundary fallback={<div>Something went wrong</div>}>
      {/* Your component content */}
    </ClientErrorBoundary>
  );
}
```

### Error Handling in App Router

For server components and App Router error handling, use the provided utilities:

1. In your `app/error.tsx` file:

```tsx
'use client';

import { handleAppRouterError } from '@tinycatch/next';
import { useEffect } from 'react';

export default function Error({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  useEffect(() => {
    // Report the error to TinyCatch
    handleAppRouterError(error);
  }, [error]);

  return (
    <div>
      <h2>Something went wrong!</h2>
      <button onClick={reset}>Try again</button>
    </div>
  );
}
```

2. In your `app/global-error.tsx` file:

```tsx
'use client';

import { createGlobalErrorHandler } from '@tinycatch/next';
import { useEffect } from 'react';

// Create a global error handler
const reportGlobalError = createGlobalErrorHandler();

export default function GlobalError({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  useEffect(() => {
    // Report the global error to TinyCatch
    reportGlobalError(error);
  }, [error]);

  return (
    <html>
      <body>
        <h2>Something went wrong!</h2>
        <button onClick={reset}>Try again</button>
      </body>
    </html>
  );
}
```

### API Routes in App Router

For API routes in the App Router, use try/catch with the error handler:

```ts
// app/api/example/route.ts
import { NextRequest } from 'next/server';
import { handleAppRouterError } from '@tinycatch/next';

export async function GET(request: NextRequest) {
  try {
    // Your API logic here
    throw new Error('Test error');
  } catch (error) {
    // Report the error to TinyCatch
    handleAppRouterError(error as Error, { path: '/api/example' });

    // Return an error response
    return new Response(JSON.stringify({ error: 'Something went wrong' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
```

## License

ISC
