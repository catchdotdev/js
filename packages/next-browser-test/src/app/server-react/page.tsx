import React from 'react';
import { ErrorBoundary } from '@catch.dev/react';
import { Fragile } from '../server/fragile';

// The same as /server, with the boundary taken from @catch.dev/react itself
// (what an app that is not on @catch.dev/next imports). That package has its
// own 'use client' line, and this page is what shows it is there.
export default function ServerRenderedPage() {
  return (
    <main style={{ padding: '20px' }}>
      <h1>Rendered by a server component</h1>
      <ErrorBoundary fallback={<p>That part of the page failed.</p>}>
        <Fragile />
      </ErrorBoundary>
    </main>
  );
}
