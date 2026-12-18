import assert from 'node:assert/strict';
import { cpSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import {
  here,
  installAsPublished,
  node,
  startSink,
  withoutRequireOfEsModules,
} from './helpers.mjs';

const tsc = path.resolve(here, '../../node_modules/typescript/bin/tsc');
const app = path.join(here, 'dist', 'nest-app');

test('a NestJS app compiled to CommonJS runs with the filter as published', async () => {
  const compiled = await node([tsc, '-p', 'fixtures/nest-app']);
  assert.equal(compiled.code, 0, compiled.stdout + compiled.stderr);
  await installAsPublished('nest', app);
  await installAsPublished('core', app);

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
      missing: 404,
    });
    assert.deepEqual(
      sink.events.map((event) => event.message),
      ['thrown in a CommonJS Nest app'],
    );
  } finally {
    await sink.close();
  }
});

test('with a second copy of NestJS beside the filter, a 404 is still a 404', async () => {
  // What a linked package or a workspace that did not hoist ends up with. The
  // app's exceptions are then not instances of the classes the filter loaded,
  // and Nest's own filter, loaded from that second copy, answered every
  // HttpException with 500.
  const fromTheApp = createRequire(path.join(app, 'main.js'));
  const second = path.join(app, 'node_modules', '@catch.dev', 'nest', 'node_modules', '@nestjs');
  for (const name of ['common', 'core']) {
    cpSync(
      path.dirname(fromTheApp.resolve(`@nestjs/${name}/package.json`)),
      path.join(second, name),
      { recursive: true, dereference: true },
    );
  }

  const sink = await startSink();
  try {
    const result = await node(
      [...withoutRequireOfEsModules, path.join(app, 'main.js')],
      { env: { SINK: sink.url } },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      oneNest: false,
      status: 500,
      body: { statusCode: 500, message: 'Internal server error' },
      missing: 404,
    });
    assert.deepEqual(
      sink.events.map((event) => event.message),
      ['thrown in a CommonJS Nest app'],
    );
  } finally {
    await sink.close();
    rmSync(path.join(app, 'node_modules', '@catch.dev', 'nest', 'node_modules'), {
      recursive: true,
      force: true,
    });
  }
});
