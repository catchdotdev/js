import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { here, installAsPublished, node, run, startSink } from './helpers.mjs';

// The packages on Bun, which runs the Node.js build of @catch.dev/core. Skipped
// where Bun is not installed, but not in CI, which installs it: a Bun that has
// gone missing there would skip them without anyone seeing.
const bun = spawnSync('bun', ['--version']).status === 0 ? 'bun' : undefined;
if (!bun && process.env.CI) throw new Error('Bun is not installed, and CI runs these tests on it.');
const onBun = { skip: bun ? false : 'Bun is not installed' };

// What each entry point hands out, on Node. One list for both runtimes.
const entries = createRequire(import.meta.url)('../fixtures/entries.json');

test('on Bun, every entry loads with require() and with import, as on Node', onBun, async () => {
  for (const fixture of ['fixtures/require-all.cjs', 'fixtures/import-all.mjs']) {
    const result = await run(bun, [fixture]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), entries, fixture);
  }
});

test('on Bun, loaded both ways in one process, it is one copy of the Node.js build', onBun, async () => {
  const sink = await startSink();
  try {
    const result = await run(bun, ['fixtures/one-copy.mjs'], { env: { SINK: sink.url } });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      accepted: true,
      sameInit: true,
      sameThroughExpress: true,
    });
    // The browser build would say "browser". The Node.js build says what it
    // runs on.
    assert.deepEqual(
      sink.events.map((event) => [event.key, event.message, event.meta.runtime]),
      [['key-set-through-require', 'reported through import', 'bun']],
    );
  } finally {
    await sink.close();
  }
});

/**
 * Make an app of fixtures/bundle-app.mjs with `bun build` and these options,
 * run what was made, and say how it went and what it sent.
 */
async function bundleAndRun(options, runWith) {
  const dir = mkdtempSync(path.join(tmpdir(), 'catchdev-bundle-'));
  const sink = await startSink();
  try {
    // An ES module, as the app is: Node reads a file without its extension as CommonJS.
    const made = path.join(dir, options.includes('--compile') ? 'app' : 'app.mjs');
    const built = await run(bun, ['build', 'fixtures/bundle-app.mjs', ...options, '--outfile', made]);
    assert.equal(built.code, 0, built.stderr);
    const result = await run(runWith ?? made, runWith ? [made] : [], { env: { SINK: sink.url } });
    return {
      ...result,
      events: sink.events.map((event) => [event.key, event.message, event.meta.runtime]),
    };
  } finally {
    await sink.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [target, runtime] of [
  ['bun', 'bun'],
  ['node', 'node'],
]) {
  test(`bun build --target=${target} bundles the Node.js build, which reports from the bundle`, onBun, async () => {
    const result = await bundleAndRun([`--target=${target}`], runtime === 'bun' ? bun : process.execPath);

    assert.equal(result.stdout, 'handed: true\n');
    // The crash ends the program as the runtime ends one, once its report has
    // left.
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /a crash in a bundle/);
    assert.deepEqual(result.events, [
      ['bundled-key', 'reported from a bundle', runtime],
      ['bundled-key', 'a crash in a bundle', runtime],
    ]);
  });
}

test('a program that bun build --compile makes into one file reports as Bun', onBun, async () => {
  const result = await bundleAndRun(['--compile']);

  assert.equal(result.stdout, 'handed: true\n');
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /a crash in a bundle/);
  assert.deepEqual(result.events, [
    ['bundled-key', 'reported from a bundle', 'bun'],
    ['bundled-key', 'a crash in a bundle', 'bun'],
  ]);
});

// A NestJS app as `nest new` lays one out (fixtures/nest-server), with the
// filter installed as published. Node runs what tsc makes of it. Bun runs that,
// and the TypeScript as it is, as `bun src/main.ts` does in such a project.
const tsc = path.resolve(here, '../../node_modules/typescript/bin/tsc');
const nestServer = path.join(here, 'dist', 'nest-server');
let nestServerMade;

