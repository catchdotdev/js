import { nodeResolve } from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import esbuild from 'rollup-plugin-esbuild';
import terser from '@rollup/plugin-terser';
import dts from 'rollup-plugin-dts';

const target = 'es2018';

export default [
  // ESM bundle for npm / bundler consumers: `import { CatchDev } from '@catch.dev/feedback'`
  {
    input: 'lib/index.ts',
    output: [
      { file: 'dist/index.js', format: 'es', sourcemap: true },
      // For projects that load packages with require() (see scripts/finish-cjs.mjs).
      { file: 'dist/cjs/index.js', format: 'cjs', exports: 'named', sourcemap: true },
    ],
    plugins: [nodeResolve(), commonjs(), esbuild({ target })],
  },
  // Single minified IIFE for a CDN <script>. `lib/iife.ts` assigns window.CatchDev
  // and auto-starts from <script data-key>, so no output.name is needed.
  {
    input: 'lib/iife.ts',
    output: { file: 'dist/feedback.iife.js', format: 'iife', sourcemap: false },
    plugins: [nodeResolve(), commonjs(), esbuild({ target, minify: true }), terser()],
  },
  // Bundled type declarations.
  {
    input: 'lib/index.ts',
    output: { file: 'dist/index.d.ts', format: 'es' },
    plugins: [dts()],
  },
];
