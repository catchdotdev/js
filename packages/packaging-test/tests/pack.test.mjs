import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { packages, run } from './helpers.mjs';

const published = [
  'core',
  'express',
  'nest',
  'react',
  'next',
  'browser-script',
  'feedback',
];

/** Every file a package.json points at, through any of its entry fields. */
function entryFiles(manifest) {
  const files = new Set();
  const collect = (value) => {
    if (typeof value === 'string') files.add(path.normalize(value));
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  for (const field of ['main', 'module', 'browser', 'types', 'unpkg', 'jsdelivr', 'exports']) {
    collect(manifest[field]);
  }
  return [...files];
}

test("the React packages say 'use client' before anything else, in both builds", () => {
  // The error boundary is a class component. In the Next.js app router a file
  // must open with that line for a server component to be able to import one
  // from it, and compilers, bundlers and minifiers each have a way of losing it.
  const opening = /^(?:\s*["']use strict["'];?\s*)?["']use client["'];?/;
  for (const file of [
    'react/dist/index.js',
    'react/dist/cjs/index.js',
    'next/dist/browser/index.js',
    'next/dist/cjs/browser/index.js',
  ]) {
    assert.match(readFileSync(path.join(packages, file), 'utf8'), opening, file);
  }
  // And not the server entry: it is for code that never runs in a browser.
  for (const file of ['next/dist/node/index.js', 'next/dist/cjs/node/index.js']) {
    assert.doesNotMatch(readFileSync(path.join(packages, file), 'utf8'), /use client/, file);
  }
});

for (const name of published) {
  test(`@catch.dev/${name}: what npm would publish has every file it promises`, async () => {
    const dir = path.join(packages, name);
    const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));

    // Lists the files without packing or publishing anything.
    const result = await run('npm', ['pack', '--dry-run', '--json'], { cwd: dir });
    assert.equal(result.code, 0, result.stderr);
    const packed = JSON.parse(result.stdout)[0].files.map((file) => path.normalize(file.path));

    // Three packages once published their sources and not their build, with
    // "main" pointing at a file that was not in the tarball.
    const promised = entryFiles(manifest);
    assert.ok(promised.length > 0, 'no entry points');
    for (const file of promised) {
      assert.ok(packed.includes(file), `${file} is named in package.json and not published`);
    }
    for (const file of ['LICENSE', 'README.md', 'package.json']) {
      assert.ok(packed.includes(file), `${file} is not published`);
    }
    // A CommonJS build is only CommonJS with the package.json that says so.
    if (packed.some((file) => file.startsWith(path.join('dist', 'cjs') + path.sep))) {
      assert.ok(packed.includes(path.join('dist', 'cjs', 'package.json')));
    }
    // Nothing but the build and its papers.
    const extra = packed.filter(
      (file) => !file.startsWith('dist' + path.sep) && !['LICENSE', 'README.md', 'package.json'].includes(file),
    );
    assert.deepEqual(extra, []);
  });
}
