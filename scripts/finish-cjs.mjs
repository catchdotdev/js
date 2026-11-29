// Finishes a package's CommonJS build. Run from the package's directory, after
// its compilers have written dist/.
//
//   node ../../scripts/finish-cjs.mjs [--copy-types browser,node] [--wrap node]
//
// (`--copy-types .` is for a package whose declarations sit at the top of dist.)
//
// Every package here is an ES module ("type": "module") that also ships a
// CommonJS build under dist/cjs, for projects that load packages with
// require(): a default NestJS or Express app, and Jest in its default mode.
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const args = process.argv.slice(2);
const listAfter = (flag) => {
  const at = args.indexOf(flag);
  return at < 0 ? [] : args[at + 1].split(',');
};

const dist = path.resolve('dist');
const cjs = path.join(dist, 'cjs');

// 1. Everything under dist/cjs is CommonJS, whatever the package's own "type"
//    says. Node and TypeScript both go by the nearest package.json.
mkdirSync(cjs, { recursive: true });
writeFileSync(path.join(cjs, 'package.json'), '{\n  "type": "commonjs"\n}\n');

// 2. --copy-types: the declarations once more, beside the CommonJS files.
//    TypeScript decides whether a .d.ts describes an ES module or a CommonJS
//    one from that same package.json, so each build needs its own copy.
function copyDeclarations(from, to) {
  for (const name of readdirSync(from)) {
    const source = path.join(from, name);
    if (source === cjs) continue; // not into itself
    if (statSync(source).isDirectory()) {
      copyDeclarations(source, path.join(to, name));
    } else if (name.endsWith('.d.ts')) {
      mkdirSync(to, { recursive: true });
      copyFileSync(source, path.join(to, name));
    }
  }
}
for (const build of listAfter('--copy-types')) {
  copyDeclarations(path.join(dist, build), path.join(cjs, build));
}

// 3. --wrap: an ES module entry that hands out the CommonJS build's exports
//    instead of being a second copy of the code. For a build that keeps state
//    (the access key, the retry queue), two copies in one process would each
//    have their own: an app that set the key through one and reported through
//    the other would send nothing.
const require = createRequire(import.meta.url);
for (const build of listAfter('--wrap')) {
  const names = Object.keys(require(path.join(cjs, build, 'index.js')))
    .filter((name) => name !== '__esModule' && name !== 'default')
    .sort();
  if (names.length === 0) throw new Error(`dist/cjs/${build} exports nothing`);
  mkdirSync(path.join(dist, build), { recursive: true });
  writeFileSync(
    path.join(dist, build, 'index.js'),
    [
      `// Written by scripts/finish-cjs.mjs. This build is one CommonJS module,`,
      `// ../cjs/${build}/index.js, so that code loaded with import and code loaded`,
      `// with require() share one copy of it.`,
      `import implementation from '../cjs/${build}/index.js';`,
      ``,
      `export const { ${names.join(', ')} } = implementation;`,
      ``,
    ].join('\n'),
  );
}
