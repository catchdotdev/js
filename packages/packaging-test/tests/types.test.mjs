import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { here, node } from './helpers.mjs';

const tsc = path.resolve(here, '../../node_modules/typescript/bin/tsc');

// What an app writes against the packages. The first half must type-check. Each
// line of the second half must NOT: if TypeScript had not found a package's
// types, its imports would be `any`, nothing there would be an error, and the
// compiler would report the @ts-expect-error line above it as unused.
const app = `
import { identify, init, log, traceparent } from '@catch.dev/core';
import { init as initOnServer } from '@catch.dev/core/node';
import { init as initInBrowser } from '@catch.dev/core/browser';
import { Catch } from '@catch.dev/express';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';
import { ErrorBoundary } from '@catch.dev/react';
import CatchNext, { ErrorBoundary as BoundaryFromNext } from '@catch.dev/next';
import CatchNextServer from '@catch.dev/next/node';
import { CatchDev as FeedbackWidget, traceparent as widgetTraceparent } from '@catch.dev/feedback';
import { createElement } from 'react';

init('key', '1.0.0', 'production', undefined, { trackActivity: false });
initOnServer('key');
initInBrowser('key');
identify('user-1');
void log('message');
export const handler = Catch.errorHandler;
export const filter = new CatchGlobalExceptionFilter('key');
createElement(ErrorBoundary, { fallback: null, children: null });
createElement(BoundaryFromNext, { children: null });
CatchNext.init('key');
CatchNextServer.init('key');
FeedbackWidget.start('key', { endpoint: '/feedback-proxy' });
export const headers: string[] = [
  traceparent(),
  traceparent({ sampled: false }),
  CatchNext.traceparent(),
  CatchNextServer.traceparent(),
  widgetTraceparent(),
  FeedbackWidget.traceparent({ sampled: true }),
];
void log('message', '', undefined, undefined, undefined, { traceparent: headers[0] });

// @ts-expect-error the key is a string
init(42);
// @ts-expect-error
initOnServer(42);
// @ts-expect-error
initInBrowser(42);
// @ts-expect-error the first argument is the response
Catch.identify(42, 'user-1');
// @ts-expect-error
new CatchGlobalExceptionFilter(42);
// @ts-expect-error onError is a function
createElement(ErrorBoundary, { children: null, onError: 42 });
// @ts-expect-error
CatchNext.init(42);
// @ts-expect-error
CatchNextServer.init(42);
// @ts-expect-error the key is a string
FeedbackWidget.start(42);
// @ts-expect-error sampled is true or false
traceparent({ sampled: 'no' });
// @ts-expect-error
widgetTraceparent({ sampled: 'no' });
`;

// The ways a TypeScript project can be set up to find a package's types. The
// two "node16" ones read the "exports" of package.json and check that a
// CommonJS file gets CommonJS types and an ES module gets ES module types.
const projects = {
  'classic CommonJS (what `nest new` writes)': {
    compilerOptions: { module: 'commonjs', moduleResolution: 'node' },
    type: 'commonjs',
  },
  'node16, CommonJS project': {
    compilerOptions: { module: 'node16', moduleResolution: 'node16' },
    type: 'commonjs',
  },
  'nodenext, ES module project': {
    compilerOptions: { module: 'nodenext', moduleResolution: 'nodenext' },
    type: 'module',
  },
  'bundler (Next.js, Vite)': {
    compilerOptions: { module: 'esnext', moduleResolution: 'bundler' },
    type: 'module',
  },
};

for (const [name, project] of Object.entries(projects)) {
  test(`types are found: ${name}`, async () => {
    const dir = path.join(here, 'dist', 'types', name.replace(/[^a-z0-9]+/gi, '-'));
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: project.type }));
    writeFileSync(path.join(dir, 'app.ts'), app);
    writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          ...project.compilerOptions,
          target: 'es2020',
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        include: ['app.ts'],
      }),
    );

    const result = await node([tsc, '-p', dir]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
  });
}
