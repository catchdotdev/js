import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// What a process does when an error goes unhandled, with this package loaded.
//
// The rule being tested: it does what it would have done without the package,
// a moment later, and the error is reported. Each case is a real Node process
// (nothing is mocked), sending to a server on this machine.
//
// Listening for `uncaughtException` or `unhandledRejection` is what stops Node
// from ending a crashed program, so an SDK that listens and does nothing else
// leaves the program running in a state nobody planned for. That is what this
// one used to do.
describe('a crashing process (node)', () => {
  const core = pathToFileURL(
    path.resolve(process.cwd(), '../core/dist/node/index.js'),
  ).href;
  let dir: string;
  let sink: http.Server;
  let received: any[] = [];
  /** How the sink answers: at once, or never. */
  let answers = true;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'catchdev-crash-'));
    sink = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        received.push({ at: Date.now(), body: JSON.parse(raw) });
        if (answers) res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve));
  });

  afterAll(async () => {
    sink.closeAllConnections?.();
    await new Promise((resolve) => sink.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    received = [];
    answers = true;
  });

  const setUp = () =>
    `import { init } from ${JSON.stringify(core)};\n` +
    `init('test-key', '1.0.0', 'test', 'http://127.0.0.1:${(sink.address() as AddressInfo).port}');\n`;

  /** Run a script in its own process and say how it ended. */
  function run(
    script: string,
    flags: string[] = [],
  ): Promise<{ code: number | null; stderr: string; stdout: string; ms: number; endedAt: number }> {
    const file = path.join(dir, `case-${Math.random().toString(36).slice(2)}.mjs`);
    writeFileSync(file, script);
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...flags, file], {
        // Not this process's own options: Jest runs with flags of its own.
        env: { ...process.env, NODE_OPTIONS: '' },
      });
      let stderr = '';
      let stdout = '';
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.stdout.on('data', (chunk) => (stdout += chunk));
      const stuck = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`still running after 15 s\n${stderr}`));
      }, 15000);
      child.on('close', (code) => {
        clearTimeout(stuck);
        resolve({ code, stderr, stdout, ms: Date.now() - started, endedAt: Date.now() });
      });
    });
  }

  const messages = () => received.map((event) => event.body.message);

  it('ends as Node would have, once the report has left', async () => {
    const result = await run(
      setUp() +
        // Something that would keep the program running for a minute if the
        // crash did not end it.
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('nobody caught this'); }, 10);\n`,
    );

    expect(result.code).toBe(1);
    // Printed by Node itself, as it prints any uncaught error.
    expect(result.stderr).toContain('Error: nobody caught this');
    expect(messages()).toEqual(['nobody caught this']);
    expect(received[0].body.stack).toContain('nobody caught this');
    // The report arrived before the process went.
    expect(received[0].at).toBeLessThanOrEqual(result.endedAt);
    expect(result.ms).toBeLessThan(1900);
  });

  it('does not wait more than two seconds for a report that gets no answer', async () => {
    answers = false;
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the server is silent'); }, 10);\n`,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: the server is silent');
    expect(result.ms).toBeGreaterThanOrEqual(1900);
    expect(result.ms).toBeLessThan(6000);
  });

  it("leaves the outcome to the app's own listener", async () => {
    const result = await run(
      setUp() +
        `process.on('uncaughtException', () => { setTimeout(() => process.exit(0), 300); });\n` +
        `setTimeout(() => { throw new Error('handled by the app'); }, 10);\n`,
    );

    expect(result.code).toBe(0);
    expect(messages()).toEqual(['handled by the app']);
  });

  it('does not cut off a graceful shutdown registered with once(), before init()', async () => {
    // A `once` listener has removed itself by the time the next listener is
    // called. Counting listeners then, the SDK saw only itself and ended the
    // process, with its own exit code, in the middle of the app's shutdown.
    const result = await run(
      `process.once('uncaughtException', () => {\n` +
        `  setTimeout(() => { console.log('shutdown finished'); process.exit(70); }, 500);\n` +
        `});\n` +
        setUp() +
        `setTimeout(() => { throw new Error('shutting down'); }, 10);\n`,
    );

    expect(result.stdout).toContain('shutdown finished');
    expect(result.code).toBe(70);
    expect(messages()).toEqual(['shutting down']);
  });

  it('ends on an unhandled promise rejection, as Node does by default', async () => {
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('nobody awaited this'));\n`,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: nobody awaited this');
    expect(messages()).toEqual(['nobody awaited this']);
  });

  it("reports a rejection the app's own listener handles, and leaves the outcome to it", async () => {
    const result = await run(
      setUp() +
        `process.on('unhandledRejection', () => { setTimeout(() => process.exit(0), 300); });\n` +
        `Promise.reject(new Error('the app logs these'));\n`,
    );

    expect(result.code).toBe(0);
    expect(messages()).toEqual(['the app logs these']);
  });

  it('keeps running where Node was told to only warn about rejections', async () => {
    const result = await run(
      setUp() +
        `Promise.reject(new Error('only a warning'));\n` +
        `setTimeout(() => { console.log('still here'); }, 400);\n`,
      ['--unhandled-rejections=warn'],
    );

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['only a warning']);
  });

  it('carries on silently where Node was told to ignore rejections', async () => {
    const result = await run(
      setUp() +
        `Promise.reject(new Error('ignored by Node'));\n` +
        `setTimeout(() => { console.log('still here'); }, 400);\n`,
      ['--unhandled-rejections=none'],
    );

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(messages()).toEqual(['ignored by Node']);
  });

  it("keeps Node's warning and exit code in warn-with-error-code mode", async () => {
    // Node warns and sets the exit code only when nobody listens for unhandled
    // rejections. With the SDK listening, a failing script exited with 0.
    const result = await run(
      setUp() +
        `Promise.reject(new Error('fails the script'));\n` +
        `setTimeout(() => { console.log('still here'); }, 400);\n`,
      ['--unhandled_rejections=warn-with-error-code'],
    );

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('UnhandledPromiseRejectionWarning');
    expect(result.stderr).toContain('fails the script');
    expect(messages()).toEqual(['fails the script']);
  });

  it('reports and ends in strict mode, where fetch no longer works', async () => {
    // In this mode Node raises the rejection as an uncaught exception straight
    // away, and after that no fetch in the process gets an answer. The report
    // goes out with Node's own http client instead. (With fetch, the SDK
    // waited its full two seconds and the report never left.)
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('strict mode'));\n`,
      ['--unhandled-rejections=strict'],
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: strict mode');
    expect(messages()).toEqual(['strict mode']);
    expect(result.ms).toBeLessThan(1500);
  });

  it('keeps reporting in strict mode in a process the app keeps alive', async () => {
    // The app's own listener keeps the process going after a rejection. From
    // then on fetch is dead in that process, for the SDK as for the app.
    const result = await run(
      `import { init, log } from ${JSON.stringify(core)};\n` +
        `init('test-key', '1.0.0', 'test', 'http://127.0.0.1:${(sink.address() as AddressInfo).port}');\n` +
        `process.on('uncaughtException', () => {});\n` +
        `Promise.reject(new Error('the first rejection'));\n` +
        `setTimeout(async () => {\n` +
        `  await log('reported afterwards', 'app.js');\n` +
        `  setTimeout(() => process.exit(0), 400);\n` +
        `}, 300);\n`,
      ['--unhandled-rejections=strict'],
    );

    expect(result.code).toBe(0);
    expect(messages()).toEqual(['the first rejection', 'reported afterwards']);
  });

  it("tells a worker thread's parent about the error, as Node does", async () => {
    const worker = path.join(dir, 'worker.mjs');
    writeFileSync(
      worker,
      setUp() + `setTimeout(() => { throw new Error('failed in the worker'); }, 10);\n`,
    );
    const result = await run(
      `import { Worker } from 'node:worker_threads';\n` +
        `const worker = new Worker(${JSON.stringify(worker)});\n` +
        `worker.on('error', (error) => console.log('parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n`,
    );

    // The parent's 'error' event is how worker pools learn what went wrong.
    expect(result.stdout).toContain('parent heard: failed in the worker');
    expect(result.stdout).toContain('worker exit code: 1');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['failed in the worker']);
  });

  it('still ends the process when two copies of the package are loaded', async () => {
    // Two versions in node_modules is enough. Each copy used to take the other
    // for the app's own listener, report, and leave the crashed process up.
    // (Two files, because loading the same file twice gives one copy.)
    const built = path.resolve(process.cwd(), '../core/dist/cjs/node/index.js');
    const [first, second] = ['copy-one.cjs', 'copy-two.cjs'].map((name) => {
      copyFileSync(built, path.join(dir, name));
      return pathToFileURL(path.join(dir, name)).href;
    });
    const result = await run(
      `import one from ${JSON.stringify(first)};\n` +
        `import two from ${JSON.stringify(second)};\n` +
        `if (one.init === two.init) throw new Error('one copy, not two');\n` +
        `const sink = 'http://127.0.0.1:${(sink.address() as AddressInfo).port}';\n` +
        `one.init('test-key', '1.0.0', 'test', sink);\n` +
        `two.init('test-key', '1.0.0', 'test', sink);\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('two copies'); }, 10);\n`,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: two copies');
    expect(messages().every((message) => message === 'two copies')).toBe(true);
    expect(messages().length).toBeGreaterThanOrEqual(1);
  });

  it('keeps to the per-minute limit in a process that something else keeps alive', async () => {
    const result = await run(
      setUp() +
        `process.on('uncaughtException', () => {});\n` +
        `let thrown = 0;\n` +
        `const timer = setInterval(() => {\n` +
        `  if (++thrown > 300) { clearInterval(timer); setTimeout(() => process.exit(0), 300); return; }\n` +
        `  throw new Error('thrown on every tick');\n` +
        `}, 1);\n`,
    );

    expect(result.code).toBe(0);
    // 300 errors, one per tick, used to be 300 requests.
    expect(received.length).toBe(120);
  });
});
