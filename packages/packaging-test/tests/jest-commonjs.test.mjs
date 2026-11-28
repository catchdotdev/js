import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { here, node } from './helpers.mjs';

const jest = path.resolve(here, '../../node_modules/jest/bin/jest.js');

test('Jest in its default (CommonJS) mode can load the packages', async () => {
  // An ES-module-only package fails here with "Cannot use import statement
  // outside a module", in the test suite of whoever installed it.
  const result = await node([jest, '--config', 'fixtures/jest/jest.config.cjs']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /Tests:\s+2 passed, 2 total/);
});
