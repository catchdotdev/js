import React from 'react';
import nextPackage from 'next/package.json';

// Which Next.js and React this app was built with. The same app is built by
// next-browser-test-v15 and -v16 with theirs, and a test checks that each run
// got the version it names.
export async function GET() {
  return Response.json({ next: nextPackage.version, react: React.version });
}
