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

## License

ISC
