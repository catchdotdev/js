import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import esbuild from 'rollup-plugin-esbuild';
import terser from '@rollup/plugin-terser';

const config = [
  {
    input: 'lib/browser-script.ts',
    output: [
      {
        dir: 'dist',
        format: 'iife',
      },
    ],
    external: [],
    plugins: [resolve(), commonjs(), esbuild(), terser()],
  },
];

export default config;
