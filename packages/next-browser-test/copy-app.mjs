// Copies this package's app into the package this script is run from, so that
// the same pages and the same tests run against another Next.js and React:
// next-browser-test-v15 and next-browser-test-v16 each run it before they
// build. The copy lands in ./src of that package, which is not committed.
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const original = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src');
const app = path.resolve('src');
if (app === original) throw new Error('run this from another package');

rmSync(app, { recursive: true, force: true });
cpSync(path.join(original, 'app'), path.join(app, 'app'), { recursive: true });
cpSync(path.join(original, 'tsconfig.json'), path.join(app, 'tsconfig.json'));
cpSync(path.join(original, '../instrumentation.next15.ts'), path.join(app, 'instrumentation.ts'));

// Settings of its own: the original's are for Next.js 14.
writeFileSync(
  path.join(app, 'next.config.mjs'),
  `import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The SDK packages are linked from elsewhere in this repository instead of
// being copied into node_modules, so the bundler is told it may read from the
// repository's root. An app that installed them from npm needs none of this.
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  turbopack: { root: repository },
  outputFileTracingRoot: repository,
};
`,
);
