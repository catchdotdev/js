import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from '@jest/globals';

// What is inside the package as it would be published.
describe('@catch.dev/next, as built', () => {
  const built = (file: string) =>
    readFileSync(path.resolve(process.cwd(), '../next/dist', file), 'utf8');

  it("leaves React to the app: none of it is inside the browser build", () => {
    const code = built('browser/index.js');
    // The build used to carry its own copy of React (37 kB), so the
    // ErrorBoundary was a component of that copy and not of the app's.
    expect(code).not.toMatch(/react\.element|__SECRET_INTERNALS|react-dom/);
    expect(code).toMatch(/from\s*["']@catch\.dev\/react["']/);
    expect(code.length).toBeLessThan(2000);
  });

  it('leaves the tracker itself to the core package, in both builds', () => {
    expect(built('node/index.js')).toMatch(/from\s*["']@catch\.dev\/core["']/);
    expect(built('node/index.js').length).toBeLessThan(2000);
    expect(built('cjs/node/index.js')).toMatch(/require\(["']@catch\.dev\/core["']\)/);
    expect(built('cjs/browser/index.js')).toMatch(/require\(["']@catch\.dev\/react["']\)/);
  });

  it("marks the browser entry as a client component, and only that one", () => {
    // The error boundary is a class component. In the Next.js app router a file
    // must say 'use client' before anything else for a server component to be
    // able to import one from it. Bundlers and minifiers both drop the line.
    expect(built('browser/index.js')).toMatch(/^'use client';/);
    expect(built('cjs/browser/index.js')).toMatch(/^'use client';/);
    expect(built('node/index.js')).not.toContain('use client');
    expect(built('cjs/node/index.js')).not.toContain('use client');
  });
});
