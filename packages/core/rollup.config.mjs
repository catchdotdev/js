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
  output: {
    file: `dist/${env}/index.js`,
    format: "esm", // ESM output for all environments
    sourcemap: true,
  },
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
