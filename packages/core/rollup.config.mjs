import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import typescript from "@rollup/plugin-typescript";
import replace from "@rollup/plugin-replace";
import alias from "@rollup/plugin-alias";
import terser from "@rollup/plugin-terser";
import json from "@rollup/plugin-json";

import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const env = process.env.BUILD_ENV;
const environments = ["browser", "node"].filter((e) =>
  env ? e === env : true
);

export default environments.map((env) => ({
  input: "./lib/index.ts",
  // Each build as CommonJS, under dist/cjs, and the browser build as an ES
  // module too. The Node build is not built twice: its ES module entry is a
  // wrapper around the CommonJS one (scripts/finish-cjs.mjs writes it), so a
  // process that loads the package both ways still has one copy of its state.
  output: [
    ...(env === "browser"
      ? [{ file: "dist/browser/index.js", format: "esm", sourcemap: true }]
      : []),
    { file: `dist/cjs/${env}/index.js`, format: "cjs", sourcemap: true },
  ],
  plugins: [
    // Dynamically resolve files based on the build environment
    alias({
      entries: ["init", "fetch", "globals", "user"].map((name) => ({
        find: `@catch.dev/${name}`,
        replacement: path.resolve(__dirname, `./lib/${env}/${name}.ts`),
      })),
    }),
    replace({
      "process.env.BUILD_ENV": JSON.stringify(env),
      preventAssignment: true,
    }),
    typescript({
      tsconfig: `./tsconfig.${env}.json`,
      // The declarations are written by tsc (see "build" in package.json):
      // this plugin wants them inside the output's own folder, and there is
      // more than one output.
      declaration: false,
      emitDeclarationOnly: false,
      outDir: undefined,
    }),
    nodeResolve({
      preferBuiltins: true,
    }),
    json(),
    commonjs(),
    // Only the browser build is minified. Size does not matter on a server,
    // and when the Node build hands a crash back to Node (see lib/node/init.ts)
    // Node prints the line it was thrown from: that should be one short line,
    // not the whole file.
    ...(env === "browser" ? [terser()] : []),
  ],
  external: ["fs", "path"], // Exclude Node.js built-ins
}));
