import React from 'react';
import type { AppProps } from 'next/app';
import { ErrorBoundary } from '@tinycatch/next';

function MyApp({ Component, pageProps }: AppProps) {
  return (
    <ErrorBoundary>
      <Component {...pageProps} />
    </ErrorBoundary>
  );
}

export default MyApp;
