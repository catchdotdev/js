'use client';

import React, { useState } from 'react';
import Catch from '@catch.dev/next';

// At the top of the module, as most apps write it. This file is also run on
// the server, to render the page's first HTML, where there is no window.
Catch.init('test-api-key');

function Broken(): React.ReactElement {
  throw new Error('Render failed');
}

export default function Home() {
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);

  const triggerClientError = () => {
    try {
      throw new Error('Test client-side error');
    } catch (err) {
      if (err instanceof Error) {
        setError(err.message);
      }
    }
  };

  const triggerUncaughtError = () => {
    throw new Error('Test uncaught error');
  };

  return (
    <div style={{ padding: '20px' }}>
      <h1>Catch Next.js Test</h1>
      <button onClick={triggerClientError}>Trigger Client Error</button>
      <button onClick={triggerUncaughtError}>Trigger Uncaught Error</button>
      <button onClick={() => setBroken(true)}>Trigger Render Error</button>
      {error && <p>Error: {error}</p>}
      <Catch.ErrorBoundary fallback={<p>That part of the page failed.</p>}>
        {broken ? <Broken /> : <p>All good.</p>}
      </Catch.ErrorBoundary>
      <a href="/api/error">Trigger API Error</a>
    </div>
  );
}
