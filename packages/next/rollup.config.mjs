import { nodeResolve } from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import replace from '@rollup/plugin-replace';
import json from '@rollup/plugin-json';

const env = process.env.BUILD_ENV;
const environments = ['browser', 'node'].filter((e) =>
  env ? e === env : true,
);

// The browser entry hands out the error boundary, a client component. Bundlers
// drop a 'use client' line that sits inside a module they bundle, so it is put
// back at the top of the built file.
const banner = (env) => (env === 'browser' ? "'use client';" : '');

export default environments.map((env) => ({
  input: `./lib/${env}/index.ts`,
  // Each entry as an ES module and, under dist/cjs, as CommonJS.
  output: [
    {
      file: `dist/${env}/index.js`,
      format: 'esm',
      sourcemap: true,
      banner: banner(env),
    },
    {
      file: `dist/cjs/${env}/index.js`,
      format: 'cjs',
      exports: 'named',
      sourcemap: true,
      banner: banner(env),
    },
  ],
  plugins: [
    replace({
      'process.env.BUILD_ENV': JSON.stringify(env),
      preventAssignment: true,
    }),
    typescript({
      tsconfig: `./tsconfig.${env}.json`,
      // The declarations are written by tsc (see "build" in package.json):
      // this plugin wants them inside the output's own folder, and there are
      // two outputs.
      declaration: false,
      emitDeclarationOnly: false,
      outDir: undefined,
    }),
    nodeResolve({
      preferBuiltins: true,
    }),
    json(),
    commonjs(),
    // Not minified: each entry is a few lines of re-exports, and a minifier
    // deletes the 'use client' line as a string that does nothing.
  ],
  // The app's own copies are used. Bundling them put a second copy of React
  // inside the SDK (the browser build was 37 kB), with the ErrorBoundary built
  // on that copy and not on the app's.
  external: [/^react($|\/)/, /^react-dom($|\/)/, /^next($|\/)/, /^@catch\.dev\//],
}));
