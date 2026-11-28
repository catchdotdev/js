import { nodeResolve } from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import replace from '@rollup/plugin-replace';
import terser from '@rollup/plugin-terser';
import json from '@rollup/plugin-json';

const env = process.env.BUILD_ENV;
const environments = ['browser', 'node'].filter((e) =>
  env ? e === env : true,
);

export default environments.map((env) => ({
  input: `./lib/${env}/index.ts`,
  output: {
    file: `dist/${env}/index.js`,
    format: 'esm', // ESM output for all environments
    sourcemap: true,
  },
  plugins: [
    replace({
      'process.env.BUILD_ENV': JSON.stringify(env),
      preventAssignment: true,
    }),
    typescript({
      tsconfig: `./tsconfig.${env}.json`,
    }),
    nodeResolve({
      preferBuiltins: true,
    }),
    json(),
    commonjs(),
    terser(),
  ],
  // The app's own copies are used. Bundling them put a second copy of React
  // inside the SDK (the browser build was 37 kB), with the ErrorBoundary built
  // on that copy and not on the app's.
  external: [/^react($|\/)/, /^react-dom($|\/)/, /^next($|\/)/, /^@catch\.dev\//],
}));
