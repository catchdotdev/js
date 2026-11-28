import React from 'react';
import { ErrorBoundary } from '@catch.dev/next';
import { Fragile } from './fragile';

// A server component: this file has no 'use client' line. It can import the
// boundary, a class component, because the package says 'use client' for
// itself. Before it did, a page like this one failed to build.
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
