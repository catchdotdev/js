import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { node, startSink, withoutRequireOfEsModules } from './helpers.mjs';

// What each entry point hands out. One list for both ways of loading it.
const entries = createRequire(import.meta.url)('../fixtures/entries.json');

test('every entry loads with require(), as on Node 18 and 20', async () => {
  // The packages used to be ES modules only. A CommonJS app (what `nest new`
  // and most Express apps are) could not load them before Node 22.12.
  const result = await node([...withoutRequireOfEsModules, 'fixtures/require-all.cjs']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), entries);
});

test('every entry loads with import, with the same exports', async () => {
  const result = await node(['fixtures/import-all.mjs']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), entries);
});

test('loaded both ways in one process, it is one copy', async () => {
  const sink = await startSink();
  try {
    const result = await node(['fixtures/one-copy.mjs'], { env: { SINK: sink.url } });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      accepted: true,
      sameInit: true,
      sameThroughExpress: true,
    });
    // Set through require(), reported through import: it arrives, with the key.
    assert.deepEqual(
      sink.events.map((event) => [event.key, event.message]),
      [['key-set-through-require', 'reported through import']],
    );
  } finally {
    await sink.close();
  }
});

test('the feedback widget, set up on a server, says nothing about an endpoint only a browser can judge', async () => {
  // A path on the page's own site means nothing where there is no page. The
  // widget used to warn that reports would not be sent, on every start of a
  // server that renders the app, for a set-up that works.
  const result = await node([...withoutRequireOfEsModules, 'fixtures/feedback-on-a-server.cjs']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { warnings: [] });
});

test("for server code, the main entry of @catch.dev/next leads to the tracker's server build", async () => {
  // Next.js resolves packages for server components and route handlers with
  // the "react-server" condition. Without an entry for it they got the browser
  // build, a client module, whose `log` Next.js refuses to call from a server.
  const result = await node(['--conditions=react-server', 'fixtures/next-for-server-code.mjs']);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    module: 'dist/server/index.js',
    commonJs: 'dist/cjs/server/index.js',
    functions: true,
    boundary: true,
    commonJsFunctions: true,
    commonJsBoundary: true,
  });
});
