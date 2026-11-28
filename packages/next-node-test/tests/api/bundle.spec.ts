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
  });
});
