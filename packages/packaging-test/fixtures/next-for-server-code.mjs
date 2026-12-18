// Where the main entry of @catch.dev/next leads for server code, resolved the
// way Next.js resolves packages for server components and route handlers (run
// with --conditions=react-server).
//
// Only where it leads, and what that file takes from where: the entry cannot
// be loaded here. It imports the client module, which Next.js never runs on
// this side (it stands a reference in for it), and which needs the parts of
// React that React leaves out under this condition. That it works is tested in
// a real Next.js app (next-browser-test).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const inPackage = (file) => file.replace(/^.*\/next\/dist\//, 'dist/');
const asModule = fileURLToPath(import.meta.resolve('@catch.dev/next'));
const asCommonJs = createRequire(import.meta.url).resolve('@catch.dev/next');
const source = readFileSync(asModule, 'utf8');
const commonJsSource = readFileSync(asCommonJs, 'utf8');

console.log(
  JSON.stringify({
    module: inPackage(asModule),
    commonJs: inPackage(asCommonJs),
    // The tracker's server build, and the boundary from the client module.
    functions: /import \{ identify, init, log, traceparent \} from '\.\.\/node\/index\.js'/.test(source),
    boundary: /import \{ ErrorBoundary \} from '\.\.\/browser\/index\.js'/.test(source),
    commonJsFunctions: /\{ identify, init, log, traceparent \} = require\('\.\.\/node\/index\.js'\)/.test(commonJsSource),
    commonJsBoundary: /\{ ErrorBoundary \} = require\('\.\.\/browser\/index\.js'\)/.test(commonJsSource),
  }),
);
