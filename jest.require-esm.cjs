// A Jest resolver that lets a CommonJS file require() an ES module.
//
// Node can do that (since 22.12); Jest's own module system cannot, and fails
// with "Must use import to load ES Module". That matters here because the
// Fastify adapter of NestJS 11 and 12 loads @fastify/middie, a CommonJS
// package, which require()s path-to-regexp 9, an ES module. Without this the
// tests of that adapter cannot start under Jest.
//
// When a require() resolves to an ES module, this hands Jest a CommonJS
// conversion of the same file instead (made by esbuild, kept in
// node_modules/.cache). Imports are left alone.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const cache = path.join(__dirname, 'node_modules', '.cache', 'jest-require-esm');

function isEsModule(file) {
  if (file.endsWith('.mjs')) return true;
  if (!file.endsWith('.js')) return false;
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest)) {
      return JSON.parse(fs.readFileSync(manifest, 'utf8')).type === 'module';
    }
  }
  return false;
}

function asCommonJs(file) {
  const stamp = createHash('sha1')
    .update(file)
    .update(String(fs.statSync(file).mtimeMs))
    .digest('hex')
    .slice(0, 16);
  const converted = path.join(cache, `${path.basename(file, path.extname(file))}-${stamp}.cjs`);
  if (!fs.existsSync(converted)) {
    // The file and whatever it imports, as one CommonJS file: a converted file
    // sits in the cache folder, from where its own imports would not be found.
    require('esbuild').buildSync({
      entryPoints: [file],
      outfile: converted,
      bundle: true,
      format: 'cjs',
      platform: 'node',
      logLevel: 'silent',
    });
  }
  return converted;
}

module.exports = (request, options) => {
  const resolved = options.defaultResolver(request, options);
  const required = Array.isArray(options.conditions) && options.conditions.includes('require');
  // Only what is installed: the packages of this repository are loaded as
  // they were built.
  if (required && resolved.includes(`${path.sep}node_modules${path.sep}`) && isEsModule(resolved)) {
    return asCommonJs(resolved);
  }
  return resolved;
};