/** Compile the app and install the packages beside it, once. */
function makeNestServer() {
  nestServerMade ??= (async () => {
    const compiled = await node([tsc, '-p', 'fixtures/nest-server']);
    assert.equal(compiled.code, 0, compiled.stdout + compiled.stderr);
    await installAsPublished('nest', nestServer);
    await installAsPublished('core', nestServer);
    // Bun reads its TypeScript settings from the folder it is started in.
    cpSync(path.join(here, 'fixtures/nest-server/src'), path.join(nestServer, 'src'), {
      recursive: true,
    });
    copyFileSync(
      path.join(here, 'fixtures/nest-server/tsconfig.json'),
      path.join(nestServer, 'tsconfig.json'),
    );
  })();
  return nestServerMade;
}

/** Start a server, and wait until it says which port it listens on. */
async function serve(command, args, options) {
  const child = spawn(command, args, {
    ...options,
    // Not this process's own options: the test runner sets some.
    env: { ...process.env, NODE_OPTIONS: '', BUN_OPTIONS: '', ...options.env },
  });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const ended = new Promise((resolve) => child.on('close', (code) => resolve({ code, stderr })));
  try {
    const port = await new Promise((resolve, reject) => {
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        const found = /listening on (\d+)/.exec(stdout);
        if (found) resolve(Number(found[1]));
      });
      ended.then(({ code }) => reject(new Error(`${command} ended (${code}) before it listened\n${stderr}`)));
    });
    return { port, ended, child };
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
}

for (const platform of ['express', 'fastify']) {
  test(`a NestJS app on ${platform} reports on Bun as it does on Node, compiled and as TypeScript`, onBun, async () => {
    await makeNestServer();
    const runs = [
      ['node', process.execPath, ['main.js']],
      ['bun', bun, ['main.js']],
      ['bun', bun, ['src/main.ts']],
    ];
    const seen = [];
    for (const [runtime, command, args] of runs) {
      const sink = await startSink();
      const server = await serve(command, args, {
        cwd: nestServer,
        env: { SINK: sink.url, PLATFORM: platform },
      });
      try {
        const ask = async (address) => {
          const answer = await fetch(`http://127.0.0.1:${server.port}${address}`);
          return `${answer.status} ${await answer.text()}`;
        };
        // The app saying no, the app failing, and then a crash outside any request.
        const answers = [
          await ask('/invoices/7'),
          await ask('/orders/7?token=secret-token'),
          await ask('/crash'),
        ];
        const ended = await server.ended;
        seen.push({ runtime, file: args[0], answers, ...ended, events: sink.events });
      } finally {
        server.child.kill('SIGKILL');
        await sink.close();
      }
    }

    const [onNode, ...onBun] = seen;
    assert.deepEqual(onNode.answers, [
      '404 {"message":"No such invoice","error":"Not Found","statusCode":404}',
      '500 {"statusCode":500,"message":"Internal server error"}',
      '200 {"crashing":true}',
    ]);
    for (const { runtime, file, answers, code, stderr, events } of seen) {
      const where = `${runtime}, ${file}`;
      assert.deepEqual(answers, onNode.answers, where);
      // The crash ended the server, as the runtime ends one, once its report had left.
      assert.equal(code, 1, `${where}\n${stderr}`);
      assert.match(stderr, /the server crashed/, where);
      // Bun prints nothing of the package's. (Node shows the line the package
      // handed the error back from, above it.)
      if (runtime === 'bun') assert.doesNotMatch(stderr, /@catch\.dev/, where);
      assert.deepEqual(
        events.map((event) => [event.message, event.meta]),
        [
          ['the orders lookup failed', { runtime, method: 'GET', route: '/orders/:id' }],
          ['the server crashed', { runtime }],
        ],
        where,
      );
      // Each stack starts in the app's own file: main.js, or on Bun the
      // TypeScript as it was written.
      const inFile = path.basename(file).replace('.', '\\.');
      for (const event of events) {
        assert.match(event.stack, new RegExp(`^Error: ${event.message}\\n {4}at .*${inFile}:\\d+`), where);
      }
      // The address as it was requested stays in the app.
      assert.doesNotMatch(JSON.stringify(events), /secret-token/, where);
    }
  });
}
