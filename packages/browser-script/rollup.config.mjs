import replace from '@rollup/plugin-replace';
import dts from 'rollup-plugin-dts';
import esbuild from 'rollup-plugin-esbuild';
import terser from '@rollup/plugin-terser';

const isProduction = process.env.NODE_ENV === 'production';
const apiUrl = isProduction ? 'https://tinycatch.com' : 'http://localhost:4000';

/**
 * @param {import('rollup').RollupOptions} config
 * @returns {import('rollup').RollupOptions}
 */
const bundle = (config) => ({
  ...config,
  input: 'lib/browser-script.ts',
  external: (id) => !/^[./]/.test(id),
});

const plugins = [
  replace({
    preventAssignment: true,
    'process.env.API_URL': JSON.stringify(apiUrl),
  }),
  esbuild(),
  terser(),
];
const config = [
  bundle({
    output: [
      {
        dir: 'dist/browser',
        format: 'iife',
        exports: 'named',
        preserveModules: true,
      },
    ],
    plugins,
  }),
  bundle({
    output: [
      {
        dir: 'dist/react',
        format: 'es',
        exports: 'named',
        preserveModules: true,
      },
    ],
    plugins,
  }),
  bundle({
    output: {
      dir: 'dist',
      format: 'es',
      exports: 'named',
      preserveModules: true,
    },
    plugins: [dts()],
  }),
];

export default config;
