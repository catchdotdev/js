import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { here, node, startSink, withoutRequireOfEsModules } from './helpers.mjs';

const tsc = path.resolve(here, '../../node_modules/typescript/bin/tsc');

test('a NestJS app compiled to CommonJS runs with the filter', async () => {
  const compiled = await node([tsc, '-p', 'fixtures/nest-app']);
  assert.equal(compiled.code, 0, compiled.stdout + compiled.stderr);

  const sink = await startSink();
  try {
    const result = await node(
      [...withoutRequireOfEsModules, 'dist/nest-app/main.js'],
      { env: { SINK: sink.url } },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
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
