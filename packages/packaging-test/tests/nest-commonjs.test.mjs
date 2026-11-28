import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  here,
  node,
  packages,
  run,
  startSink,
  withoutRequireOfEsModules,
} from './helpers.mjs';

const tsc = path.resolve(here, '../../node_modules/typescript/bin/tsc');
const app = path.join(here, 'dist', 'nest-app');

/**
 * Put a package into the app's node_modules as npm would: the files it would
 * publish, and nothing else. (Linked from its folder in this repository, the
 * package would bring that folder's own development copy of NestJS with it,
 * and the app would run with two.)
 */
async function installAsPublished(name) {
  const from = path.join(packages, name);
  const listed = await run('npm', ['pack', '--dry-run', '--json'], { cwd: from });
  assert.equal(listed.code, 0, listed.stderr);
  const to = path.join(app, 'node_modules', '@catch.dev', name);
  rmSync(to, { recursive: true, force: true });
  for (const { path: file } of JSON.parse(listed.stdout)[0].files) {
    mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    copyFileSync(path.join(from, file), path.join(to, file));
  }
}

test('a NestJS app compiled to CommonJS runs with the filter as published', async () => {
  const compiled = await node([tsc, '-p', 'fixtures/nest-app']);
  assert.equal(compiled.code, 0, compiled.stdout + compiled.stderr);
  await installAsPublished('nest');
  await installAsPublished('core');

  const sink = await startSink();
  try {
    const result = await node(
      [...withoutRequireOfEsModules, path.join(app, 'main.js')],
      { env: { SINK: sink.url } },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      // The filter loaded the app's NestJS, not one of its own.
      oneNest: true,
      status: 500,
      body: { statusCode: 500, message: 'Internal server error' },
    });
    assert.deepEqual(
      sink.events.map((event) => event.message),
      ['thrown in a CommonJS Nest app'],
    );
  } finally {
    await sink.close();
  }
});
