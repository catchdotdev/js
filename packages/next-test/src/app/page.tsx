'use client';

import React, { useState } from 'react';
// import { TinyCatch } from '@tinycatch/next';

// Initialize TinyCatch
// TinyCatch.init('test-api-key');

export default function Home() {
  const [error, setError] = useState<string | null>(null);

  const triggerClientError = () => {
    try {
      // Intentionally cause an error
      throw new Error('Test client-side error');
    } catch (err) {
      if (err instanceof Error) {
        setError(err.message);
      }
    }
  };

  return (
    <div style={{ padding: '20px' }}>
      <h1>TinyCatch Next.js Test</h1>

      <div style={{ marginTop: '20px' }}>
        <button
          onClick={triggerClientError}
          style={{
            padding: '10px 15px',
            backgroundColor: '#f44336',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
          }}
        >
          Trigger Client Error
        </button>
      </div>

      {error && (
        <div
          style={{
            marginTop: '20px',
            padding: '15px',
            backgroundColor: '#ffebee',
            borderRadius: '4px',
          }}
        >
          <p>Error: {error}</p>
        </div>
      )}

      <div style={{ marginTop: '20px' }}>
        <a
          href="/api/error"
          style={{
            padding: '10px 15px',
            backgroundColor: '#2196f3',
            color: 'white',
            borderRadius: '4px',
            textDecoration: 'none',
            display: 'inline-block',
          }}
        >
          Trigger API Error
        </a>
      </div>
    </div>
  );
}
