// Writes dist/server: what server code gets from this package's main entry.
// Run from the package's directory, after the other builds.
//
// The main entry is the browser build, a client module ('use client'): it
// hands out the error boundary, which is a client component. Next.js lets
// server code render what a client module exports, but not call it, so a route
// handler that wrote `import { log } from '@catch.dev/next'` got a `log` that
// throws ("Attempted to call log() from the server"), from inside the very
// catch block it was reporting from.
//
// Next.js resolves packages for server components and route handlers with the
// "react-server" condition, which package.json points here. The functions are
// the server build's, and the boundary is still the client module's, so it
// stays a client component.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const names = ['ErrorBoundary', 'identify', 'init', 'log', 'traceparent'];
// Every name but the boundary comes from the server build.
const functions = names.filter((name) => name !== 'ErrorBoundary').join(', ');
const written = '// Written by server-entry.mjs: see there.';

const write = (file, lines) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.join('\n') + '\n');
};

write('dist/server/index.js', [
  written,
  `import { ErrorBoundary } from '../browser/index.js';`,
  `import { ${functions} } from '../node/index.js';`,
  ``,
  `export { ${names.join(', ')} };`,
  `export default { ${names.join(', ')} };`,
]);

write('dist/cjs/server/index.js', [
  `'use strict';`,
  written,
  `Object.defineProperty(exports, '__esModule', { value: true });`,
  `const { ErrorBoundary } = require('../browser/index.js');`,
  `const { ${functions} } = require('../node/index.js');`,
  ``,
  ...names.map((name) => `exports.${name} = ${name};`),
  `exports.default = { ${names.join(', ')} };`,
]);

// The same names and types as the browser entry: one set of declarations.
for (const folder of ['dist/server', 'dist/cjs/server']) {
  write(`${folder}/index.d.ts`, [
    written,
    `export { ${names.join(', ')}, default } from '../browser/index.js';`,
  ]);
}
