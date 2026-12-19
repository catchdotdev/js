import { jest } from '@jest/globals';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The Node build on Bun.
//
// Bun runs this package's Node build: it takes the "import" and "require"
// conditions of the package, never "browser". Each case here is a real Bun
// program (nothing is mocked) sending to a server on this machine, and most
// are run a second time, on Node or on Bun without the package, so that what
// the two send, print and do can be compared. What Bun does with a rejection
// in each of its modes is in crash.test.ts, beside Node's.
//
// Skipped where Bun is not installed, except in CI, where that is a failure:
// this repository's CI installs it.
jest.setTimeout(60000);

const bun = spawnSync('bun', ['--version']).status === 0 ? 'bun' : undefined;
if (!bun && process.env.CI) {
  throw new Error('Bun is not installed, and these tests need it: https://bun.sh');
}
const onBun = bun ? describe : describe.skip;

onBun('the Node build on Bun', () => {
  const dist = path.resolve(process.cwd(), '../core/dist');
  const core = pathToFileURL(path.join(dist, 'node/index.js')).href;
  // signal-exit, which execa, write-file-atomic, restore-cursor and other
  // libraries load, takes process.reallyExit as it loads (where it is
  // imported, before the package is set up: imports are run first), and the
  // first time it is asked to do something as the process ends, it puts one
  // of its own in front that calls what it took.
  const signalExit = JSON.stringify(
    pathToFileURL(createRequire(path.join(process.cwd(), 'package.json')).resolve('signal-exit')).href,
  );
  // signal-exit 4 (execa 6 and later, write-file-atomic 5, foreground-child)
  // does the same with a process.reallyExit of its own. It is in this
  // repository as a dependency of foreground-child, which glob brings.
  const signalExit4 = JSON.stringify(
    pathToFileURL(
      path.join(
        path.dirname(
          createRequire(createRequire(path.join(process.cwd(), 'package.json')).resolve('foreground-child')).resolve(
            'signal-exit',
          ),
        ),
        '../mjs/index.js',
      ),
    ).href,
  );
  let dir: string;
  let sink: http.Server;

  type Received = { at: number; url: string | undefined; body: any };
  let received: Received[] = [];
  /** How the sink answers: with this status, after this long, or never. */
  let answer = { status: 200, afterMs: 0, never: false };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'catchdev-bun-'));
    sink = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        // The app's own requests (a flush as it ends), answered after the
        // time their path names: not this package's, and not received.
        const slow = /^\/slow\/(\d+)$/.exec(req.url ?? '');
        if (slow) {
          setTimeout(() => res.end(), Number(slow[1]));
          return;
        }
        received.push({ at: Date.now(), url: req.url, body: JSON.parse(raw) });
        if (answer.never) return;
        setTimeout(() => res.writeHead(answer.status).end(), answer.afterMs);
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
    answer = { status: 200, afterMs: 0, never: false };
  });

  const sinkUrl = () => `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;

  /**
   * What loads and starts the package, and then enough empty lines that the
   * lines of source Bun prints above an error are the program's own, with
   * the package or without it (see `without`).
   */
  const setUp = () =>
    `import { init, log, identify } from ${JSON.stringify(core)};\n` +
    `init('test-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
    '\n'.repeat(6);
  /** The same program without the package, on the same lines. */
  const without = (script: string) => script.replace(setUp(), '\n'.repeat(8));

  type Ended = {
    code: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    ms: number;
    endedAt: number;
  };

  const started = new Set<ReturnType<typeof spawn>>();
  afterAll(() => {
    for (const child of started) child.kill('SIGKILL');
  });

  type How = {
    /** `bun` (the default) or `node`, or a program of its own. */
    runtime?: string;
    flags?: string[];
    env?: Record<string, string>;
    /** What kind of file the program is. */
    ext?: 'mjs' | 'cjs' | 'ts';
    /** The folder it runs in, and is written to. */
    cwd?: string;
    /** How long it may run before it is stopped and the test fails. */
    limitMs?: number;
  };

  // None of Catch's settings but those a case gives. Taken out, not emptied:
  // Bun leaves a variable that is set, even to nothing, as it is, and does
  // not read it from a .env file.
  const ownEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('CATCH_')),
  );

  /** Run a program in a process of its own, and say how it ended. */
  function run(script: string, how: How = {}): Promise<Ended> {
    const folder = how.cwd ?? dir;
    const file = path.join(folder, `case-${Math.random().toString(36).slice(2)}.${how.ext ?? 'mjs'}`);
    writeFileSync(file, script);
    const runtime = how.runtime === 'node' ? process.execPath : (how.runtime ?? bun!);
    const began = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(runtime, [...(how.flags ?? []), file], {
        cwd: folder,
        // Not this process's own options: Jest runs with flags of its own.
        env: { ...ownEnvironment, NODE_OPTIONS: '', BUN_OPTIONS: '', ...how.env },
      });
      started.add(child);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      const limitMs = how.limitMs ?? 30000;
      const stuck = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`still running after ${limitMs / 1000} s\n${stdout}\n${stderr}`));
      }, limitMs);
      child.on('close', (code, signal) => {
        clearTimeout(stuck);
        started.delete(child);
        resolve({ code, signal, stdout, stderr, ms: Date.now() - began, endedAt: Date.now() });
      });
    });
  }

  /**
   * What Bun printed, as a person reads it: the lines of source it shows, the
   * error, and its frames. Without what differs from one run to the next, and
   * without what Bun prints a little differently once the package has read an
   * error's stack to report it (named in the README): the column in each
   * frame, the caret under the line of source, how the frame of an anonymous
   * function is written, and the frames of Bun's own code.
   */
  const printed = (text: string) =>
    text
      .replace(/case-[a-z0-9]+\.(mjs|cjs|ts)/g, 'case.$1')
      .replace(/:(\d+):\d+/g, ':$1')
      .replace(/^(\s*)at <anonymous> \((.*)\)$/gm, '$1at $2')
      .split('\n')
      .filter(
        (line) =>
          line.trim() !== '' &&
          !/^\s*\^\s*$/.test(line) &&
          !/^Bun v\d/.test(line) &&
          !/^\s*at .*\(native:\d+\)$/.test(line),
      )
      .join('\n');

  /** Nothing of this package's own code is shown, only the program's. */
  const noFrameOfOurs = (text: string) => {
    expect(text).not.toContain(dist);
    expect(text).not.toMatch(/dist\/cjs\/node/);
  };

  const messages = () => received.map((event) => event.body.message);

  describe('what a program sends', () => {
    // The same calls, made in a Bun program and in a Node program.
    const calls =
      `function chargeCard() { throw new Error('the card was declined'); }\n` +
      `const handed = [];\n` +
      `try {\n` +
      `  chargeCard();\n` +
      `} catch (error) {\n` +
      `  handed.push(await log(error.message, 'billing', 12, 5, error, { invoice: 'inv-42', attempt: 3, nested: { a: 1 }, empty: '', nothing: undefined }));\n` +
      `}\n` +
      `handed.push(await log('a message alone'));\n` +
      `handed.push(await log('with no error', 'a.js', undefined, undefined, 'not an error'));\n` +
      `handed.push(await log({ message: 'an event of a kind', type: 'error' }));\n` +
      // On a server there is no one user for the process: nothing of this is sent.
      `identify('user-1');\n` +
      `handed.push(await log('after identify'));\n` +
      `console.log('handed to the network: ' + handed.join(' '));\n`;

    /** Run `calls` on one runtime and say what arrived, in the order it was made. */
    async function sent(runtime: string) {
      received = [];
      const result = await run(setUp() + calls, { runtime });
      // Each event was handed to the network before the next was made, but
      // two can still arrive out of order.
      await waitFor(() => received.length >= 5);
      const order = ['the card was declined', 'a message alone', 'with no error', 'an event of a kind', 'after identify'];
      const events = order.map((message) => received.find((event) => event.body.message === message));
      return { result, events };
    }

    it('sends what Node sends, and says it ran on Bun', async () => {
      const onBun = await sent('bun');
      const onNode = await sent('node');

      for (const { result } of [onBun, onNode]) {
        expect(result.code).toBe(0);
        expect(result.stdout).toBe('handed to the network: true true true true true\n');
        // Nothing is printed: reporting is quiet.
        expect(result.stderr).toBe('');
      }
      expect(onBun.events.every(Boolean)).toBe(true);

      // Every field is as Node sends it, but for the stack (each runtime writes
      // its own), the time, and the runtime.
      const comparable = (event: Received | undefined) => ({
        ...event!.body,
        stack: undefined,
        time: undefined,
        meta: { ...event!.body.meta, runtime: undefined },
      });
      expect(onBun.events.map(comparable)).toEqual(onNode.events.map(comparable));
      expect(onBun.events.map((event) => event!.body.meta.runtime)).toEqual(Array(5).fill('bun'));
      expect(onNode.events.map((event) => event!.body.meta.runtime)).toEqual(Array(5).fill('node'));

      const [caught] = onBun.events.map((event) => event!.body);
      expect(caught).toMatchObject({
        message: 'the card was declined',
        source: 'billing',
        line: '12',
        column: '5',
        key: 'test-key',
        version: '1.0.0',
        environment: 'test',
        // A flat map of strings, empty values left out.
        meta: { runtime: 'bun', invoice: 'inv-42', attempt: '3', nested: '{"a":1}' },
      });
      expect(Object.keys(caught.meta).sort()).toEqual(['attempt', 'invoice', 'nested', 'runtime']);
      // Bun's stack: the error, then the program's own frame, by its path.
      expect(caught.stack).toMatch(/^Error: the card was declined\n {4}at chargeCard \(\/.*\/case-[a-z0-9]+\.mjs:9:\d+\)/);
      expect(new Date(caught.time).getTime()).toBeGreaterThan(Date.now() - 60000);
      // No user on a server, and no visitor.
      expect(onBun.events.at(-1)!.body.meta.userId).toBeUndefined();
      expect(onBun.events.at(-1)!.body.meta.visitorId).toBeUndefined();
    });

    it('hands nothing to the network without a key, and says nothing', async () => {
      const result = await run(
        `import { init, log } from ${JSON.stringify(core)};\n` +
          `init();\n` +
          `console.log('handed to the network: ' + await log('nobody to send this to', 'a.js'));\n` +
          `setTimeout(() => { throw new Error('nobody to send this to either'); }, 10);\n`,
        { env: { CATCH_BASE_URL: sinkUrl() } },
      );

      expect(result.stdout).toBe('handed to the network: false\n');
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('nobody to send this to either');
      expect(received).toEqual([]);
    });
  });

  describe('delivery', () => {
    it('ends the program once the server has answered, however long that takes', async () => {
      const quick = await run(setUp() + `console.log('handed: ' + await log('sent at once'));\n`);
      expect(quick.code).toBe(0);
      expect(quick.stdout).toBe('handed: true\n');
      expect(messages()).toEqual(['sent at once']);
      expect(received[0].at).toBeLessThanOrEqual(quick.endedAt);

      received = [];
      answer.afterMs = 1500;
      const slow = await run(setUp() + `log('answered slowly');\nconsole.log('went on');\n`);
      expect(slow.code).toBe(0);
      // log() did not wait: the program went on at once, and ended with the answer.
      expect(slow.stdout).toBe('went on\n');
      expect(messages()).toEqual(['answered slowly']);
      expect(slow.ms).toBeGreaterThanOrEqual(1400);
      expect(slow.ms).toBeLessThan(6000);
    });

    it('is not held open by a retry, after a server error or with no server at all', async () => {
      answer.status = 500;
      const refused = await run(setUp() + `log('the server failed');\n`);
      expect(refused.code).toBe(0);
      expect(refused.stderr).toBe('');
      expect(messages()).toEqual(['the server failed']);
      // The retry waits a minute, and holds nothing open meanwhile.
      expect(refused.ms).toBeLessThan(5000);

      // An address where nothing listens.
      const closed = http.createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const port = (closed.address() as AddressInfo).port;
      await new Promise((resolve) => closed.close(resolve));
      const nobody = await run(
        `import { init, log } from ${JSON.stringify(core)};\n` +
          `init('test-key', '1.0.0', 'test', 'http://127.0.0.1:${port}');\n` +
          `console.log('handed: ' + await log('nobody is there'));\n`,
      );
      expect(nobody.code).toBe(0);
      expect(nobody.stdout).toBe('handed: true\n');
      expect(nobody.stderr).toBe('');
      expect(nobody.ms).toBeLessThan(5000);
    });

    it('gives up on a server that never answers after ten seconds, also where Bun has no AbortSignal.any', async () => {
      // Bun's own AbortSignal.timeout ends the request (see fetch.ts), and
      // where it cannot be had, a timer of the package's: an open request
      // keeps a finished program going on Bun.
      for (const before of ['', `delete AbortSignal.any;\n`]) {
        received = [];
        answer.never = true;
        const result = await run(setUp() + `${before}log('nobody answers');\nconsole.log('went on');\n`);

        expect(result.code).toBe(0);
        expect(result.stdout).toBe('went on\n');
        expect(result.stderr).toBe('');
        expect(messages()).toEqual(['nobody answers']);
        expect(result.ms).toBeGreaterThanOrEqual(9500);
        expect(result.ms).toBeLessThan(20000);
      }
    });
  });

  describe('settings', () => {
    it('reads its settings from the environment when an event is sent', async () => {
      const result = await run(
        `import { init, log } from ${JSON.stringify(core)};\n` +
          `init();\n` +
          `await log('set up by the environment');\n` +
          // Set after init(), as an app does that loads its settings late.
          `process.env.CATCH_API_KEY = 'key-set-later';\n` +
          `await log('with the key set later');\n`,
        {
          env: {
            CATCH_API_KEY: 'key-from-env',
            CATCH_VERSION: '9.9.9',
            CATCH_ENVIRONMENT: 'staging',
            // With a slash at the end, which is not doubled.
            CATCH_BASE_URL: `${sinkUrl()}/`,
          },
        },
      );

      expect(result.code).toBe(0);
      expect(received.map((event) => event.url)).toEqual(['/api/v1/event', '/api/v1/event']);
      expect(received.map((event) => event.body)).toMatchObject([
        { message: 'set up by the environment', key: 'key-from-env', version: '9.9.9', environment: 'staging' },
        { message: 'with the key set later', key: 'key-set-later' },
      ]);
    });

    it("takes its settings from a .env file, which Bun reads by itself and Node doesn't", async () => {
      const folder = mkdtempSync(path.join(dir, 'dotenv-'));
      writeFileSync(
        path.join(folder, '.env'),
        `CATCH_API_KEY=key-from-dotenv\nCATCH_VERSION=2.0.0\nCATCH_ENVIRONMENT=from-dotenv\nCATCH_BASE_URL=${sinkUrl()}\n`,
      );
      const script =
        `import { init, log } from ${JSON.stringify(core)};\n` +
        `init();\n` +
        `console.log('handed: ' + await log('set up by a .env file'));\n`;

      const onBun = await run(script, { cwd: folder });
      expect(onBun.stdout).toBe('handed: true\n');
      expect(received.map((event) => event.body)).toMatchObject([
        { message: 'set up by a .env file', key: 'key-from-dotenv', version: '2.0.0', environment: 'from-dotenv' },
      ]);

      // Node reads no .env file unless it is told to (--env-file).
      received = [];
      const onNode = await run(script, { cwd: folder, runtime: 'node' });
      expect(onNode.stdout).toBe('handed: false\n');
      expect(received).toEqual([]);
    });
  });

  describe('a crash', () => {
    const timerCrash =
      `function chargeCard() {\n` +
      `  throw new Error('the card was declined');\n` +
      `}\n` +
      // Something that would keep the program running for a minute if the
      // crash did not end it.
      `setInterval(() => {}, 60000);\n` +
      `setTimeout(() => chargeCard(), 10);\n`;

    it('ends the program as Bun ends it, once the report has left, and prints the same', async () => {
      const script = setUp() + timerCrash;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe(plain.stdout);
      // The program's own line of source, its error and its frames.
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      expect(result.stderr).toMatch(/\d+ \|\s+throw new Error\('the card was declined'\);/);
      expect(result.stderr).toMatch(/at chargeCard \(.*case-[a-z0-9]+\.mjs:10:\d+\)/);
      noFrameOfOurs(result.stderr);

      expect(messages()).toEqual(['the card was declined']);
      expect(received[0].body.meta.runtime).toBe('bun');
      expect(received[0].body.stack).toMatch(/^Error: the card was declined\n {4}at chargeCard \(/);
      // The report arrived before the process went, which was soon.
      expect(received[0].at).toBeLessThanOrEqual(result.endedAt);
      expect(result.ms).toBeLessThan(1900);
    });

    it('does not wait more than two seconds for a report that gets no answer', async () => {
      answer.never = true;
      const result = await run(setUp() + timerCrash);

      expect(result.code).toBe(1);
      expect(result.stderr).toContain('error: the card was declined');
      expect(messages()).toEqual(['the card was declined']);
      expect(result.ms).toBeGreaterThanOrEqual(1900);
      expect(result.ms).toBeLessThan(6000);
    });

    it("leaves what happens to the app's own listener, and its exit code", async () => {
      const kept = await run(
        setUp() +
          `process.on('uncaughtException', (error) => {\n` +
          `  console.log('app saw: ' + error.message);\n` +
          `  setTimeout(() => process.exit(0), 300);\n` +
          `});\n` +
          `setTimeout(() => { throw new Error('handled by the app'); }, 10);\n`,
      );
      expect(kept.code).toBe(0);
      expect(kept.stdout).toBe('app saw: handled by the app\n');
      expect(messages()).toEqual(['handled by the app']);

      // A graceful shutdown that the app set up with once(), before init().
      received = [];
      const shutdown = await run(
        `process.once('uncaughtException', () => {\n` +
          `  setTimeout(() => { console.log('shutdown finished'); process.exit(70); }, 500);\n` +
          `});\n` +
          setUp() +
          `setTimeout(() => { throw new Error('shutting down'); }, 10);\n`,
      );
      expect(shutdown.stdout).toBe('shutdown finished\n');
      expect(shutdown.code).toBe(70);
      expect(messages()).toEqual(['shutting down']);
    });

    it('leaves the exit code to a listener for uncaughtException that the app adds while a crash is reported', async () => {
      // The package sets the exit code to 1 while it holds a crash, as Bun
      // sets it as it prints one. A listener that the app adds meanwhile is
      // handed the crash, and keeps the process here, which then ends by
      // itself: with exit code 0, as on Node. Without the package the crash
      // had ended the process before the listener was there.
      answer.afterMs = 200;
      const script =
        setUp() +
        `const running = setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('crashed'); }, 10);\n` +
        `setTimeout(() => process.on('uncaughtException', (error) => console.log('kept after: ' + error.message)), 60);\n` +
        `setTimeout(() => clearInterval(running), 600);\n`;
      const result = await run(script);
      const onNode = await run(script, { runtime: 'node' });
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(onNode.code).toBe(0);
      expect(onNode.stdout).toBe('kept after: crashed\n');
      expect(result.stdout).toBe(onNode.stdout);
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['crashed', 'crashed']);
    });

    it('reports a program that fails as it starts, as an ES module or as CommonJS', async () => {
      const module = setUp() + `throw new Error('the config is missing');\n`;
      const result = await run(module);
      const plain = await run(without(module));
      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      noFrameOfOurs(result.stderr);
      expect(messages()).toEqual(['the config is missing']);
      expect(received[0].body.stack).toMatch(/^Error: the config is missing\n {4}at .*case-[a-z0-9]+\.mjs:9:\d+/);

      received = [];
      const commonJs =
        `const { init } = require(${JSON.stringify(path.join(dist, 'cjs/node/index.js'))});\n` +
        `init('test-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
        '\n'.repeat(6) +
        `throw new Error('the config is missing, in CommonJS');\n`;
      const required = await run(commonJs, { ext: 'cjs' });
      const requiredPlain = await run(commonJs.replace(/^.*\n.*\n/, '\n\n'), { ext: 'cjs' });
      expect(requiredPlain.code).toBe(1);
      expect(required.code).toBe(1);
      expect(printed(required.stderr)).toBe(printed(requiredPlain.stderr));
      noFrameOfOurs(required.stderr);
      expect(messages()).toEqual(['the config is missing, in CommonJS']);
    });

    it('reports a failed top-level await with its message', async () => {
      // Bun writes out an error's stack when it is first asked for it, and
      // once a program has failed this way it leaves the message out of it.
      const script =
        setUp() +
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('main failed');\n` +
        `}\n` +
        `await main();\n`;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      expect(messages()).toEqual(['main failed']);
      expect(received[0].body.stack).toMatch(/^Error: main failed\n {4}at main \(.*case-[a-z0-9]+\.mjs:11:\d+\)/);
    });

    it('reports rejections nobody handled, and Bun prints and ends as it does without it', async () => {
      for (const [made, said] of [
        [`Promise.reject(new Error('nobody awaited this'));`, ['nobody awaited this']],
        [`Promise.reject('a plain string');`, ['a plain string']],
        // Reported as "Error", with no stack. (Node reports "#<Object>", which
        // is what it says of such a reason. Neither says what it held.)
        [`Promise.reject({ code: 42 });`, ['Error']],
        // Bun prints every rejection of a turn before it ends the process.
        [`Promise.reject(new Error('first of two')); Promise.reject(new Error('second of two'));`, ['first of two', 'second of two']],
      ] as const) {
        received = [];
        const script =
          setUp() +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => {\n` +
          `  ${made}\n` +
          `}, 10);\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(plain.stdout);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        noFrameOfOurs(result.stderr);
        expect(messages()).toEqual(said);
        expect(result.ms).toBeLessThan(1900);
      }
    });

    it('ends with exit code 1 when the program ends itself while its crash is reported', async () => {
      // Without the package the crash had ended the program, with exit code 1.
      answer.afterMs = 500;
      const script =
        setUp() +
        `process.on('exit', (code) => console.log('exit listener: ' + code));\n` +
        `setTimeout(() => { throw new Error('ended by a shutdown'); }, 10);\n` +
        `setTimeout(() => process.exit(0), 200);\n`;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      // The listener is told the code the program gave (named in the README).
      expect(plain.stdout).toBe('exit listener: 1\n');
      expect(result.stdout).toBe('exit listener: 0\n');
      expect(result.stderr).toContain('ended by a shutdown');
      expect(messages()).toEqual(['ended by a shutdown']);
    });

    it('ends with exit code 1 also where something began to listen for exit after the crash', async () => {
      // Bun takes the code from process.exit() before it tells the listeners
      // for 'exit', and ends the process with process.reallyExit() once it
      // has told them all: the package gives that one 1. A listener that came
      // after the crash is still told, with the code the program gave.
      answer.afterMs = 500;
      for (const ends of ['process.exit(0)', 'process.exit(3)']) {
        received = [];
        const script =
          setUp() +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw new Error('crashed'); }, 10);\n` +
          `setTimeout(() => process.on('exit', (code) => console.log('a later exit listener: ' + code)), 50);\n` +
          `setTimeout(() => ${ends}, 100);\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(`a later exit listener: ${ends.slice(13, 14)}\n`);
        expect(result.stderr).toContain('error: crashed');
        expect(messages()).toEqual(['crashed']);
      }
    });

    it('prints every crash of a turn also when the program ends itself while their reports leave', async () => {
      answer.afterMs = 500;
      for (const [made, said] of [
        [
          `setTimeout(() => { throw new Error('first'); }, 10);\nsetTimeout(() => { throw new Error('second'); }, 10);`,
          ['first', 'second'],
        ],
        [`setTimeout(() => { Promise.reject(new Error('rejected')); throw new Error('thrown'); }, 10);`, ['rejected', 'thrown']],
      ] as const) {
        received = [];
        const script = setUp() + `setInterval(() => {}, 60000);\n${made}\nsetTimeout(() => process.exit(0), 100);\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(result.code).toBe(1);
        for (const message of said) {
          expect(plain.stderr).toContain(`error: ${message}`);
          expect(result.stderr).toContain(`error: ${message}`);
        }
        expect([...messages()].sort()).toEqual([...said].sort());
      }
    });

    it('prints every crash of a turn, as Bun does, and reports each', async () => {
      // Bun prints a crash and runs the rest of its turn of the event loop
      // before it ends the process: every crash of that turn is printed.
      for (const [listener, made, said] of [
        ['', `Promise.reject(new Error('rejected first')); throw new Error('thrown second');`, ['rejected first', 'thrown second']],
        [
          `process.on('unhandledRejection', (reason) => { throw reason; });`,
          `Promise.reject(new Error('first of two')); Promise.reject(new Error('second of two'));`,
          ['first of two', 'second of two'],
        ],
        [
          '',
          `process.nextTick(() => { throw new Error('first'); }); process.nextTick(() => { throw new Error('second'); });`,
          ['first', 'second'],
        ],
      ] as const) {
        received = [];
        const script =
          setUp() +
          `${listener}\n` +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => {\n` +
          `  ${made}\n` +
          `}, 10);\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(result.code).toBe(1);
        if (listener) {
          // Thrown again by the app's listener: Bun shows where each error was
          // made, where it showed the line of the listener (named in the README).
          const errors = (text: string) => text.split('\n').filter((line) => line.startsWith('error: '));
          expect(errors(result.stderr)).toEqual(errors(plain.stderr));
        } else {
          expect(printed(result.stderr)).toBe(printed(plain.stderr));
        }
        for (const message of said) expect(result.stderr).toContain(`error: ${message}`);
        noFrameOfOurs(result.stderr);
        expect([...messages()].sort()).toEqual([...said].sort());
      }
    });

    it("lets the crash's own turn end the program with its code, as Bun does without it", async () => {
      // What else is due in the turn of a crash runs before Bun ends the
      // process, and a process.exit() there ends it with that code. Bun has
      // set the exit code to 1 by then, for an exit() with no code.
      const crash = `setTimeout(() => { throw new Error('crashed'); }, 10);`;
      const running = `setInterval(() => {}, 60000);`;
      for (const [program, code] of [
        [`${running}\n${crash}\nsetTimeout(() => process.exit(7), 10);`, 7],
        [`${running}\n${crash}\nsetTimeout(() => process.exit(), 10);`, 1],
        // A crash that is not in the turn: the exit code is the crash's.
        [`${running}\n${crash}\nsetTimeout(() => process.exit(0), 300);`, 1],
        [
          `process.on('unhandledRejection', () => process.exit(7));\n${running}\n${crash}\n` +
            `setTimeout(() => Promise.reject(new Error('rejected')), 10);`,
          7,
        ],
        // The same once the event loop has run out of work and been given
        // more ('beforeExit'). A rejection: Bun tells nobody of an exception
        // by then (named in the README).
        [
          `process.once('beforeExit', () => {\n` +
            `  setTimeout(() => { Promise.reject(new Error('rejected')); setImmediate(() => process.exit(7)); }, 10);\n` +
            `});`,
          7,
        ],
      ] as const) {
        const script = setUp() + `${program}\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(code);
        expect(result.code).toBe(code);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
      }
    });

    it('ends with exit code 1 where Bun, without it, runs a little past the turn of a crash', async () => {
      // Bun, left to itself, also runs what the turn of a crash queued for
      // straight after it: after a rejection the timers then due, after an
      // exception what the turn's immediates queue. A process.exit() there
      // ends the process with its code. With the package, which is reporting
      // the crash by then, the exit code is the crash's (named in the README).
      // Ended a moment after the crash, the program leaves the report no time.
      const running = `setInterval(() => {}, 60000);`;
      for (const [made, message] of [
        [`Promise.reject(new Error('rejected')); setTimeout(() => process.exit(0), 0);`, 'rejected'],
        [`setImmediate(() => setImmediate(() => process.exit(0))); throw new Error('thrown');`, 'thrown'],
      ] as const) {
        const script = setUp() + `${running}\nsetTimeout(() => { ${made} }, 10);\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(0);
        expect(result.code).toBe(1);
        expect(plain.stderr).toContain(`error: ${message}`);
        expect(result.stderr).toContain(`error: ${message}`);
      }
    });

    it('reports a crash in what Bun, without it, runs a little past the turn of another, and does not print it', async () => {
      // Bun, left to itself, prints a crash in the stretch it runs past the
      // turn of another before it ends the process. With the package, which
      // is reporting the first by then, it is reported and not printed (named
      // in the README).
      const script =
        setUp() +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => {\n` +
        `  setImmediate(() => setImmediate(() => { throw new Error('two immediates later'); }));\n` +
        `  throw new Error('first');\n` +
        `}, 10);\n`;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      expect(plain.stderr).toContain('error: first');
      expect(plain.stderr).toContain('error: two immediates later');
      expect(result.stderr).toContain('error: first');
      expect(result.stderr).not.toContain('error: two immediates later');
      expect([...messages()].sort()).toEqual(['first', 'two immediates later']);
    });

    it('ends a program that fails as it starts with exit code 1, whatever it had queued, as Bun does', async () => {
      // Bun, left to itself, runs nothing more of a program that threw at its
      // top level once it has told the listeners: neither a setImmediate
      // callback the program queued, nor a process.nextTick callback that a
      // listener of its queued. With the package they run while the report
      // leaves, and one that ends the process ends it with exit code 1.
      for (const queued of [
        `setImmediate(() => process.exit(0));`,
        `process.on('uncaughtExceptionMonitor', () => process.nextTick(() => process.exit(0)));`,
      ]) {
        const script = setUp() + `${queued}\nthrow new Error('failed as it started');\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(result.code).toBe(1);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
      }
    });

    it('prints a thrown value that is not an error as Bun prints one handed back, also when the program ends itself', async () => {
      // Bun shows where such a value was thrown, which it knows only while it
      // is thrown. Handed back, it prints the value again (named in the
      // README), and so does the package when it prints the crash itself.
      for (const [rest, code] of [
        ['', 1],
        [`setTimeout(() => process.exit(7), 10);`, 7],
      ] as const) {
        received = [];
        const script =
          setUp() +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw 'a plain string'; }, 10);\n` +
          `${rest}\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(code);
        expect(result.code).toBe(code);
        // Without the package, Bun shows the line the value was thrown from.
        expect(printed(plain.stderr)).toMatch(
          /\n\s*10 \| setTimeout\(\(\) => \{ throw 'a plain string'; \}, 10\);\nerror: a plain string\n\s+at .*case\.mjs:10$/,
        );
        expect(printed(result.stderr)).toBe('error: a plain string\na plain string');
        if (!rest) expect(messages()).toEqual(['a plain string']);
      }
    });

    it("reports a rejection made in the program's last callback, which Bun deals with only once nothing is left to run", async () => {
      // The usual end of a script: nothing keeps it running but the work.
      const script =
        setUp() +
        `process.on('exit', (code) => console.log('exit listener: ' + code));\n` +
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      // Bun, left to itself, tells a listener for 'exit' 0 although the
      // process ends with 1. The package tells it 1, as Node does (named in
      // the README).
      expect(plain.stdout).toBe('exit listener: 0\n');
      expect(result.stdout).toBe('exit listener: 1\n');
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      noFrameOfOurs(result.stderr);
      expect(messages()).toEqual(['the job failed']);

      // A program that does not fail: its own listener for the end of the
      // event loop is told once, as without the package.
      received = [];
      const quiet = setUp() + `process.on('beforeExit', () => console.log('out of work'));\nsetTimeout(() => {}, 10);\n`;
      const ended = await run(quiet);
      const endedPlain = await run(without(quiet));
      expect(endedPlain.stdout).toBe('out of work\n');
      expect(ended.stdout).toBe(endedPlain.stdout);
      expect(ended.code).toBe(0);
      expect(received).toEqual([]);
    });

    it("leaves the end of the program to the app's own listeners for beforeExit, as Bun does", async () => {
      // Bun deals with a rejection made in the program's last callback only
      // after it has told the listeners for beforeExit, and runs nothing that
      // one of them queues as a microtask (in a program that has not used
      // process.nextTick, as none of these has). A listener that ends the
      // program has it end with its code, and nothing printed, and one that
      // awaits never gets past the await: with the package too.
      const fails =
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      for (const script of [
        setUp() + `process.on('beforeExit', () => process.exit(0));\n` + fails,
        setUp() + `process.on('beforeExit', (code) => process.exit(code));\n` + fails,
        // Added before init(), the package's listener goes in front of them.
        `process.on('beforeExit', async () => { await null; console.log('after an await'); });\n` +
          setUp() +
          `setTimeout(() => {}, 10);\n`,
        `process.on('beforeExit', async () => { await null; throw new Error('cleanup failed'); });\n` +
          setUp() +
          `setTimeout(() => {}, 10);\n`,
        // Added after init(), the package's listener goes back in front of
        // them. Bun runs what they queue once a program has used
        // process.nextTick, which the package doesn't do here, also where the
        // app listens for rejections after init().
        setUp() +
          `process.on('beforeExit', async () => { await null; console.log('after an await'); });\n` +
          `setTimeout(() => {}, 10);\n`,
        setUp() +
          `process.on('unhandledRejection', () => {});\n` +
          `process.on('beforeExit', async () => { await null; console.log('after an await'); });\n` +
          `setTimeout(() => {}, 10);\n`,
        // And where the app takes the package's listener for rejections away
        // and puts it back, as frameworks that hold the listeners for a while do.
        `process.on('beforeExit', async () => { await null; console.log('after an await'); });\n` +
          setUp() +
          `const saved = process.listeners('unhandledRejection');\n` +
          `process.removeAllListeners('unhandledRejection');\n` +
          `for (const listener of saved) process.on('unhandledRejection', listener);\n` +
          `setTimeout(() => {}, 10);\n`,
      ]) {
        received = [];
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(0);
        expect(plain.stdout).toBe('');
        expect(plain.stderr).toBe('');
        expect(result.code).toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('');
      }
      expect(messages()).not.toContain('cleanup failed');
    });

    it("sends what the app logs in strict mode without making Bun run what its listeners for beforeExit queue", async () => {
      // Bun runs that (an async listener's code after its first await) only
      // in a program that has used process.nextTick, as Node's http client
      // does. The package sends with fetch on Bun, which keeps working there
      // in strict mode, where Node's doesn't.
      const flags = ['--unhandled-rejections=strict'];
      const rest =
        `process.on('beforeExit', async () => { console.log('out of work'); await null; console.log('after an await'); });\n` +
        `setTimeout(() => {}, 10);\n`;
      const plain = await run(rest, { flags });
      const result = await run(setUp() + `await log('handled by the app');\n` + rest, { flags });

      expect(plain.code).toBe(0);
      expect(plain.stdout).toBe('out of work\n');
      expect(plain.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(result.stdout).toBe('out of work\n');
      expect(result.stderr).toBe('');
      expect(messages()).toEqual(['handled by the app']);
    });

    it("tells the app's own listener for beforeExit once, and ends with exit code 1 also where it ends the program after an await", async () => {
      // Without the package, Bun deals with a rejection made in the program's
      // last callback once it has told the listeners for beforeExit, and runs
      // nothing they queue (in a program that has not used process.nextTick).
      // With it, the report keeps the process going, so an async listener's
      // code after its await runs. The listener is still told once, and a
      // program that ends itself there ends with exit code 1 and the error
      // printed, as without the package and as on Node.
      const fails =
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      const listeners = [
        [`process.on('beforeExit', async () => { console.log('out of work'); await null; console.log('after an await'); });`, 'out of work\nafter an await\n'],
        [`process.on('beforeExit', async () => { console.log('out of work'); await null; process.exit(0); });`, 'out of work\n'],
        [`process.on('beforeExit', async (code) => { console.log('out of work'); await null; process.exit(code); });`, 'out of work\n'],
        [`process.on('beforeExit', () => { console.log('out of work'); Promise.resolve().then(() => process.exit(0)); });`, 'out of work\n'],
      ] as const;
      // Also put in front of the package's own listener, after init(): the
      // package goes back in front, where what such a listener queues has not
      // been run when the package has Bun deal with the rejection.
      for (const [listener, out] of [
        ...listeners,
        ...listeners.map(([one, printed]) => [one.replace('process.on(', 'process.prependListener('), printed] as const),
      ]) {
        received = [];
        const script = setUp() + `${listener}\n` + fails;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('out of work\n');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(out);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        noFrameOfOurs(result.stderr);
      }

      // A program that has used process.nextTick: Bun, left to itself, runs
      // the listener's code after its await, and the program ends with the
      // listener's code, the error not printed. With the package, exit code 1
      // and the error printed (named in the README).
      const ticked = setUp() + `process.nextTick(() => {});\n` + `${listeners[1][0]}\n` + fails;
      const plain = await run(without(ticked));
      const result = await run(ticked);
      expect(plain.code).toBe(0);
      expect(plain.stdout).toBe('out of work\n');
      expect(plain.stderr).toBe('');
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('out of work\n');
      expect(result.stderr).toContain('error: the job failed');
    });

    it("tells the app's own listener for beforeExit once where what it does as it is told has the package work, as Bun does", async () => {
      // A line the listener logs, or a crash of its own: what the package
      // does for them is no work of the app's, and Bun, left to itself, does
      // not tell the listener again over it. (The package tells whether the
      // listener started work from the timers made while it was told, and
      // took its own for the app's: it told the listener twice, and sent its
      // line twice.)
      const fails =
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      for (const [listener, sent] of [
        [`() => { console.log('out of work'); log('the program is ending'); }`, ['the job failed', 'the program is ending']],
        [`async () => { console.log('out of work'); await null; throw new Error('the cleanup failed'); }`, ['the cleanup failed', 'the job failed']],
        [`() => { console.log('out of work'); Promise.reject(new Error('the cleanup failed')); }`, ['the cleanup failed', 'the job failed']],
      ] as const) {
        received = [];
        const script = setUp() + `process.on('beforeExit', ${listener});\n` + fails;
        const result = await run(script);
        const plain = await run(without(script).replace(` log('the program is ending');`, ''));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('out of work\n');
        expect(result.stdout).toBe(plain.stdout);
        expect(result.code).toBe(1);
        expect(messages().sort()).toEqual(sent);
      }
    });

    it("lets a rejection made in the program's last callback pass when the app's own listener for beforeExit handles it, as Bun does", async () => {
      // Bun, left to itself, finds such a rejection handled by the time it
      // deals with it: no crash, so the program ends with exit code 0 and
      // nothing printed, its listener told once. The package has Bun deal with
      // it before those listeners are told, so that a report could still
      // leave, and decides once they have been told: handled, it is not
      // reported, and the program goes on as without the package.
      const job =
        `async function job(name) {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error(name + ' failed');\n` +
        `}\n`;
      const settles = `process.on('beforeExit', () => { console.log('out of work'); Promise.allSettled(jobs); });\n`;
      for (const script of [
        `const jobs = [];\n` + settles + setUp() + job + `jobs.push(job('the job'));\n`,
        setUp() + `const jobs = [];\n` + settles + job + `jobs.push(job('the job'));\n`,
        setUp() + `const jobs = [];\n` + settles.replace('process.on(', 'process.prependListener(') + job + `jobs.push(job('the job'));\n`,
        `let failing;\n` +
          `process.on('beforeExit', () => { console.log('out of work'); failing?.catch(() => {}); });\n` +
          setUp() +
          job +
          `failing = job('the job');\n`,
        // Handled after an await, which Bun, left to itself, runs only in a
        // program that has used process.nextTick (as this one has).
        setUp() +
          `process.nextTick(() => {});\n` +
          `let failing;\n` +
          `process.on('beforeExit', async () => { console.log('out of work'); await null; failing?.catch(() => {}); });\n` +
          job +
          `failing = job('the job');\n`,
        // Two in that callback, both handled there.
        setUp() + `const jobs = [];\n` + settles + job + `jobs.push(job('one'), job('two'));\n`,
      ]) {
        received = [];
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(0);
        expect(plain.stdout).toBe('out of work\n');
        expect(plain.stderr).toBe('');
        expect(result.code).toBe(0);
        expect(result.stdout).toBe(plain.stdout);
        expect(result.stderr).toBe('');
        expect(received).toEqual([]);
      }
    });

    it("prints only the rejections made in the program's last callback that the app's own listener for beforeExit leaves unhandled, as Bun does", async () => {
      for (const [handled, left] of [
        ['one', 'two'],
        ['two', 'one'],
      ]) {
        received = [];
        const script =
          setUp() +
          `async function job(name) {\n` +
          `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
          `  throw new Error(name + ' failed');\n` +
          `}\n` +
          `const one = job('one');\n` +
          `const two = job('two');\n` +
          `process.on('beforeExit', () => { console.log('out of work'); ${handled}.catch(() => {}); });\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('out of work\n');
        expect(plain.stderr).toContain(`${left} failed`);
        expect(plain.stderr).not.toContain(`${handled} failed`);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(plain.stdout);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        expect(messages()).toEqual([`${left} failed`]);
      }
    });

    it("lets what the app's own listener for beforeExit starts at the end run, and tells it again once that is done, as Bun does", async () => {
      // Bun tells such a listener again after work that it started. With the
      // package, the report is work too, and once it has left the program ends
      // as soon as it runs out of work, before the listener is told again
      // where it started nothing (see the tests above). Where what it started
      // outlasts the report, that runs to its end, and the listener is then
      // told again. (Bun, left to itself, cuts off a timer it started after a
      // crash, though it tells it again.)
      const fails =
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      const flushes =
        `let told = 0;\n` +
        `process.on('beforeExit', () => { told++; console.log('out of work ' + told); if (told === 1) setTimeout(() => console.log('flushed'), 300); });\n`;
      const script = setUp() + flushes + fails;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(plain.stdout).toBe('out of work 1\nout of work 2\n');
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('out of work 1\nflushed\nout of work 2\n');
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      noFrameOfOurs(result.stderr);
      expect(messages()).toEqual(['the job failed']);

      // The same where what it starts is a request of the app's own, which
      // makes no timer.
      received = [];
      const sends = flushes.replace(
        "setTimeout(() => console.log('flushed'), 300)",
        `fetch('${sinkUrl()}/slow/300', { method: 'POST', body: 'logs' }).then(() => console.log('flushed'))`,
      );
      const request = await run(setUp() + sends + fails);
      expect(request.code).toBe(1);
      expect(request.stdout).toBe('out of work 1\nflushed\nout of work 2\n');
      expect(messages()).toEqual(['the job failed']);

      // A rejection made in that work is a crash of its own, reported too.
      received = [];
      const flushFails =
        setUp() +
        `process.once('beforeExit', () => { console.log('out of work'); setTimeout(() => { Promise.reject(new Error('the flush failed')); }, 300); });\n` +
        fails;
      const failed = await run(flushFails);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toBe('out of work\n');
      expect(failed.stderr).toContain('the job failed');
      expect(failed.stderr).toContain('the flush failed');
      expect(messages()).toEqual(['the job failed', 'the flush failed']);

      // A program whose listener keeps it going once it has handled such a
      // rejection: told each time the event loop runs out of work, as without
      // the package. The last time, it starts nothing, and Bun, left to
      // itself, runs nothing it queued then (in a program that has not used
      // process.nextTick, as the package doesn't in finding out whether it
      // runs in a worker thread).
      received = [];
      const keepsGoing =
        setUp() +
        `async function job() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `const jobs = [job()];\n` +
        `let round = 0;\n` +
        `process.on('beforeExit', async () => {\n` +
        `  round++;\n` +
        `  console.log('round ' + round);\n` +
        `  if (round === 1) Promise.allSettled(jobs);\n` +
        `  if (round < 3) { setTimeout(() => {}, 300); return; }\n` +
        `  await null;\n` +
        `  console.log('after an await');\n` +
        `});\n`;
      const going = await run(keepsGoing);
      const goingPlain = await run(without(keepsGoing));
      expect(goingPlain.code).toBe(0);
      expect(goingPlain.stdout).toBe('round 1\nround 2\nround 3\n');
      expect(going.code).toBe(0);
      expect(going.stdout).toBe(goingPlain.stdout);
      expect(going.stderr).toBe('');
      expect(received).toEqual([]);
    });

    // A script that fails as it ends, the usual end of one (see above).
    const failsAtTheEnd =
      `async function main() {\n` +
      `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
      `  throw new Error('the job failed');\n` +
      `}\n` +
      `main();\n`;

    it("lets the app's own listener for beforeExit work through its steps, one each time it is told, when it handles a rejection made in the program's last callback, as Bun does", async () => {
      // A listener that starts one step of its work each time the event loop
      // runs out of it. Once the rejection is handled, Bun tells it again
      // after each step, and the program goes on until the steps are done:
      // steps that end at once (an immediate, a timer of 0 or 1 ms) included.
      for (const starts of [
        'setImmediate(done)',
        'setTimeout(done, 0)',
        'setTimeout(done, 1)',
        'setTimeout(done, 5)',
        'setTimeout(done, 100)',
        // A request of the app's own, which makes no timer.
        `fetch('${sinkUrl()}/slow/0', { method: 'POST', body: step }).then(done)`,
        `fetch('${sinkUrl()}/slow/100', { method: 'POST', body: step }).then(done)`,
      ]) {
        received = [];
        const script =
          setUp() +
          `async function job() {\n` +
          `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
          `  throw new Error('the job failed');\n` +
          `}\n` +
          `const jobs = [job()];\n` +
          `const steps = ['upload results', 'write the summary', 'clean up'];\n` +
          `let first = true;\n` +
          `process.on('beforeExit', () => {\n` +
          `  if (first) { first = false; Promise.allSettled(jobs); }\n` +
          `  const step = steps.shift();\n` +
          `  if (!step) return;\n` +
          `  console.log('start: ' + step);\n` +
          `  const done = () => console.log('done: ' + step);\n` +
          `  ${starts};\n` +
          `});\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(0);
        expect(plain.stdout).toBe(
          'start: upload results\ndone: upload results\nstart: write the summary\ndone: write the summary\nstart: clean up\ndone: clean up\n',
        );
        expect(result.code).toBe(0);
        expect(result.stdout).toBe(plain.stdout);
        expect(result.stderr).toBe('');
        expect(received).toEqual([]);
      }
    });

    it("ends with exit code 1 where, once the app's own listener for beforeExit has handled a rejection made in the program's last callback, the work it starts fails, as Bun does", async () => {
      // A crash of its own, in an immediate or a timer that the listener
      // started, of 0 ms or a little longer. (One thrown there is not
      // reported: see below.)
      for (const starts of ['setImmediate(fail)', 'setTimeout(fail, 0)', 'setTimeout(fail, 5)']) {
        received = [];
        const script =
          setUp() +
          `async function job() {\n` +
          `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
          `  throw new Error('the first job failed');\n` +
          `}\n` +
          `const jobs = [job()];\n` +
          `process.once('beforeExit', () => {\n` +
          `  console.log('out of work');\n` +
          `  Promise.allSettled(jobs);\n` +
          `  const fail = () => { Promise.reject(new Error('the upload failed')); };\n` +
          `  ${starts};\n` +
          `});\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('out of work\n');
        expect(plain.stderr).toContain('the upload failed');
        expect(plain.stderr).not.toContain('the first job failed');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(plain.stdout);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        expect(messages()).toEqual(['the upload failed']);

        // Its report waited for 2 seconds at most.
        received = [];
        answer.never = true;
        const unanswered = await run(script);
        answer.never = false;
        expect(unanswered.code).toBe(1);
        expect(printed(unanswered.stderr)).toBe(printed(plain.stderr));
        expect(messages()).toEqual(['the upload failed']);
        expect(unanswered.ms).toBeLessThan(6000);
      }
    });

    it('prints an exception thrown once Bun has run out of work, and ends the program, as Bun does, which tells no listener of it', async () => {
      // Once Bun has emitted beforeExit, it tells no listener for
      // uncaughtException of an exception, the app's own included: it prints
      // it and ends the program with exit code 1 (Bun 1.3). So the package is
      // not told of it either, and cannot report it (named in the README). A
      // rejection there is told, and reported (see above).
      for (const where of [
        `throw new Error('the upload failed')`,
        `setTimeout(() => { throw new Error('the upload failed'); }, 50)`,
      ]) {
        received = [];
        const script =
          setUp() +
          `process.on('uncaughtException', (error) => console.log('the app was told: ' + error.message));\n` +
          `process.once('beforeExit', () => { console.log('out of work'); ${where}; });\n` +
          `setTimeout(() => {}, 10);\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('out of work\n');
        expect(plain.stderr).toContain('the upload failed');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(plain.stdout);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        expect(received).toEqual([]);
      }
    });

    it("ends with exit code 1 over a rejection made in the program's last callback that the app's own listener for beforeExit handles only later, as Bun does", async () => {
      // Bun, left to itself, decides about such a rejection once it has told
      // those listeners: handled only by what they started, it is a crash.
      for (const later of ['setImmediate(() => failing.catch(() => {}))', 'setTimeout(() => failing.catch(() => {}), 0)']) {
        received = [];
        const script =
          setUp() +
          `let failing;\n` +
          `process.once('beforeExit', () => { console.log('out of work'); ${later}; });\n` +
          `async function job() {\n` +
          `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
          `  throw new Error('the job failed');\n` +
          `}\n` +
          `failing = job();\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('out of work\n');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(plain.stdout);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        expect(messages()).toEqual(['the job failed']);
      }
    });

    it("ends with exit code 1 where what the app's own listener for beforeExit starts after a crash at the end outlasts the report, and then ends the program with a code of its own", async () => {
      // Bun, left to itself, ends the program at the crash, and the flush
      // never runs. With the package it runs while the report leaves, and
      // whatever it ends the program with, the crash's code is kept: also
      // where it first adds a listener for 'exit' of its own (as a library
      // that adds one when it is first used does), which is told the code
      // given.
      for (const [ends, told] of [
        ['process.exit(0)', ''],
        ['process.exit(3)', ''],
        ['process.exitCode = 0', ''],
        [`process.on('exit', (code) => console.log('cleanup, told ' + code)); process.exit(0)`, 'cleanup, told 0\n'],
        [`process.once('exit', (code) => console.log('cleanup, told ' + code)); process.exit(0)`, 'cleanup, told 0\n'],
        [`process.on('exit', (code) => console.log('cleanup, told ' + code)); process.exit(3)`, 'cleanup, told 3\n'],
      ] as const) {
        received = [];
        const script =
          setUp() +
          `process.once('beforeExit', () => {\n` +
          `  console.log('flushing');\n` +
          `  setTimeout(() => { console.log('flushed'); ${ends}; }, 400);\n` +
          `});\n` +
          failsAtTheEnd;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('flushing\n');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(`flushing\nflushed\n${told}`);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        expect(messages()).toEqual(['the job failed']);
      }
    });

    it("does not send the report of a crash again once it has stopped waiting for it, though the program runs on", async () => {
      // The server took it in and answers late. The package stops waiting for
      // it after 2 seconds; the program, which the app's own listener for
      // beforeExit keeps going, outlasts the minute after which a report that
      // got no answer is tried again. It was sent a second time.
      answer.afterMs = 3000;
      const script =
        setUp() +
        `process.once('beforeExit', () => {\n` +
        `  console.log('out of work');\n` +
        `  process.on('unhandledRejection', (reason) => console.log('handed: ' + reason.message));\n` +
        `  setTimeout(() => console.log('done'), 63000);\n` +
        `});\n` +
        failsAtTheEnd;
      const result = await run(script, { limitMs: 80000 });

      expect(result.code).toBe(0);
      expect(result.stdout).toBe('out of work\nhanded: the job failed\ndone\n');
      expect(messages()).toEqual(['the job failed']);
    }, 120000);

    it("ends a crashed program once the app's own listener for beforeExit, which starts work each time it is told, has been told twice, as Bun does", async () => {
      // The work a timer, or a request of the app's own (a flush), which
      // makes no timer.
      for (const starts of ['setTimeout(() => {}, 400)', `fetch('${sinkUrl()}/slow/400', { method: 'POST', body: 'logs' })`]) {
        received = [];
        const script =
          setUp() +
          `let told = 0;\n` +
          `process.on('beforeExit', () => { told++; console.log('told ' + told); if (told < 6) ${starts}; });\n` +
          failsAtTheEnd;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('told 1\ntold 2\n');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe(plain.stdout);
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        expect(messages()).toEqual(['the job failed']);
      }
    });

    it("ends a crashed program 2 seconds after a crash at the end, where what the app's own listener for beforeExit starts would keep it going", async () => {
      // Bun, left to itself, ends the program at the crash. With the package
      // it runs on while the report leaves, and no longer than a crash waits
      // for that.
      const script =
        setUp() +
        `process.once('beforeExit', () => { console.log('serving'); setInterval(() => {}, 100); });\n` +
        failsAtTheEnd;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(plain.stdout).toBe('serving\n');
      expect(result.code).toBe(1);
      expect(result.stdout).toBe(plain.stdout);
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      expect(messages()).toEqual(['the job failed']);
      expect(result.ms).toBeGreaterThanOrEqual(1900);
      expect(result.ms).toBeLessThan(6000);
    });

    it("stops waiting after 2 seconds for the report of a rejection made in the program's last callback that gets no answer", async () => {
      // Without an answer, the request would keep the program going for ten
      // seconds, and then it would be told again.
      answer.never = true;
      const script = setUp() + `process.on('beforeExit', () => console.log('out of work'));\n` + failsAtTheEnd;
      const result = await run(script);

      expect(result.code).toBe(1);
      expect(result.stdout).toBe('out of work\n');
      expect(result.stderr).toContain('error: the job failed');
      expect(messages()).toEqual(['the job failed']);
      expect(result.ms).toBeGreaterThanOrEqual(1900);
      expect(result.ms).toBeLessThan(6000);

      // Handed to a listener for rejections that the app's own listener for
      // beforeExit adds (see below), the program goes on as without the
      // package, and its request does not keep it going.
      received = [];
      const handed =
        setUp() +
        `process.once('beforeExit', () => {\n` +
        `  console.log('out of work');\n` +
        `  process.on('unhandledRejection', (reason) => console.log('handed: ' + reason.message));\n` +
        `});\n` +
        failsAtTheEnd;
      const went = await run(handed);
      const wentPlain = await run(without(handed));
      expect(wentPlain.code).toBe(0);
      expect(went.code).toBe(0);
      expect(went.stdout).toBe(wentPlain.stdout);
      expect(went.stderr).toBe('');
      expect(messages()).toEqual(['the job failed']);
      expect(went.ms).toBeGreaterThanOrEqual(1900);
      expect(went.ms).toBeLessThan(6000);
    });

    it("hands a rejection made in the program's last callback to a listener for rejections that the app's own listener for beforeExit adds, as Bun does", async () => {
      // Bun deals with such a rejection once it has told the listeners for
      // beforeExit, and so tells one that came meanwhile.
      const fails =
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      const adds = `() => { console.log('out of work'); process.on('unhandledRejection', (reason) => console.log('the app saw: ' + reason.message)); }`;
      for (const listens of [`process.on('beforeExit', ${adds});\n`, `process.once('beforeExit', ${adds});\n`]) {
        received = [];
        const script = setUp() + listens + fails;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(0);
        expect(plain.stdout).toBe('out of work\nthe app saw: the job failed\n');
        expect(plain.stderr).toBe('');
        expect(result.code).toBe(0);
        expect(result.stdout).toBe(plain.stdout);
        expect(result.stderr).toBe('');
        expect(messages()).toEqual(['the job failed']);
      }
    });

    it("ends with exit code 1 over a rejection made in the program's last callback where a test runner has replaced process.exit", async () => {
      // As Bun does, whatever process.exit is: one that does nothing, or one
      // that throws (as Vitest's does). The package ends such a process with
      // process.exit as it was when the package started.
      const fails =
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      for (const replaced of [
        `process.exit = (code) => { console.log('exit called ' + code); };\n`,
        `process.exit = (code) => { throw new Error('process.exit unexpectedly called with "' + code + '"'); };\n`,
      ]) {
        received = [];
        const script = setUp() + replaced + fails;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(1);
        expect(plain.stdout).toBe('');
        expect(result.code).toBe(1);
        expect(result.stdout).toBe('');
        expect(printed(result.stderr)).toBe(printed(plain.stderr));
        expect(messages()).toEqual(['the job failed']);
      }

      // And a crash in the middle of a program that ends itself while the
      // report leaves, through a process.exit that calls the real one later.
      received = [];
      answer.afterMs = 300;
      const midway =
        setUp() +
        `const real = process.exit.bind(process);\n` +
        `process.exit = (code) => { setTimeout(() => real(code), 5); };\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the job failed'); }, 10);\n` +
        `setTimeout(() => process.exit(0), 100);\n`;
      const ended = await run(midway);
      const endedPlain = await run(without(midway));
      expect(endedPlain.code).toBe(1);
      expect(ended.code).toBe(1);
      expect(printed(ended.stderr)).toBe(printed(endedPlain.stderr));
      expect(messages()).toEqual(['the job failed']);
    });

    it("still reports a rejection made in the program's last callback where a framework takes every listener for beforeExit away and puts back its own", async () => {
      // Bun never says that a listener was taken away by removeAllListeners:
      // the package's own goes back in front when the framework's is added.
      const script =
        setUp() +
        `process.removeAllListeners('beforeExit');\n` +
        `process.on('beforeExit', () => console.log('the framework was told'));\n` +
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n` +
        `main();\n`;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(plain.stdout).toBe('the framework was told\n');
      expect(result.code).toBe(1);
      expect(result.stdout).toBe(plain.stdout);
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      expect(messages()).toEqual(['the job failed']);
    });

    it("leaves a rejection made in the program's last callback to the app's own listener, and starts nothing for it", async () => {
      // Bun calls the app's listener only once nothing is left to run, and
      // then ends the process: what the listener starts never runs, and the
      // rejection is not reported (named in the README).
      const fails =
        `async function main() {\n` +
        `  await new Promise((resolve) => setTimeout(resolve, 10));\n` +
        `  throw new Error('the job failed');\n` +
        `}\n`;
      for (const listener of [
        `process.on('unhandledRejection', (reason) => { console.log('the app saw: ' + reason.message); setTimeout(() => console.log('a timer it started'), 0); });`,
        `process.on('unhandledRejection', async (reason) => { console.log('the app saw: ' + reason.message); await null; process.exit(3); });`,
      ]) {
        received = [];
        const script = setUp() + `${listener}\n${fails}main();\n`;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(0);
        expect(plain.stdout).toBe('the app saw: the job failed\n');
        expect(result.code).toBe(0);
        expect(result.stdout).toBe(plain.stdout);
        expect(received).toEqual([]);
      }
    });

    it('does nothing out of turn when a library emits beforeExit by hand', async () => {
      // Only Bun, when nothing is left to run, has the package deal with the
      // rejections it left waiting. Emitted by hand in the middle of a turn,
      // the event runs no microtask early, and a crash in the rest of that
      // turn is a crash in a turn like any other.
      for (const [program, code, out] of [
        [
          `let state = 'before';\n` +
            `setTimeout(() => {\n` +
            `  Promise.resolve().then(() => console.log('the microtask saw ' + state));\n` +
            `  process.emit('beforeExit', 0);\n` +
            `  state = 'after';\n` +
            `}, 10);\n`,
          0,
          'the microtask saw after\n',
        ],
        [
          `setInterval(() => {}, 60000);\n` +
            `setTimeout(() => { process.emit('beforeExit', 0); throw new Error('crashed'); }, 10);\n` +
            `setTimeout(() => process.exit(3), 10);\n`,
          3,
          '',
        ],
      ] as const) {
        const script = setUp() + program;
        const result = await run(script);
        const plain = await run(without(script));

        expect(plain.code).toBe(code);
        expect(plain.stdout).toBe(out);
        expect(result.code).toBe(code);
        expect(result.stdout).toBe(out);
      }
    });

    it("ends with exit code 1 where Bun's microtasks cannot be drained, though the report cannot leave", async () => {
      // Where Bun hands out no way to drain them (bun:jsc), it ends the
      // process as soon as it has told the package of the rejection.
      const script =
        `import { init } from ${JSON.stringify(core)};\n` +
        `const builtin = process.getBuiltinModule;\n` +
        `process.getBuiltinModule = (id) => (id === 'bun:jsc' ? {} : builtin.call(process, id));\n` +
        `init('test-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
        '\n'.repeat(6) +
        `setTimeout(() => { Promise.reject(new Error('the last thing failed')); }, 10);\n`;
      const result = await run(script);

      expect(result.code).toBe(1);
      expect(result.stderr).toContain('error: the last thing failed');
      noFrameOfOurs(result.stderr);
    });

    it('reports a crash in a worker thread, which ends as it does without the package', async () => {
      const worker =
        `import { Worker } from 'node:worker_threads';\n` +
        `const code = ${JSON.stringify(
          `${setUp()}setTimeout(() => { throw new Error('the worker failed'); }, 10);\n`,
        )};\n` +
        `const worker = new Worker(code, { eval: true });\n` +
        `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;
      const result = await run(worker);
      const plain = await run(worker.replace(JSON.stringify(setUp()).slice(1, -1), ''));

      expect(plain.stdout).toBe('the parent heard: the worker failed\nthe worker ended with 1\n');
      expect(result.stdout).toBe(plain.stdout);
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['the worker failed']);
      expect(received[0].body.meta.runtime).toBe('bun');
    });

    it('reports a crash in a worker thread that ends itself while the report leaves, which then ends with exit code 1, as Bun ends it without the package', async () => {
      // Bun, left to itself, ends the worker at once, with exit code 1, and
      // tells its parent; the worker's own listener for 'exit' is told 1.
      // With the package the worker runs on while the report leaves. If it
      // ends itself then, later or in the crash's own turn, it ends with exit
      // code 1, and the error is printed. Its listener for 'exit' is told the
      // code it gave, as in the main thread, and its parent hears no 'error'.
      // Also where signal-exit puts its own process.reallyExit in front once
      // the report has left, and the worker ends itself with a process.exit
      // taken before the package was set up: neither passes through the
      // package's (see below). The package puts its own back in front as it
      // asks for exit code 1. (The worker ended with exit code 0.)
      answer.afterMs = 1500;
      for (const ends of [
        `setTimeout(() => process.exit(0), 300);\n`,
        `setTimeout(() => process.exit(5), 10);\n`,
        `import { exit } from 'node:process';\nimport onExit from ${signalExit};\n` +
          `setTimeout(() => { onExit(() => {}); exit(0); }, 300);\n`,
      ]) {
        const body =
          `process.on('exit', (code) => console.log('the worker was told ' + code));\n` +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw new Error('the worker failed'); }, 10);\n` +
          ends;
        const worker = (code: string) =>
          `import { Worker } from 'node:worker_threads';\n` +
          `const worker = new Worker(${JSON.stringify(code)}, { eval: true });\n` +
          `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
          `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;
        received = [];
        const result = await run(worker(setUp() + body));
        const plain = await run(worker(body));

        expect(plain.stdout).toBe('the worker was told 1\nthe parent heard: the worker failed\nthe worker ended with 1\n');
        expect(result.stdout).toBe(`the worker was told ${ends.includes('300') ? 0 : 5}\nthe worker ended with 1\n`);
        expect(result.stderr).toContain('error: the worker failed');
        expect(result.code).toBe(0);
        if (ends.includes('300')) expect(messages()).toEqual(['the worker failed']);
        // At once: the report is not waited for.
        expect(result.ms).toBeLessThan(1400);
      }
    });

    const inAWorker = (code: string) =>
      `import { Worker } from 'node:worker_threads';\n` +
      `const worker = new Worker(${JSON.stringify(code)}, { eval: true });\n` +
      `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
      `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;

    it("reports a rejection made in a worker thread's last callback, which Bun drops, and the worker ends as without the package", async () => {
      // Bun, left to itself, does nothing with such a rejection in a worker:
      // the worker ends with exit code 0 and its parent hears nothing. With
      // the package it is reported, and then dropped as Bun drops it.
      const worker =
        `import { Worker } from 'node:worker_threads';\n` +
        `const code = ${JSON.stringify(
          `${setUp()}async function main() {\n  await new Promise((resolve) => setTimeout(resolve, 10));\n  throw new Error('the job failed');\n}\nmain();\n`,
        )};\n` +
        `const worker = new Worker(code, { eval: true });\n` +
        `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;
      const result = await run(worker);
      const plain = await run(worker.replace(JSON.stringify(setUp()).slice(1, -1), ''));

      expect(plain.stdout).toBe('the worker ended with 0\n');
      expect(plain.code).toBe(0);
      expect(result.stdout).toBe(plain.stdout);
      expect(result.stderr).toBe(plain.stderr);
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['the job failed']);
    });

    it("ends a worker thread that its parent ends with terminate() while the report of a rejection made in its last callback leaves, once the report is answered, and also where it gets no answer", async () => {
      // Bun, left to itself, drops such a rejection, and the worker ends at
      // once. Once its parent has called terminate(), Bun 1.3 runs none of
      // the worker's code (its timers included), and does not end it while a
      // request is open. The worker ends once the report is answered, with
      // exit code 0, the rejection dropped and printed by nothing; without an
      // answer, 10 seconds after the report left. (It never ended: the
      // package's own timers gave the request up. Then, where the answer came
      // within 2 seconds, it ended 2 seconds after the rejection: the timer
      // that stops the package waiting for the report kept it going.)
      const body =
        `async function main() {\n  await new Promise((resolve) => setTimeout(resolve, 10));\n  throw new Error('the job failed');\n}\nmain();\n`;
      const parent = (code: string) =>
        `${inAWorker(code)}setTimeout(() => worker.terminate(), 300);\n`;
      for (const never of [false, true]) {
        received = [];
        answer.afterMs = 1000;
        answer.never = never;
        const result = await run(parent(setUp() + body), { limitMs: 20000 });
        const plain = await run(parent(body));
        answer.never = false;

        expect(plain.stdout).toBe('the worker ended with 0\n');
        expect(result.stdout).toBe(plain.stdout);
        expect(result.stderr).toBe(plain.stderr);
        expect(result.code).toBe(0);
        expect(messages()).toEqual(['the job failed']);
        if (never) expect(result.ms).toBeLessThan(12500);
        else {
          // From the report's arrival to the end of the program: the answer,
          // a second later, and not the 2 seconds after the rejection.
          const waited = result.endedAt - received[0].at;
          expect(waited).toBeGreaterThanOrEqual(900);
          expect(waited).toBeLessThan(1700);
        }
      }
    }, 60000);

    it("ends a worker thread 2 seconds after a rejection made in its last callback whose report gets no answer", async () => {
      // An open request of the package's would keep the worker going until it
      // was answered: in a worker that has run out of work once, Bun does not
      // end it while anything is still open.
      answer.never = true;
      const worker =
        `import { Worker } from 'node:worker_threads';\n` +
        `const code = ${JSON.stringify(`${setUp()}${failsAtTheEnd}`)};\n` +
        `const worker = new Worker(code, { eval: true });\n` +
        `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;
      const result = await run(worker);

      expect(result.stdout).toBe('the worker ended with 0\n');
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['the job failed']);
      expect(result.ms).toBeGreaterThanOrEqual(1900);
      expect(result.ms).toBeLessThan(6000);
    });

    it("leaves a rejection made in a worker thread's last callback to Bun where the app's own listener for beforeExit ends the worker, as Bun drops it", async () => {
      // Bun, left to itself, drops such a rejection where the app's own
      // listener for 'beforeExit' starts no work: the worker ends as that
      // listener ends it (code after an `await` there never runs), and its
      // parent hears nothing. The package leaves it so (named in the README):
      // in a worker thread it does not listen for 'beforeExit' while the app
      // does, as Bun then tells the app's listener again and again (see the
      // tests below).
      const worker = (code: string) =>
        `import { Worker } from 'node:worker_threads';\n` +
        `const worker = new Worker(${JSON.stringify(code)}, { eval: true });\n` +
        `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;
      const cases = [
        [`await null; process.exit(5);`, 0],
        [`failing.catch(() => {}); await null; process.exit(5);`, 0],
        [`await null; failing.catch(() => {}); process.exit(5);`, 0],
        [`process.exit(5);`, 5],
        [`failing.catch(() => {}); process.exit(5);`, 5],
      ] as const;
      // Also where the server would never answer: no request of the
      // package's is left open to keep the worker going.
      for (const [[handles, plainCode], never] of cases.flatMap((each) => [[each, false], [each, true]] as const)) {
        received = [];
        answer.never = never;
        const body =
          `let failing;\n` +
          `process.on('beforeExit', async () => { console.log('out of work'); ${handles} });\n` +
          `async function main() {\n  await new Promise((resolve) => setTimeout(resolve, 10));\n  throw new Error('the job failed');\n}\n` +
          `failing = main();\n`;
        const result = await run(worker(setUp() + body));
        const plain = await run(worker(body));

        answer.never = false;

        expect(plain.stdout).toBe(`out of work\nthe worker ended with ${plainCode}\n`);
        expect(result.stdout).toBe(plain.stdout);
        expect(result.stderr).toBe(plain.stderr);
        expect(result.code).toBe(0);
        expect(received).toEqual([]);
        expect(result.ms).toBeLessThan(1500);
      }
    });

    it("reports a rejection made in a worker thread's last callback where the app's own listener for beforeExit starts work, and the worker ends as without the package", async () => {
      // Bun, left to itself, deals with such a rejection once it has told
      // that listener, where it started work: it tells the worker's parent,
      // and ends the worker without waiting for that work. So it does with
      // the package, which reports it.
      const body =
        `process.on('beforeExit', () => { console.log('out of work'); setTimeout(() => console.log('work done'), 300); });\n` +
        `async function main() {\n  await new Promise((resolve) => setTimeout(resolve, 10));\n  throw new Error('the job failed');\n}\n` +
        `main();\n`;
      const result = await run(inAWorker(setUp() + body));
      const plain = await run(inAWorker(body));

      expect(plain.stdout).toBe('out of work\nthe parent heard: the job failed\nthe worker ended with 0\n');
      expect(result.stdout).toBe(plain.stdout);
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['the job failed']);
    });

    it("ends a worker thread whose own listener for beforeExit flushes and then ends it, as Bun ends it without the package", async () => {
      // "Flush, then exit", in a worker where nothing failed. Once a worker
      // has ended itself from what such a listener started, Bun 1.3 tells the
      // listeners for 'beforeExit' again, and leaves out the first of them.
      // With one of the package's in front of the app's, the app's was told
      // again and again (with an immediate, a busy loop), and the worker never
      // ended. (This one stops after a few times, and the test then fails.)
      for (const flush of [
        `await new Promise((resolve) => setTimeout(resolve, 20));`,
        `await new Promise((resolve) => setImmediate(resolve));`,
        `await fetch('${sinkUrl()}/flush', { method: 'POST', body: JSON.stringify({ message: 'flushed' }) });`,
      ]) {
        received = [];
        const body =
          `let told = 0;\n` +
          `process.on('beforeExit', async () => {\n` +
          `  told++;\n` +
          `  console.log('flushing');\n` +
          `  if (told > 3) return;\n` +
          `  ${flush}\n` +
          `  process.exit(7);\n` +
          `});\n` +
          `setTimeout(() => {}, 10);\n`;
        const result = await run(inAWorker(setUp() + body));
        const plain = await run(inAWorker(body));

        expect(plain.stdout).toBe('flushing\nthe worker ended with 7\n');
        expect(result.stdout).toBe(plain.stdout);
        expect(result.code).toBe(0);
        expect(result.ms).toBeLessThan(3000);
      }
    });

    it("ends a worker thread at once where the app's own listener for beforeExit logs and then ends it, whether or not the server answers", async () => {
      // Bun 1.3 does not end a worker that has ended itself once it ran out of
      // work while a request is open, runs none of its timers then, and once
      // the request is answered tells its listeners for 'beforeExit' again.
      // One that logged and then ended the worker was told 121 times, and its
      // line sent 120 times; with a server that never answered, the worker
      // never ended. The package gives its requests up as the worker ends
      // itself, and starts none after: a line arrives if it had left by then,
      // as on Node. Where the listener ends the worker in the callback that
      // logged, Bun tells it once more all the same (named in the README).
      for (const never of [false, true]) {
        for (const [ends, told] of [
          [`process.exit(5);`, 2],
          [`await new Promise((resolve) => setTimeout(resolve, 300)); process.exit(5);`, 1],
        ] as const) {
          received = [];
          answer.never = never;
          const body =
            `let told = 0;\n` +
            `process.on('beforeExit', async () => {\n` +
            `  told++;\n` +
            `  console.log('out of work');\n` +
            `  if (told > 3) return;\n` +
            `  log('the worker is done');\n` +
            `  ${ends}\n` +
            `});\n` +
            `setTimeout(() => {}, 10);\n`;
          const result = await run(inAWorker(setUp() + body));
          const plain = await run(inAWorker(`const log = () => {};\n${body}`));
          answer.never = false;

          expect(plain.stdout).toBe('out of work\nthe worker ended with 5\n');
          expect(result.stdout).toBe(`${'out of work\n'.repeat(told)}the worker ended with 5\n`);
          expect(result.code).toBe(0);
          expect(result.ms).toBeLessThan(1500);
          // The worker did not wait for the answer: what it sent may still be
          // on its way in here.
          await new Promise((resolve) => setTimeout(resolve, 300));
          if (told === 1) expect(messages()).toEqual(['the worker is done']);
          else expect(messages().length).toBeLessThanOrEqual(1);
        }
      }
    });

    it("ends a worker thread at once where the app's own listener for beforeExit logs and then ends it with a process.exit taken before the package was set up", async () => {
      // An app, or a library it loads, may hold process.exit from before
      // init(): imported from 'node:process', taken out of process, or bound
      // to it. Bun ends a worker through process.reallyExit whichever is
      // called, and that is where the package learns that the worker is
      // ending. (A process.exit of the package's own was passed by: the
      // listener was told again each time its line was answered, and the
      // worker never ended where the server never answered.)
      for (const never of [false, true]) {
        for (const held of [
          `import { exit } from 'node:process';\n`,
          `const { exit } = process;\n`,
          `const exit = process.exit.bind(process);\n`,
        ]) {
          received = [];
          answer.never = never;
          const body =
            `let told = 0;\n` +
            `process.on('beforeExit', () => {\n` +
            `  told++;\n` +
            `  console.log('out of work');\n` +
            `  if (told > 3) return;\n` +
            `  log('the worker is done');\n` +
            `  exit(5);\n` +
            `});\n` +
            `setTimeout(() => {}, 10);\n`;
          // In front of the package's import and init(): imports are taken
          // first, and the rest runs in order.
          const result = await run(inAWorker(held + setUp() + body));
          const plain = await run(inAWorker(`${held}const log = () => {};\n${body}`));
          answer.never = false;

          expect(plain.stdout).toBe('out of work\nthe worker ended with 5\n');
          // Told once more, as where process.exit is called (see above).
          expect(result.stdout).toBe('out of work\nout of work\nthe worker ended with 5\n');
          expect(result.code).toBe(0);
          expect(result.ms).toBeLessThan(1500);
          await new Promise((resolve) => setTimeout(resolve, 300));
          expect(messages().length).toBeLessThanOrEqual(1);
        }
      }
    });

    it("goes on sending from a worker thread whose process.exit, put in place before the package was set up, does not end it, as a test runner's does not", async () => {
      // A test runner puts in place a process.exit that throws, or does
      // nothing, so that a test that calls it does not end the run. The
      // worker goes on, and so does what it logs, and what crashes after.
      // (The package took such a call for the end of the worker, and sent
      // nothing more from it.)
      for (const stub of [
        `process.exit = (code) => { throw new Error('process.exit was called with ' + code); };\n`,
        `process.exit = () => {};\n`,
      ]) {
        received = [];
        const body =
          `try { process.exit(1); } catch (error) { console.log('caught: ' + error.message); }\n` +
          `setTimeout(() => log('logged after the exit'), 50);\n` +
          `setTimeout(() => { throw new Error('crashed after the exit'); }, 300);\n`;
        const result = await run(inAWorker(stub + setUp() + body));
        const plain = await run(inAWorker(`${stub}const log = () => {};\n${body}`));

        expect(plain.stdout).toMatch(/the parent heard: crashed after the exit\nthe worker ended with 1\n$/);
        expect(result.stdout).toBe(plain.stdout);
        expect(result.code).toBe(0);
        expect(messages()).toEqual(['logged after the exit', 'crashed after the exit']);
      }
    });

    it('ends a worker thread at once where a second copy of the package logs as it ends, whether or not the server answers', async () => {
      // Each copy of the package gives up its own requests as the worker
      // ends itself (see above).
      const copy = path.join(dir, 'worker-copy');
      cpSync(dist, path.join(copy, 'dist'), { recursive: true });
      const second = pathToFileURL(path.join(copy, 'dist/node/index.js')).href;
      const listen =
        `let told = 0;\n` +
        `process.on('beforeExit', () => {\n` +
        `  told++;\n` +
        `  console.log('out of work');\n` +
        `  if (told > 3) return;\n` +
        `  other.log('the worker is done');\n` +
        `  process.exit(5);\n` +
        `});\n` +
        `setTimeout(() => {}, 10);\n`;
      for (const never of [false, true]) {
        received = [];
        answer.never = never;
        const result = await run(
          inAWorker(
            setUp() +
              `const other = await import(${JSON.stringify(second)});\n` +
              `other.init('another-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
              listen,
          ),
        );
        const plain = await run(inAWorker(`const other = { log: () => {} };\n${listen}`));
        answer.never = false;

        expect(plain.stdout).toBe('out of work\nthe worker ended with 5\n');
        expect(result.stdout).toBe('out of work\nout of work\nthe worker ended with 5\n');
        expect(result.code).toBe(0);
        expect(result.ms).toBeLessThan(1500);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(messages().length).toBeLessThanOrEqual(1);
      }
    });

    it("ends a worker thread at once where the app's own listener for beforeExit ends it while the report of a rejection made in its last callback is on its way, and prints the rejection", async () => {
      // Bun, left to itself, ends the worker over the rejection once that
      // listener has started work, and tells its parent. With the package the
      // worker runs on while the report leaves, and here the listener ends it
      // first. Bun 1.3 does not end a worker that ends itself there while a
      // request is open: it waits for the answer, and then tells the
      // listener again, and again each time it ends the worker (without the
      // package too, where the request is the app's). So the report is given
      // up, unless it has been answered (named in the README), and the worker
      // ends at once, with exit code 1 and the rejection printed, as where it
      // ends itself while any crash is reported.
      for (const never of [false, true]) {
        for (const ends of [
          `await new Promise((resolve) => setImmediate(resolve)); process.exit(0);`,
          `setImmediate(() => process.exit(0));`,
        ]) {
          received = [];
          answer.afterMs = 300;
          answer.never = never;
          const body =
            `let told = 0;\n` +
            `process.on('beforeExit', async () => { if (++told > 30) return; console.log('out of work'); ${ends} });\n` +
            `async function main() {\n  await new Promise((resolve) => setTimeout(resolve, 10));\n  throw new Error('the job failed');\n}\n` +
            `main();\n`;
          const result = await run(inAWorker(setUp() + body));
          const plain = await run(inAWorker(body));
          answer.never = false;

          expect(plain.stdout).toBe('out of work\nthe parent heard: the job failed\nthe worker ended with 0\n');
          expect(result.stdout).toBe('out of work\nthe worker ended with 1\n');
          expect(result.stderr.match(/error: the job failed/g)).toHaveLength(1);
          expect(result.code).toBe(0);
          expect(result.ms).toBeLessThan(1500);
          expect(received.length).toBeLessThanOrEqual(1);
        }
      }
    });

    it('ends a worker thread at once where a library that took process.reallyExit before the package was set up puts its own in front after, as signal-exit does', async () => {
      // signal-exit's process.reallyExit passed the package's by, and the
      // worker was told again each time its line was answered, as where the
      // package does nothing (see above), and never ended where the server
      // never answered. The package puts its own back in front as
      // process.exit() is called, and as a request of the package's starts:
      // for a process.exit taken before it was set up, which does not pass
      // through the package's. Where signal-exit is loaded once the package
      // is set up (an import() in a function, as an app loads execa where it
      // needs it), what it takes is the package's, which it then calls.
      for (const never of [false, true]) {
        for (const [held, putInFront, ends] of [
          ['', 'at the start', 'process.exit(5);'],
          ['', 'after the line', 'process.exit(5);'],
          [`import { exit } from 'node:process';\n`, 'at the start', 'exit(5);'],
          ['', 'loaded later', 'process.exit(5);'],
        ] as const) {
          received = [];
          answer.never = never;
          const body =
            (putInFront === 'at the start' ? `onExit(() => {});\n` : '') +
            (putInFront === 'loaded later'
              ? `const { default: later } = await import(${signalExit});\nlater(() => {});\n`
              : '') +
            `let told = 0;\n` +
            `process.on('beforeExit', () => {\n` +
            `  told++;\n` +
            `  console.log('out of work');\n` +
            `  if (told > 3) return;\n` +
            `  log('the worker is done');\n` +
            (putInFront === 'after the line' ? `  onExit(() => {});\n` : '') +
            `  ${ends}\n` +
            `});\n` +
            `setTimeout(() => {}, 10);\n`;
          const library = putInFront === 'loaded later' ? '' : `${held}import onExit from ${signalExit};\n`;
          const result = await run(inAWorker(library + setUp() + body));
          const plain = await run(inAWorker(`${library}const log = () => {};\n${body}`));
          answer.never = false;

          expect(plain.stdout).toBe('out of work\nthe worker ended with 5\n');
          // Told once more, as where nothing is in front (see above).
          expect(result.stdout).toBe('out of work\nout of work\nthe worker ended with 5\n');
          expect(result.code).toBe(0);
          expect(result.ms).toBeLessThan(1500);
          await new Promise((resolve) => setTimeout(resolve, 300));
          expect(messages().length).toBeLessThanOrEqual(1);
        }
      }
    });

    it('reports a crash in a worker thread that ends itself while the report leaves after another thread has ended, which then ends with exit code 1 and tells its listeners for exit, as Bun does not', async () => {
      // Bun 1.3 tells the listeners for 'exit' only in the first thread of a
      // process to end. In any later one, the package tells them as the
      // thread ends itself, with the code it gave, as in the first, and ends
      // it with exit code 1 and the error printed, also where signal-exit
      // has put its own process.reallyExit in front. (The listener was told
      // nothing, and where signal-exit was in front, the worker ended with
      // exit code 0 and the error unprinted.)
      answer.afterMs = 1500;
      for (const library of ['', `import onExit from ${signalExit};\n`]) {
        received = [];
        const body =
          (library ? `onExit(() => {});\n` : '') +
          `process.on('exit', (code) => console.log('the worker was told ' + code));\n` +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw new Error('the worker failed'); }, 10);\n` +
          `setTimeout(() => process.exit(0), 300);\n`;
        const second = (code: string) =>
          `import { Worker } from 'node:worker_threads';\n` +
          `await new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n` +
          `const worker = new Worker(${JSON.stringify(code)}, { eval: true });\n` +
          `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
          `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;
        const result = await run(second(library + setUp() + body));
        const plain = await run(second(library + body));

        expect(plain.stdout).toBe('the parent heard: the worker failed\nthe worker ended with 1\n');
        expect(result.stdout).toBe('the worker was told 0\nthe worker ended with 1\n');
        expect(result.stderr.match(/error: the worker failed/g)).toHaveLength(1);
        expect(result.code).toBe(0);
        expect(messages()).toEqual(['the worker failed']);
        expect(result.ms).toBeLessThan(1400);
      }
    });

    it("prints what a listener for exit throws in a worker thread that ends itself after another thread has ended, and tells the next, where Bun 1.3 would end the whole process over it", async () => {
      // In such a thread the package tells the listeners for 'exit' in Bun's
      // place (above). In a worker thread where nothing listens for
      // 'uncaughtException', Bun 1.3 kills the whole process over an error
      // thrown as the worker ends (SIGTRAP, nothing printed), as it does where
      // it tells them itself, in the first thread to end. The package takes
      // what one throws, prints it, and tells the next, as Bun's process.emit
      // does in the main thread. (The whole process was killed with SIGTRAP.)
      const body =
        `process.on('exit', (code) => { console.log('the worker was told ' + code); throw new Error('the listener failed'); });\n` +
        `process.on('exit', (code) => console.log('the next listener was told ' + code));\n` +
        `setTimeout(() => process.exit(0), 10);\n`;
      const second = (code: string) =>
        `import { Worker } from 'node:worker_threads';\n` +
        `await new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n` +
        `const worker = new Worker(${JSON.stringify(code)}, { eval: true });\n` +
        `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => { console.log('the worker ended with ' + code); setTimeout(() => console.log('the main thread goes on'), 10); });\n`;
      const result = await run(second(setUp() + body));
      const plain = await run(second(body));

      expect(plain.stdout).toBe('the worker ended with 0\nthe main thread goes on\n');
      expect(result.stdout).toBe(
        'the worker was told 0\nthe next listener was told 0\nthe worker ended with 0\nthe main thread goes on\n',
      );
      expect(result.stderr.match(/error: the listener failed/g)).toHaveLength(1);
      expect(result.code).toBe(0);
    });

    it('reports a crash in the main thread that ends itself while the report leaves after a worker thread with the package has ended, which then ends with exit code 1, as Bun ends it without the package', async () => {
      // A worker thread with the package set up listens for events of the
      // process. Bun 1.3 then tells its listeners for 'exit' as it ends (here,
      // as it runs out of work), and never again those of another thread, the
      // main thread's included (without the package too, where the worker's
      // own code listens). The package tells them where the main thread ends
      // itself, and ends it with exit code 1 where it holds a crash. (Nothing
      // was told, and the main thread ended with the code it gave, the error
      // unprinted.)
      answer.afterMs = 1500;
      const program = (setUpHere: string) =>
        `import { Worker } from 'node:worker_threads';\n` +
        setUpHere +
        `process.on('exit', (code) => console.log('the main thread was told ' + code));\n` +
        `await new Promise((resolve) => new Worker(${JSON.stringify(setUpHere)}, { eval: true }).on('exit', resolve));\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the main thread failed'); }, 10);\n` +
        `setTimeout(() => process.exit(0), 300);\n`;
      const result = await run(program(setUp()));
      const plain = await run(program(`const log = () => {};\n`));

      expect(plain.stdout).toBe('the main thread was told 1\n');
      expect(plain.code).toBe(1);
      expect(result.stdout).toBe('the main thread was told 0\n');
      expect(result.stderr.match(/error: the main thread failed/g)).toHaveLength(1);
      expect(result.code).toBe(1);
      expect(messages()).toEqual(['the main thread failed']);
      // At once: the report is not waited for.
      expect(result.ms).toBeLessThan(1400);

      // A listener that throws is printed, the others are still told, and the
      // main thread ends with the code it gave, as where Bun tells them. Here
      // the main thread sends nothing, and ends with a process.exit taken
      // before the package was set up, which does not pass through the
      // package's: the package's process.reallyExit is in place from init().
      const throwing = (setUpHere: string) =>
        `import { Worker } from 'node:worker_threads';\n` +
        `import { exit } from 'node:process';\n` +
        setUpHere +
        `process.on('exit', () => { throw new Error('the listener failed'); });\n` +
        `process.on('exit', (code) => console.log('the main thread was told ' + code));\n` +
        `await new Promise((resolve) => new Worker(${JSON.stringify(setUpHere)}, { eval: true }).on('exit', resolve));\n` +
        `exit(3);\n`;
      const thrown = await run(throwing(setUp()));
      const thrownPlain = await run(throwing(`const log = () => {};\n`));

      expect(thrownPlain.stdout).toBe('the main thread was told 3\n');
      expect(thrownPlain.stderr.match(/error: the listener failed/g)).toHaveLength(1);
      expect(thrownPlain.code).toBe(3);
      expect(thrown.stdout).toBe(thrownPlain.stdout);
      expect(thrown.stderr.match(/error: the listener failed/g)).toHaveLength(1);
      expect(thrown.code).toBe(3);
    });

    it('hands a crash in a worker thread back once its report is done where the app emits exit by hand while the report leaves, as nothing is ending', async () => {
      // (The package took that for the end of the worker, printed the
      // error, and the worker ran on with its crash dealt with.)
      answer.afterMs = 300;
      const body =
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the worker failed'); }, 10);\n` +
        `setTimeout(() => { process.emit('exit', 0); console.log('emitted exit by hand'); }, 60);\n`;
      const result = await run(inAWorker(setUp() + body));
      const plain = await run(inAWorker(body));

      expect(plain.stdout).toBe('the parent heard: the worker failed\nthe worker ended with 1\n');
      expect(result.stdout).toBe(`emitted exit by hand\n${plain.stdout}`);
      expect(result.stderr).toBe(plain.stderr);
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['the worker failed']);
    });

    it("ends a worker thread with exit code 1, and prints the crash it holds, where the app's own listener for exit ends it again", async () => {
      // The app's listener is told before the package's, and its
      // process.exit(7) ends the worker through process.reallyExit before
      // Bun's own call, with the code of the first process.exit(). Bun ends a
      // worker with the code of the last call. (The worker ended with exit
      // code 0, the error unprinted.) Bun without the package told the
      // listener 1, and the worker ended with 7.
      answer.afterMs = 1500;
      const body =
        `process.on('exit', (code) => { console.log('the worker was told ' + code); process.exit(7); });\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the worker failed'); }, 10);\n` +
        `setTimeout(() => process.exit(0), 300);\n`;
      const result = await run(inAWorker(setUp() + body));
      const plain = await run(inAWorker(body));

      expect(plain.stdout).toBe('the worker was told 1\nthe parent heard: the worker failed\nthe worker ended with 7\n');
      expect(result.stdout).toBe('the worker was told 0\nthe worker ended with 1\n');
      expect(result.stderr.match(/error: the worker failed/g)).toHaveLength(1);
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['the worker failed']);
      expect(result.ms).toBeLessThan(1400);
    });

    it("reports what a handler of signal-exit's throws as the program ends itself, and Bun prints it and ends as without the package", async () => {
      // signal-exit runs its handlers from its own process.reallyExit, which
      // Bun's process.exit() calls. What one throws goes out of
      // process.exit() as an uncaught exception: Bun prints it and ends with
      // exit code 1, and the parent of a worker thread hears 'error'. The
      // package tells no listener for 'exit' where there is none, as Bun
      // tells none, and where what it hands the call on to throws, the
      // program has not ended: its requests start again. (It told the
      // listeners through signal-exit's process.emit, which ran the handler
      // inside a try/catch of the package's: the error was printed, and not
      // reported, and the program ended with exit code 0.)
      const handler = `onExit(() => { throw new Error('the exit handler failed'); });\nsetTimeout(() => process.exit(0), 10);\n`;
      for (const where of ['main thread', 'worker'] as const) {
        for (const loaded of ['before', 'after'] as const) {
          received = [];
          const program = (setUpHere: string) =>
            loaded === 'before'
              ? `import onExit from ${signalExit};\n${setUpHere}${handler}`
              : `${setUpHere}const { default: onExit } = await import(${signalExit});\n${handler}`;
          const inPlace = (code: string) => (where === 'worker' ? inAWorker(code) : code);
          const result = await run(inPlace(program(setUp())));
          const plain = await run(inPlace(program('')));

          if (where === 'worker') {
            expect(plain.stdout).toBe('the parent heard: the exit handler failed\nthe worker ended with 1\n');
            expect(result.stdout).toBe(plain.stdout);
            expect(result.code).toBe(0);
          } else {
            expect(plain.stderr.match(/error: the exit handler failed/g)).toHaveLength(1);
            expect(plain.code).toBe(1);
            expect(result.stderr.match(/error: the exit handler failed/g)).toHaveLength(1);
            expect(result.code).toBe(1);
          }
          expect(messages()).toEqual(['the exit handler failed']);
        }
      }

      // A second copy of the package, set up with a key of its own, reports
      // it too: each copy starts its requests again.
      const copy = path.join(dir, 'exit-handler-copy');
      cpSync(dist, path.join(copy, 'dist'), { recursive: true });
      const second = pathToFileURL(path.join(copy, 'dist/node/index.js')).href;
      received = [];
      const both = await run(
        `import onExit from ${signalExit};\n` +
          setUp() +
          `const other = await import(${JSON.stringify(second)});\n` +
          `other.init('another-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
          handler,
      );
      expect(both.stderr.match(/error: the exit handler failed/g)).toHaveLength(1);
      expect(both.code).toBe(1);
      expect(messages()).toEqual(['the exit handler failed', 'the exit handler failed']);
    });

    it("ends a thread with exit code 1, and prints the crash it holds once, where a handler of signal-exit's throws as the thread ends itself while the report leaves, as Bun ends it at the crash without the package", async () => {
      // What such a handler throws goes out of process.exit() once Bun has
      // begun to end the thread, and the package has printed the crash it
      // holds. The package lets the crash go, and the error goes on as
      // without the package: Bun prints it and ends the thread with exit code
      // 1, and the parent of a worker thread hears it. Where the app catches
      // it as it comes out of process.exit(), the thread ends soon after, once
      // the code that caught it has returned, with exit code 1. So also for a
      // process.reallyExit of the app's own that throws. (The crash took the error, and the thread ran on for
      // good, half ended: the crash was to be handed back from
      // process.nextTick, which Bun runs no more once a thread has begun to
      // end.)
      answer.afterMs = 1500;
      const throws = `{ console.log('the handler runs'); throw new Error('the exit handler failed'); }`;
      const below = [
        { library: `import onExit from ${signalExit};\n`, handler: `onExit(() => ${throws});\n`, caught: [false, true] },
        { library: `import { onExit } from ${signalExit4};\n`, handler: `onExit(() => ${throws});\n`, caught: [false, true] },
        // The app's own, put in place once the package is set up.
        { library: '', handler: `process.reallyExit = () => ${throws};\n`, caught: [false] },
      ];
      const body = (handler: string, caught: boolean) =>
        handler +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the thread failed'); }, 10);\n` +
        (caught
          ? `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); } }, 300);\n`
          : `setTimeout(() => process.exit(0), 300);\n`);
      for (const { library, handler, caught: ways } of below) {
        for (const where of ['main thread', 'worker'] as const) {
          const inPlace = (code: string) => (where === 'worker' ? inAWorker(code) : code);
          const plain = await run(inPlace(library + body(handler, false)));
          if (where === 'worker') {
            expect(plain.stdout).toBe('the parent heard: the thread failed\nthe worker ended with 1\n');
          } else {
            expect(plain.stderr.match(/error: the thread failed/g)).toHaveLength(1);
            expect(plain.code).toBe(1);
          }
          for (const caught of ways) {
            received = [];
            const result = await run(inPlace(library + setUp() + body(handler, caught)));

            const said = 'the handler runs\n' + (caught ? 'caught: the exit handler failed\n' : '');
            if (where === 'worker') {
              expect(result.stdout).toBe(
                said + (caught ? '' : 'the parent heard: the exit handler failed\n') + 'the worker ended with 1\n',
              );
              expect(result.code).toBe(0);
            } else {
              expect(result.stdout).toBe(said);
              expect(result.stderr.match(/error: the exit handler failed/g) ?? []).toHaveLength(caught ? 0 : 1);
              expect(result.code).toBe(1);
            }
            expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
            expect(messages()).toEqual(['the thread failed']);
            // At once: the report is not waited for.
            expect(result.ms).toBeLessThan(1400);
          }
        }
      }
    });

    it("keeps the exit code that a handler of signal-exit's sets as the program ends itself, as Bun does without the package, also where the package tells the listeners for exit in Bun's place", async () => {
      // signal-exit's process.reallyExit takes the code it is given into
      // process.exitCode, runs its handlers, and ends the thread with
      // process.exitCode, which a handler may change. Bun 1.3 tells the
      // listeners for 'exit' without process.emit, which signal-exit has
      // replaced with one of its own that runs its handlers too. The package
      // tells them as Bun does, in a thread where Bun tells none. (It told
      // them through signal-exit's process.emit, also where there were none:
      // the handlers ran from there, and signal-exit's process.reallyExit then
      // ended the thread with the code the package handed on, 0.)
      const body = (before: string) =>
        before +
        `onExit((code) => { console.log('the handler was told ' + code); process.exitCode = 2; });\n` +
        `setTimeout(() => process.exit(0), 10);\n`;
      const listens = `process.on('exit', (code) => console.log('the worker was told ' + code));\n`;
      const afterAnother = (code: string) =>
        `import { Worker } from 'node:worker_threads';\n` +
        `await new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n` +
        `const worker = new Worker(${JSON.stringify(code)}, { eval: true });\n` +
        `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('the worker ended with ' + code));\n`;
      for (const library of [`import onExit from ${signalExit};\n`, `import { onExit } from ${signalExit4};\n`]) {
        // The main thread, the first of the process to end, where nothing
        // listens for 'exit'.
        const result = await run(body(library + setUp()));
        const plain = await run(body(library));
        expect(plain.stdout).toBe('the handler was told 0\n');
        expect(plain.code).toBe(2);
        expect(result.stdout).toBe(plain.stdout);
        expect(result.code).toBe(2);

        // A worker thread that ends after another, where the app listens for
        // 'exit', and Bun tells nobody.
        const late = await run(afterAnother(body(library + setUp() + listens)));
        const latePlain = await run(afterAnother(body(library + listens)));
        expect(latePlain.stdout).toBe('the handler was told 0\nthe worker ended with 2\n');
        expect(late.stdout).toBe('the worker was told 0\nthe handler was told 0\nthe worker ended with 2\n');
        expect(late.code).toBe(0);
      }
    });

    it('runs the handlers of two libraries that each put a process.reallyExit of their own in front once the package is set up, in the order Bun runs them without it', async () => {
      // signal-exit 4 and 3 each take process.reallyExit as they load, and put
      // their own in front the first time they are asked to do something as
      // the process ends, which calls the one they took. Loaded once the
      // package is set up (an import() where the app first needs one), the
      // first takes the package's, and the second the first library's, or the
      // one the package put back in front as a request of its own started.
      // Bun, without the package, runs the second library's handlers, then
      // the first's. (Where the package had sent something between the two,
      // it forgot the first library as it put its own back in front, and the
      // first library's handlers did not run where the app listened for
      // 'exit'. Where it did not, the package told the listeners through
      // signal-exit's process.emit, which ran the handlers in the other
      // order.)
      const load = (version: 3 | 4, name: string) =>
        version === 4
          ? `const { onExit: ${name} } = await import(${signalExit4});\n`
          : `const { default: ${name} } = await import(${signalExit});\n`;
      const program = (first: 3 | 4, second: 3 | 4, listens: boolean, between: boolean) =>
        (listens ? `process.on('exit', (code) => console.log('the app was told ' + code));\n` : '') +
        load(first, 'firstOnExit') +
        `firstOnExit(() => console.log('the handler of signal-exit ${first}'));\n` +
        (between ? `log('a line between the two');\nawait new Promise((resolve) => setTimeout(resolve, 100));\n` : '') +
        load(second, 'secondOnExit') +
        `secondOnExit(() => console.log('the handler of signal-exit ${second}'));\n` +
        `setTimeout(() => process.exit(0), 10);\n`;
      const told = (first: 3 | 4, second: 3 | 4, listens: boolean) =>
        (listens ? 'the app was told 0\n' : '') +
        `the handler of signal-exit ${second}\nthe handler of signal-exit ${first}\n`;
      for (const [first, second] of [
        [4, 3],
        [3, 4],
      ] as const) {
        for (const listens of [false, true]) {
          for (const between of [false, true]) {
            received = [];
            const result = await run(setUp() + program(first, second, listens, between));
            const plain = await run(`const log = () => {};\n${program(first, second, listens, between)}`);

            expect(plain.stdout).toBe(told(first, second, listens));
            expect({ first, listens, between, stdout: result.stdout }).toEqual({
              first,
              listens,
              between,
              stdout: plain.stdout,
            });
            expect(result.code).toBe(0);
            expect(messages()).toEqual(between ? ['a line between the two'] : []);
          }
        }
        // In a worker thread too.
        received = [];
        const result = await run(inAWorker(setUp() + program(first, second, true, true)));
        const plain = await run(inAWorker(`const log = () => {};\n${program(first, second, true, true)}`));
        expect(plain.stdout).toBe(`${told(first, second, true)}the worker ended with 0\n`);
        expect(result.stdout).toBe(plain.stdout);
        expect(messages()).toEqual(['a line between the two']);
      }
    });

    it("does not tell a listener for exit that a handler of signal-exit's adds as the program ends itself, as Bun does not", async () => {
      // Bun 1.3 decides whether to tell the listeners for 'exit' as
      // process.exit() is called. Where there are none, it tells nobody, and
      // a listener that a handler adds later, from signal-exit's
      // process.reallyExit, is not told. Loaded once the package is set up,
      // signal-exit calls the package's process.reallyExit that it took as it
      // loaded, below the one the package put in front of signal-exit's own:
      // the first of the package's to run decides for both. (The second told
      // the late listener.)
      const body =
        `const { default: onExit } = await import(${signalExit});\n` +
        `onExit(() => { console.log('the handler runs'); process.on('exit', (code) => console.log('the late listener was told ' + code)); });\n` +
        `setTimeout(() => process.exit(0), 10);\n`;
      for (const where of ['main thread', 'worker'] as const) {
        const inPlace = (code: string) => (where === 'worker' ? inAWorker(code) : code);
        const result = await run(inPlace(setUp() + body));
        const plain = await run(inPlace(body));

        expect(plain.stdout).toBe('the handler runs\n' + (where === 'worker' ? 'the worker ended with 0\n' : ''));
        expect(result.stdout).toBe(plain.stdout);
        expect(result.code).toBe(0);
      }
    });

    it("puts its process.reallyExit back in front as a request of a second copy of the package starts, where signal-exit put its own in front after the first copy's last line", async () => {
      // As above, for each copy of the package. Here the worker ends itself
      // with a process.exit taken before the package was set up, which does
      // not pass through the package's, as the second copy logs. (Where the
      // second copy's request did not put the package's back in front,
      // signal-exit's process.reallyExit passed the package's by: the
      // request was not given up, and Bun told the worker's listener for
      // 'beforeExit' again each time it was answered.)
      const copy = path.join(dir, 'signal-exit-copy');
      cpSync(dist, path.join(copy, 'dist'), { recursive: true });
      const second = pathToFileURL(path.join(copy, 'dist/node/index.js')).href;
      const library = `import { exit } from 'node:process';\nimport onExit from ${signalExit};\n`;
      const body =
        `log('the first copy logs');\n` +
        `setTimeout(() => onExit(() => console.log('the handler of signal-exit')), 50);\n` +
        `setTimeout(() => {}, 60);\n` +
        `let told = 0;\n` +
        `process.on('beforeExit', () => {\n` +
        `  if (++told > 3) return;\n` +
        `  console.log('out of work');\n` +
        `  other.log('a line as it ends');\n` +
        `  exit(5);\n` +
        `});\n`;
      const result = await run(
        inAWorker(
          library +
            setUp() +
            `const other = await import(${JSON.stringify(second)});\n` +
            `other.init('another-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
            body,
        ),
      );
      const plain = await run(inAWorker(`${library}const log = () => {};\nconst other = { log: () => {} };\n${body}`));

      expect(plain.stdout).toBe('out of work\nthe handler of signal-exit\nthe worker ended with 5\n');
      // Told once more, as where nothing is in front (see above).
      expect(result.stdout).toBe('out of work\nthe handler of signal-exit\nout of work\nthe worker ended with 5\n');
      expect(result.code).toBe(0);
      expect(result.ms).toBeLessThan(1500);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(messages().sort()).toEqual(['a line as it ends', 'the first copy logs']);
    });

    it('prints a crash it holds once where the app ends the program with a process.reallyExit() call of its own, after which Bun 1.3 tells the listeners for exit again', async () => {
      // process.reallyExit is Bun's own, what its process.exit() calls once it
      // has told the listeners for 'exit'. Called by the app itself, it tells
      // nobody in a thread where Bun tells none, and the package tells them in
      // its place, as for process.exit(). In the first thread of the process
      // to end, Bun then tells them a second time (named in the README). The
      // package prints what is owed the first time. (It printed the crash
      // twice.)
      answer.afterMs = 1500;
      const body =
        `process.on('exit', (code) => console.log('told ' + code));\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the main thread failed'); }, 10);\n` +
        `setTimeout(() => process.reallyExit(6), 60);\n`;
      const result = await run(setUp() + body);
      const plain = await run(body);

      expect(plain.stdout).toBe('told 1\n');
      expect(plain.stderr.match(/error: the main thread failed/g)).toHaveLength(1);
      expect(plain.code).toBe(1);
      expect(result.stdout).toBe('told 6\ntold 1\n');
      expect(result.stderr.match(/error: the main thread failed/g)).toHaveLength(1);
      expect(result.code).toBe(1);
      expect(messages()).toEqual(['the main thread failed']);
    });

    it("prints a crash it holds in the main thread where the app's own listener for exit ends the program again, which then ends with the code that listener gives, as Bun ends it without the package", async () => {
      // Bun tells the app's listener before the package's, and its
      // process.exit(7) ends the program there: the package's listener is not
      // told. Bun without the package had printed the crash, told the
      // listener 1, and ended with 7. The package prints what is owed as the
      // program ends, and leaves the code to the app. (The crash was not
      // printed.) Also where the package tells the listeners in Bun's place,
      // after a worker thread with the package has ended.
      answer.afterMs = 1500;
      for (const afterAWorker of [false, true]) {
        received = [];
        const program = (setUpHere: string) =>
          `import { Worker } from 'node:worker_threads';\n` +
          setUpHere +
          `process.on('exit', (code) => { console.log('told ' + code); process.exit(7); });\n` +
          (afterAWorker
            ? `await new Promise((resolve) => new Worker(${JSON.stringify(setUpHere)}, { eval: true }).on('exit', resolve));\n`
            : '') +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw new Error('the main thread failed'); }, 10);\n` +
          `setTimeout(() => process.exit(0), 300);\n`;
        const result = await run(program(setUp()));
        const plain = await run(program(`const log = () => {};\n`));

        expect(plain.stdout).toBe('told 1\n');
        expect(plain.stderr.match(/error: the main thread failed/g)).toHaveLength(1);
        expect(plain.code).toBe(7);
        expect(result.stdout).toBe('told 0\n');
        expect(result.stderr.match(/error: the main thread failed/g)).toHaveLength(1);
        expect(result.code).toBe(7);
        expect(messages()).toEqual(['the main thread failed']);
      }
    });

    it('ends a thread with exit code 1, and prints the crash it holds, where the app takes every listener for exit away while the report leaves and then ends the thread itself, as Bun ends it at the crash without the package', async () => {
      // The package's own listener goes too, and Bun tells nobody. The
      // package prints what is owed from its process.reallyExit, and ends the
      // thread with exit code 1 there. (The main thread ended with exit code
      // 0.)
      answer.afterMs = 1500;
      const body =
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the thread failed'); }, 10);\n` +
        `setTimeout(() => { process.removeAllListeners('exit'); process.exit(0); }, 300);\n`;
      for (const where of ['main thread', 'worker'] as const) {
        received = [];
        const inPlace = (code: string) => (where === 'worker' ? inAWorker(code) : code);
        const result = await run(inPlace(setUp() + body));
        const plain = await run(inPlace(body));

        if (where === 'worker') {
          expect(plain.stdout).toBe('the parent heard: the thread failed\nthe worker ended with 1\n');
          expect(result.stdout).toBe('the worker ended with 1\n');
          expect(result.code).toBe(0);
        } else {
          expect(plain.code).toBe(1);
          expect(result.code).toBe(1);
        }
        expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
        expect(messages()).toEqual(['the thread failed']);
        expect(result.ms).toBeLessThan(1400);
      }
    });

    it("prints what the app's listener for exit throws as the thread ends itself while a crash's report leaves, as Bun prints it in the main thread without the package", async () => {
      // Bun prints what such a listener throws, and tells the next, where
      // nothing listens for 'uncaughtException'. While the package holds a
      // crash, its own listener does, and took the error: the package prints
      // it. Also in a worker thread, where Bun, left to itself, ends the
      // worker at the crash, and then drops what the listener throws. (Only
      // the crash was printed.) A rejection the package holds is held with no
      // such listener: in a worker thread that is the first of its process to
      // end, the package takes the error as it comes, and prints it. (Bun
      // killed the whole process over it, SIGTRAP, nothing printed, as it does
      // where no crash is held.)
      answer.afterMs = 1500;
      const crashes = {
        exception: `{ throw new Error('the thread failed'); }`,
        rejection: `{ Promise.reject(new Error('the thread failed')); }`,
      };
      const body = (crash: string) =>
        `process.on('exit', (code) => { console.log('told ' + code); throw new Error('the listener failed'); });\n` +
        `process.on('exit', (code) => console.log('the next listener was told ' + code));\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => ${crash}, 10);\n` +
        `setTimeout(() => process.exit(0), 300);\n`;
      for (const [kind, crash] of Object.entries(crashes)) {
        for (const where of ['main thread', 'worker'] as const) {
          received = [];
          const inPlace = (code: string) => (where === 'worker' ? inAWorker(code) : code);
          const result = await run(inPlace(setUp() + body(crash)));
          const plain = await run(inPlace(body(crash)));

          // Bun, left to itself, tells the listeners as it ends the thread at
          // the crash: 1 after an exception, and 0 after a rejection, with
          // which it ends a worker thread, where it ends the main thread with
          // exit code 1.
          const code = kind === 'rejection' ? 0 : 1;
          const told = (given: number) => `told ${given}\nthe next listener was told ${given}\n`;
          if (where === 'worker') {
            expect(plain.stdout).toBe(told(code) + `the parent heard: the thread failed\nthe worker ended with ${code}\n`);
            expect(result.stdout).toBe(told(0) + 'the worker ended with 1\n');
            expect(result.code).toBe(0);
          } else {
            // In the main thread Bun tells no further listener once one has
            // thrown as it ends the process over a crash.
            expect(plain.stdout).toBe(`told ${code}\n`);
            expect(plain.stderr.match(/error: the listener failed/g)).toHaveLength(1);
            expect(plain.code).toBe(1);
            expect(result.stdout).toBe(told(0));
            expect(result.code).toBe(1);
          }
          expect(result.signal).toBeNull();
          expect(result.stderr.match(/error: the listener failed/g)).toHaveLength(1);
          expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
          expect(messages()).toEqual(['the thread failed']);
        }
      }
      // Also where the worker ends itself with a process.exit taken before
      // init(), which the package does not see running.
      received = [];
      const taken = `import { exit } from 'node:process';\n`;
      const result = await run(inAWorker(taken + setUp() + body(crashes.rejection).replace('process.exit(0)', 'exit(0)')));
      expect(result.stdout).toBe('told 0\nthe next listener was told 0\nthe worker ended with 1\n');
      expect(result.signal).toBeNull();
      expect(result.code).toBe(0);
      expect(result.stderr.match(/error: the listener failed/g)).toHaveLength(1);
      expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
      expect(messages()).toEqual(['the thread failed']);
    });

    it("ends a thread with exit code 1, and prints both errors, where the app's own listener for exit ends it again while a crash's report leaves and what that runs throws, as Bun ends it at the crash without the package", async () => {
      // The listener's process.exit(7) runs what the thread ends with, a
      // handler of signal-exit's or a process.reallyExit of the app's own,
      // which throws. The error goes back into the telling of the listeners
      // for 'exit', which goes on to the next: the crash the package holds
      // takes it there, and the package prints it. The thread then ends with
      // exit code 1, the crash's. Also where the package tells the listeners
      // in Bun's place, in a thread that ends after another. (A worker
      // thread's error killed the whole process with SIGTRAP, and the main
      // thread ended with exit code 0.)
      answer.afterMs = 1500;
      const throws = `{ console.log('the handler runs'); throw new Error('the exit handler failed'); }`;
      const below = [
        { library: `import onExit from ${signalExit};\n`, handler: `onExit(() => ${throws});\n` },
        // The app's own, put in place once the package is set up, that throws
        // the first time it is called.
        {
          library: '',
          handler:
            `const reallyExit = process.reallyExit;\n` +
            `let calls = 0;\n` +
            `process.reallyExit = function (code) { calls += 1; if (calls === 1) ${throws} return reallyExit.call(process, code); };\n`,
        },
      ];
      const body = (handler: string) =>
        handler +
        `process.on('exit', (code) => { console.log('told ' + code); process.exit(7); });\n` +
        `process.on('exit', (code) => console.log('the next listener was told ' + code));\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the thread failed'); }, 10);\n` +
        `setTimeout(() => process.exit(0), 300);\n`;
      const afterAnother = `import { Worker } from 'node:worker_threads';\nawait new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n`;
      const places = {
        'main thread': (code: string) => code,
        'main thread after a worker': (code: string) => afterAnother + code,
        worker: (code: string) => inAWorker(code),
        'worker after another': (code: string) => afterAnother + inAWorker(code).replace(/^import .*\n/, ''),
      };
      for (const { library, handler } of below) {
        for (const [where, inPlace] of Object.entries(places)) {
          received = [];
          const result = await run(inPlace(library + setUp() + body(handler)));

          const said = 'told 0\nthe handler runs\nthe next listener was told 0\n';
          if (where.startsWith('worker')) {
            expect(result.stdout).toBe(said + 'the worker ended with 1\n');
            expect(result.signal).toBeNull();
            expect(result.code).toBe(0);
          } else {
            expect(result.stdout).toBe(said);
            expect(result.code).toBe(1);
          }
          expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
          expect(result.stderr.match(/error: the exit handler failed/g)).toHaveLength(1);
          expect(messages()).toEqual(['the thread failed']);
          // At once: the report is not waited for.
          expect(result.ms).toBeLessThan(1400);
        }
      }
      // Bun without the package ends at the crash: with exit code 1, where its
      // listener is told 1 (and ends the main thread with 1, what it runs
      // having thrown), and the parent of a worker thread hears the crash.
      const plain = await run(`import onExit from ${signalExit};\n` + body(below[0].handler));
      expect(plain.stdout).toBe('told 1\nthe handler runs\n');
      expect(plain.code).toBe(1);
      const plainWorker = await run(inAWorker(`import onExit from ${signalExit};\n` + body(below[0].handler)));
      expect(plainWorker.stdout).toContain('the parent heard: the thread failed\n');
      // A rejection the package holds, in a worker thread that is the first of
      // its process to end: the package takes the error there too. (Bun killed
      // the whole process over it, SIGTRAP: no listener of the package's took
      // it, as one does while it holds an exception.)
      received = [];
      const rejected = body(below[0].handler).replace(
        `{ throw new Error('the thread failed'); }`,
        `{ Promise.reject(new Error('the thread failed')); }`,
      );
      const result = await run(inAWorker(`import onExit from ${signalExit};\n` + setUp() + rejected));
      expect(result.stdout).toBe('told 0\nthe handler runs\nthe next listener was told 0\nthe worker ended with 1\n');
      expect(result.signal).toBeNull();
      expect(result.code).toBe(0);
      expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
      expect(result.stderr.match(/error: the exit handler failed/g)).toHaveLength(1);
      expect(messages()).toEqual(['the thread failed']);
    });

    it("ends a thread at once with exit code 1, and prints the crash it holds once, where the app takes every listener for exit away while the report leaves, then ends the thread itself, and a handler of signal-exit's throws, as Bun ends it at the crash without the package", async () => {
      // No listener for 'exit' is told, the package's neither: the package
      // prints what is owed from its process.reallyExit. What the handler
      // throws goes on as it does without the package: Bun prints it and ends
      // the thread with exit code 1, and the parent of a worker thread hears
      // it. Where the app catches it, the thread ends soon after, with exit
      // code 1. (A worker thread that was the first of its process to end ran
      // on for good, and the main thread printed the crash twice once that
      // was put right.)
      answer.afterMs = 1500;
      const body = (caught: boolean) =>
        `onExit(() => { console.log('the handler runs'); throw new Error('the exit handler failed'); });\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the thread failed'); }, 10);\n` +
        `setTimeout(() => {\n` +
        `  process.removeAllListeners('exit');\n` +
        (caught
          ? `  try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); }\n`
          : `  process.exit(0);\n`) +
        `}, 300);\n`;
      const library = `import onExit from ${signalExit};\n`;
      const afterAnother = `import { Worker } from 'node:worker_threads';\nawait new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n`;
      const places = {
        'main thread': (code: string) => code,
        worker: (code: string) => inAWorker(code),
        'worker after another': (code: string) => afterAnother + inAWorker(code).replace(/^import .*\n/, ''),
      };
      for (const [where, inPlace] of Object.entries(places)) {
        for (const caught of [false, true]) {
          received = [];
          const result = await run(inPlace(library + setUp() + body(caught)), { limitMs: 10000 });

          const said = 'the handler runs\n' + (caught ? 'caught: the exit handler failed\n' : '');
          if (where === 'main thread') {
            expect(result.stdout).toBe(said);
            expect(result.stderr.match(/error: the exit handler failed/g) ?? []).toHaveLength(caught ? 0 : 1);
            expect(result.code).toBe(1);
          } else {
            expect(result.stdout).toBe(
              said + (caught ? '' : 'the parent heard: the exit handler failed\n') + 'the worker ended with 1\n',
            );
            expect(result.code).toBe(0);
          }
          expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
          expect(messages()).toEqual(['the thread failed']);
          expect(result.ms).toBeLessThan(1400);
        }
      }
      const plain = await run(library + body(false));
      expect(plain.stderr.match(/error: the thread failed/g)).toHaveLength(1);
      expect(plain.code).toBe(1);
      const plainWorker = await run(inAWorker(library + body(false)));
      expect(plainWorker.stdout).toBe('the parent heard: the thread failed\nthe worker ended with 1\n');
    });

    it("ends with exit code 1, as Bun ends it at the crash without the package, where the app takes every listener for exit away while a crash's report leaves, puts one of its own back, and then ends the thread itself", async () => {
      // The package's listener went with the others, and is not told: the
      // package prints what is owed from its process.reallyExit, and ends the
      // thread with exit code 1 there. The app's own listener is told the
      // code the app gave. (The main thread ended with exit code 0.)
      answer.afterMs = 1500;
      const body =
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the thread failed'); }, 10);\n` +
        `setTimeout(() => {\n` +
        `  process.removeAllListeners('exit');\n` +
        `  process.on('exit', (code) => console.log('its own listener was told ' + code));\n` +
        `  process.exit(0);\n` +
        `}, 300);\n`;
      for (const where of ['main thread', 'worker'] as const) {
        received = [];
        const inPlace = (code: string) => (where === 'worker' ? inAWorker(code) : code);
        const result = await run(inPlace(setUp() + body));

        if (where === 'worker') {
          expect(result.stdout).toBe('its own listener was told 0\nthe worker ended with 1\n');
          expect(result.code).toBe(0);
        } else {
          expect(result.stdout).toBe('its own listener was told 0\n');
          expect(result.code).toBe(1);
        }
        expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
        expect(messages()).toEqual(['the thread failed']);
        expect(result.ms).toBeLessThan(1400);
      }
      const plain = await run(body);
      expect(plain.stdout).toBe('');
      expect(plain.code).toBe(1);
    });

    it("prints what a handler of signal-exit's throws where the program ends itself from an async function while a crash's report leaves, and ends with exit code 1, as Bun ends it at the crash without the package", async () => {
      // What process.exit() throws there comes out of the async function as
      // a rejection of its promise. The package steps aside for it, and Bun
      // deals with it as it does without the package: it prints it and ends
      // the thread with exit code 1, and the parent of a worker thread hears
      // it. (It was neither printed nor heard.)
      answer.afterMs = 1500;
      const body = (wait: boolean) =>
        `onExit(() => { console.log('the handler runs'); throw new Error('the exit handler failed'); });\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the thread failed'); }, 10);\n` +
        `setTimeout(() => { (async () => { ${wait ? 'await null; ' : ''}process.exit(0); })(); }, 300);\n`;
      const library = `import onExit from ${signalExit};\n`;
      for (const where of ['main thread', 'worker'] as const) {
        for (const wait of [false, true]) {
          received = [];
          const inPlace = (code: string) => (where === 'worker' ? inAWorker(code) : code);
          const result = await run(inPlace(library + setUp() + body(wait)));

          if (where === 'worker') {
            expect(result.stdout).toBe(
              'the handler runs\nthe parent heard: the exit handler failed\nthe worker ended with 1\n',
            );
            expect(result.code).toBe(0);
          } else {
            expect(result.stdout).toBe('the handler runs\n');
            expect(result.stderr.match(/error: the exit handler failed/g)).toHaveLength(1);
            expect(result.code).toBe(1);
          }
          expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
          expect(messages()).toEqual(['the thread failed']);
          expect(result.ms).toBeLessThan(1400);
        }
      }
      const plain = await run(library + body(false));
      expect(plain.stderr.match(/error: the thread failed/g)).toHaveLength(1);
      expect(plain.code).toBe(1);
    });

    it("in a worker thread that ends itself after another thread has ended, prints what a listener for exit throws where an earlier listener took every listener for uncaughtException away, and leaves it to one that an earlier listener added, as Bun does in the main thread", async () => {
      // The package tells the listeners for 'exit' in Bun's place there. What
      // one of them throws is taken as it is thrown, which is when Bun 1.3
      // decides whether it kills the whole process over it (SIGTRAP, nothing
      // printed): where nothing of the app's listens for 'uncaughtException'
      // then, the package prints it, and where something does, that has it,
      // as Bun's process.emit does in the main thread. (The package listened
      // from before it told them, so an earlier listener that took every
      // listener away killed the whole process, and one of the app's that an
      // earlier listener added was told, and the error printed as well.)
      const first = {
        'takes them away': `process.removeAllListeners('uncaughtException');`,
        'adds its own': `process.on('uncaughtException', (error) => console.log('the app took: ' + error.message));`,
      };
      const program = (setUpHere: string, firstDoes: string) => {
        const body =
          setUpHere +
          `process.on('exit', (code) => { console.log('the first listener was told ' + code); ${firstDoes} });\n` +
          `process.on('exit', (code) => { console.log('the second listener was told ' + code); throw new Error('the listener failed'); });\n` +
          `process.on('exit', (code) => console.log('the third listener was told ' + code));\n` +
          `setTimeout(() => process.exit(0), 10);\n`;
        return (
          `import { Worker } from 'node:worker_threads';\n` +
          `await new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n` +
          `const worker = new Worker(${JSON.stringify(body)}, { eval: true });\n` +
          `worker.on('error', (error) => console.log('the parent heard: ' + error.message));\n` +
          `worker.on('exit', (code) => { console.log('the worker ended with ' + code); setTimeout(() => console.log('the main thread goes on'), 10); });\n`
        );
      };
      for (const [what, firstDoes] of Object.entries(first)) {
        const result = await run(program(setUp(), firstDoes));
        const plain = await run(program('', firstDoes));

        expect(plain.stdout).toBe('the worker ended with 0\nthe main thread goes on\n');
        const told = 'the first listener was told 0\nthe second listener was told 0\n';
        const rest = 'the third listener was told 0\nthe worker ended with 0\nthe main thread goes on\n';
        if (what === 'adds its own') {
          expect(result.stdout).toBe(told + 'the app took: the listener failed\n' + rest);
          expect(result.stderr).not.toContain('the listener failed');
        } else {
          expect(result.stdout).toBe(told + rest);
          expect(result.stderr.match(/error: the listener failed/g)).toHaveLength(1);
        }
        expect(result.signal).toBeNull();
        expect(result.code).toBe(0);
      }
    });

    it("leaves a worker thread that is the first of its process to end to Bun where a listener for exit throws as it ends itself and the package holds no crash, with the package as without it", async () => {
      // Bun tells the listeners itself there, and Bun 1.3 kills the whole
      // process over what one of them throws (SIGTRAP, nothing printed) where
      // nothing listens for 'uncaughtException'. The package changes nothing
      // of it: it takes such an error only where it tells the listeners
      // itself, or holds a crash (named in the README).
      const body =
        `process.on('exit', (code) => { console.log('the worker was told ' + code); throw new Error('the listener failed'); });\n` +
        `process.on('exit', (code) => console.log('the next listener was told ' + code));\n` +
        `setTimeout(() => process.exit(0), 10);\n`;
      const result = await run(inAWorker(setUp() + body));
      const plain = await run(inAWorker(body));

      // Whether the parent hears the error before the process is killed is
      // Bun's to decide, run by run.
      const told = (text: string) => text.replace(/^the parent heard: .*\n/m, '');
      expect(told(result.stdout)).toBe(told(plain.stdout));
      expect(result.code).toBe(plain.code);
      expect(result.signal).toBe(plain.signal);
      expect(result.stderr.includes('error: the listener failed')).toBe(plain.stderr.includes('error: the listener failed'));
    });

    it("tells the listeners for exit once, and reports a crash that comes after, where the thread's end failed and was caught in a thread that ends after another, as Bun goes on without the package", async () => {
      // The package tells the listeners in Bun's place as the thread ends
      // itself, and sets process._exiting as Bun does where it tells them.
      // Where the thread does not end after all (a handler of signal-exit's
      // threw, and the app caught it), the package puts it back as it was, as
      // Bun leaves it in such a thread: a crash after that is a crash,
      // reported and printed, and the listeners are not told again as the
      // thread then ends, as Bun tells them once in the first thread to end.
      // Also where the listener throws as the package tells it, in a worker
      // thread: what the package does to take that error is undone with it,
      // and the crash after it ends the worker. (The crash was taken for one
      // thrown as the thread ended, and not reported.)
      const body = (then: string, throwing: boolean) =>
        `onExit(() => { console.log('the handler runs'); throw new Error('the exit handler failed'); });\n` +
        `process.on('exit', (code) => { console.log('told ' + code);${throwing ? ` throw new Error('the listener failed');` : ''} });\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); } }, 20);\n` +
        `setTimeout(() => ${then}, 70);\n`;
      const library = `import onExit from ${signalExit};\n`;
      const afterAnother = `import { Worker } from 'node:worker_threads';\nawait new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n`;
      const places = {
        'main thread after a worker': (code: string) => afterAnother + code,
        'worker after another': (code: string) => afterAnother + inAWorker(code).replace(/^import .*\n/, ''),
      };
      const cases = [
        { crashed: true, throwing: false },
        { crashed: false, throwing: false },
        { crashed: true, throwing: true },
      ];
      for (const [where, inPlace] of Object.entries(places)) {
        for (const { crashed, throwing } of cases) {
          received = [];
          const then = crashed ? `{ throw new Error('the thread failed'); }` : `process.exit(3)`;
          const result = await run(inPlace(library + setUp() + body(then, throwing)), { limitMs: 10000 });
          const plain = await run(inPlace(library + body(then, throwing)));

          const said = 'the handler runs\ncaught: the exit handler failed\n';
          if (where.startsWith('worker')) {
            const end = (crashed ? 'the parent heard: the thread failed\n' : '') + `the worker ended with ${crashed ? 1 : 3}\n`;
            expect(plain.stdout).toBe(said + end);
            expect(result.stdout).toBe('told 0\n' + said + end);
            expect(result.code).toBe(0);
            expect(messages()).toEqual(crashed ? ['the thread failed'] : []);
          } else if (throwing) {
            // Bun ends the main thread soon after an error thrown as the
            // listeners for 'exit' are told, with exit code 1, as it does
            // without the package in the first thread to end, where it tells
            // them itself: the crash never comes.
            expect(result.stdout).toBe('told 0\n' + said);
            expect(result.code).toBe(1);
            expect(result.stderr).not.toContain('error: the thread failed');
            expect(messages()).toEqual([]);
          } else {
            expect(plain.stdout).toBe(said);
            expect(result.stdout).toBe('told 0\n' + said);
            expect(result.code).toBe(crashed ? 1 : 3);
            expect(plain.code).toBe(result.code);
            if (crashed) expect(result.stderr.match(/error: the thread failed/g)).toHaveLength(1);
            expect(messages()).toEqual(crashed ? ['the thread failed'] : []);
          }
          expect(result.stderr.match(/error: the listener failed/g) ?? []).toHaveLength(throwing ? 1 : 0);
        }
      }
    });

    it("tells no listener for exit added after the thread's end failed where none listened then, and leaves process._exiting as it was, as Bun does without the package", async () => {
      // Bun tells the listeners for 'exit' at a thread's first process.exit()
      // and at no later one, also where none listened then, and where none
      // do, it leaves process._exiting as it was. So does the package, in
      // every thread: where the thread does not end after all (what
      // process.exit() runs throws, and the app catches it), a listener
      // added after that is not told as the thread ends later. (The package
      // told it, in every thread.)
      const handlers = {
        "signal-exit's": {
          before: `import onExit from ${signalExit};\nlet first = true;\n`,
          after:
            `onExit(() => { console.log('the handler runs, exiting ' + process._exiting); ` +
            `if (first) { first = false; throw new Error('the exit handler failed'); } });\n`,
          said: 'the handler runs, exiting false\n',
        },
        "the app's own process.reallyExit": {
          before: '',
          after:
            `const below = process.reallyExit;\nlet first = true;\n` +
            `process.reallyExit = function (code) { console.log('reallyExit ' + code + ', exiting ' + process._exiting); ` +
            `if (first) { first = false; throw new Error('the exit handler failed'); } return below.call(process, code); };\n`,
          said: 'reallyExit 0, exiting false\n',
        },
      };
      const end =
        `setTimeout(() => {\n` +
        `  try { process.exit(0); } catch (error) { console.log('caught, exiting ' + process._exiting); }\n` +
        `  process.on('exit', (code) => console.log('told ' + code));\n` +
        `  setTimeout(() => process.exit(3), 20);\n` +
        `}, 10);\n`;
      const afterAnother = `import { Worker } from 'node:worker_threads';\nawait new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n`;
      const places = {
        'main thread': (code: string) => code,
        'main thread after a worker': (code: string) => afterAnother + code,
        worker: (code: string) => inAWorker(code),
        'worker after another': (code: string) => afterAnother + inAWorker(code).replace(/^import .*\n/, ''),
      };
      for (const [what, { before, after, said }] of Object.entries(handlers)) {
        for (const [where, inPlace] of Object.entries(places)) {
          const result = await run(inPlace(before + setUp() + after + end));
          const plain = await run(inPlace(before + after + end));

          const last = what === "the app's own process.reallyExit" ? 'reallyExit 3, exiting false\n' : '';
          const ended = where.startsWith('worker') ? 'the worker ended with 3\n' : '';
          expect(plain.stdout).toBe(said + 'caught, exiting false\n' + last + ended);
          expect(result.stdout).toBe(plain.stdout);
          expect(result.code).toBe(where.startsWith('worker') ? 0 : 3);
          expect(plain.code).toBe(result.code);
        }
      }
    });

    it("prints a rejection made in the program's last callback once where the app's own listener for beforeExit ends the program while its report leaves and what that runs throws, as Bun prints it once without the package", async () => {
      // The package prints the rejection as the program begins to end
      // itself. What the handler throws goes on as it does without the
      // package (Bun prints it, and ends with exit code 1); where the app
      // catches it, the program runs on, and once the rejection is handed
      // back it ends with exit code 1, the rejection not printed again. (It
      // was printed twice.)
      answer.afterMs = 1500;
      const body = (caught: boolean) =>
        `onExit(() => { console.log('the handler runs'); throw new Error('the exit handler failed'); });\n` +
        `let told = 0;\n` +
        `process.on('beforeExit', () => {\n` +
        `  told += 1;\n` +
        `  console.log('told ' + told);\n` +
        `  if (told > 1) return;\n` +
        (caught
          ? `  setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); } }, 100);\n`
          : `  setTimeout(() => process.exit(0), 100);\n`) +
        `});\n` +
        `setTimeout(() => { Promise.reject(new Error('the last rejection')); }, 10);\n`;
      const library = `import onExit from ${signalExit};\n`;
      for (const caught of [false, true]) {
        received = [];
        const result = await run(library + setUp() + body(caught));

        expect(result.stdout).toBe(
          'told 1\nthe handler runs\n' + (caught ? 'caught: the exit handler failed\ntold 2\n' : ''),
        );
        expect(result.stderr.match(/error: the last rejection/g)).toHaveLength(1);
        expect(result.stderr.match(/error: the exit handler failed/g) ?? []).toHaveLength(caught ? 0 : 1);
        expect(result.code).toBe(1);
        expect(messages()).toEqual(['the last rejection']);
      }
      // Bun without the package tells the listener twice, prints the
      // rejection, and ends: what the listener started never runs.
      const plain = await run(library + body(true));
      expect(plain.stdout).toBe('told 1\ntold 2\n');
      expect(plain.stderr.match(/error: the last rejection/g)).toHaveLength(1);
      expect(plain.code).toBe(1);
    });

    it("ends with the code the program gives where its end fails and is caught after the crash it held was handed to a listener for uncaughtException that the app added while the report left", async () => {
      // That listener takes the crash, and decides what becomes of the
      // process (see above): the program runs on. The package then has
      // nothing of the crash's left to do as the program ends itself, also
      // where that end fails (a handler of signal-exit's throws, and the app
      // catches it), and the program ends with the code it next gives.
      answer.afterMs = 300;
      const body =
        `onExit(() => { console.log('the handler runs'); throw new Error('the exit handler failed'); });\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the main thread failed'); }, 10);\n` +
        `setTimeout(() => process.on('uncaughtException', (error) => console.log('the app took: ' + error.message)), 100);\n` +
        `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); } }, 800);\n` +
        `setTimeout(() => process.exit(3), 900);\n`;
      const result = await run(`import onExit from ${signalExit};\n` + setUp() + body);

      expect(result.stdout).toBe(
        'the app took: the main thread failed\nthe handler runs\ncaught: the exit handler failed\n',
      );
      expect(result.code).toBe(3);
      expect(messages()).toEqual(['the main thread failed']);
    });

    it("ends with the code the program gives where it takes every listener for exit away and ends itself in the turn of a crash, as Bun does", async () => {
      // Bun runs the rest of a crash's turn before it ends the program over
      // it, and so does the package (named in the README): a process.exit()
      // there ends the program with its code, also where no listener for
      // 'exit' is left, the package's neither.
      const body =
        `setTimeout(() => {\n` +
        `  queueMicrotask(() => { process.removeAllListeners('exit'); process.exit(5); });\n` +
        `  throw new Error('the main thread failed');\n` +
        `}, 10);\n`;
      const result = await run(setUp() + body);
      const plain = await run(body);

      expect(plain.code).toBe(5);
      expect(result.code).toBe(5);
      expect(result.stderr.match(/error: the main thread failed/g)).toHaveLength(1);
    });

    it("ends with the code the app's own listener for exit gives where the app ends the program with a process.reallyExit() call of its own while a crash's report leaves", async () => {
      // The package tells the listeners as the app's call ends the program
      // (see above), and the listener's process.exit(7) ends it there, with
      // its code, as it does without the package where Bun tells it. Also in
      // a thread that ends after another, where Bun tells it nothing. The
      // package prints the crash. (It ended with exit code 1 there.)
      answer.afterMs = 1500;
      const program = (setUpHere: string, afterAWorker: boolean) =>
        `import { Worker } from 'node:worker_threads';\n` +
        (afterAWorker
          ? `await new Promise((resolve) => new Worker('process.exit(0)', { eval: true }).on('exit', resolve));\n`
          : '') +
        setUpHere +
        `process.on('exit', (code) => { console.log('told ' + code); process.exit(7); });\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the main thread failed'); }, 10);\n` +
        `setTimeout(() => process.reallyExit(0), 300);\n`;
      for (const afterAWorker of [false, true]) {
        received = [];
        const result = await run(program(setUp(), afterAWorker));

        // Bun tells the listener a second time where it is the first thread
        // of the process to end (see above).
        expect(result.stdout).toBe(afterAWorker ? 'told 0\n' : 'told 0\ntold 7\n');
        expect(result.stderr.match(/error: the main thread failed/g)).toHaveLength(1);
        expect(result.code).toBe(7);
        expect(messages()).toEqual(['the main thread failed']);
        expect(result.ms).toBeLessThan(1400);
      }
      const plain = await run(program('', false));
      expect(plain.stdout).toBe('told 1\n');
      expect(plain.code).toBe(7);
    });

    it('keeps to 120 events a minute, and still reports the crash that ends the program', async () => {
      const result = await run(
        setUp() +
          `for (let i = 0; i < 125; i++) log('event ' + i);\n` +
          `setTimeout(() => { throw new Error('the last straw'); }, 300);\n`,
      );

      expect(result.code).toBe(1);
      expect(received).toHaveLength(121);
      expect(messages()).toContain('the last straw');
      expect(messages()).not.toContain('event 120');
    });

    it('reports once from two copies of the package set up alike, and once per key otherwise', async () => {
      const copy = path.join(dir, 'copy');
      cpSync(dist, path.join(copy, 'dist'), { recursive: true });
      const second = pathToFileURL(path.join(copy, 'dist/node/index.js')).href;
      const program = (secondKey: string) =>
        setUp() +
        `const other = await import(${JSON.stringify(second)});\n` +
        `other.init('${secondKey}', '1.0.0', 'test', '${sinkUrl()}');\n` +
        `setTimeout(() => { throw new Error('seen by two copies'); }, 10);\n`;

      const alike = await run(program('test-key'));
      expect(alike.code).toBe(1);
      expect(messages()).toEqual(['seen by two copies']);

      received = [];
      const apart = await run(program('another-key'));
      expect(apart.code).toBe(1);
      expect(received.map((event) => event.body.key).sort()).toEqual(['another-key', 'test-key']);
    });

    it("lets the app's own listener for beforeExit run in front of two copies of the package that each listen", async () => {
      // Every copy of the package that is set up today shares one set of
      // listeners. A copy that did not, beside this one, also goes back in
      // front of the app's listeners for beforeExit, but not in front of this
      // one's: the two would never stop, and the program never end.
      const copy = path.join(dir, 'apart');
      cpSync(dist, path.join(copy, 'dist'), { recursive: true });
      const built = path.join(copy, 'dist/cjs/node/index.js');
      writeFileSync(built, readFileSync(built, 'utf8').replaceAll('catch.dev/process-hooks', 'catch.dev/process-hooks-apart'));
      const second = pathToFileURL(path.join(copy, 'dist/node/index.js')).href;
      const script =
        setUp() +
        `const other = await import(${JSON.stringify(second)});\n` +
        `other.init('another-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
        `process.prependListener('beforeExit', () => { if (globalThis.told) return; globalThis.told = true; console.log('out of work'); });\n` +
        `setTimeout(() => console.log('done'), 10);\n`;
      const result = await run(script);

      expect(result.code).toBe(0);
      expect(result.stdout).toBe('done\nout of work\n');
      expect(result.stderr).toBe('');
    });

    it('with --unhandled-rejections=throw, prints a rejection once where Bun prints it twice, and ends as Bun does', async () => {
      // Bun prints the error it raises from a rejection, then what the promise
      // was rejected with: an error twice, and any other value once in the
      // error Bun wraps it in and once as it is. With the package, the first
      // (named in the README). Every rejection of the turn is printed.
      const flags = ['--unhandled-rejections=throw'];
      // An error and its frames, without the lines of source Bun shows above it.
      const blocks = (text: string): string[] =>
        printed(text)
          .split('\n')
          .filter((line) => !/^\s*\d+ \| /.test(line))
          .reduce<string[]>((all, line) => {
            if (/^\s+at /.test(line) && all.length > 0) all[all.length - 1] += '\n' + line;
            else all.push(line);
            return all;
          }, []);
      for (const [rejects, sent] of [
        [`Promise.reject(new Error('rejected'));`, 1],
        [`Promise.reject(new Error('rejected')); Promise.reject(new Error('rejected'));`, 2],
        [`Promise.reject('a string');`, 1],
      ] as const) {
        received = [];
        const script =
          setUp() + `setInterval(() => {}, 60000);\nsetTimeout(() => { ${rejects} }, 10);\n`;
        const result = await run(script, { flags });
        const plain = await run(without(script), { flags });

        expect(plain.code).toBe(1);
        expect(result.code).toBe(1);
        if (rejects.includes('a string')) {
          expect(blocks(plain.stderr).slice(2)).toEqual(['error: a string', 'a string']);
          expect(blocks(result.stderr)).toEqual(blocks(plain.stderr).slice(0, 2));
        } else {
          expect(blocks(plain.stderr)).toEqual(
            blocks(result.stderr).flatMap((block) => [block, block]),
          );
        }
        expect(received).toHaveLength(sent);
      }
    });

    it('in strict mode, reports and ends as Bun does', async () => {
      const script = setUp() + `setInterval(() => {}, 60000);\nsetTimeout(() => { Promise.reject(new Error('strictly unhandled')); }, 10);\n`;
      const result = await run(script, { flags: ['--unhandled-rejections=strict'] });
      const plain = await run(without(script), { flags: ['--unhandled-rejections=strict'] });

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      // Bun also prints a warning about the rejection: without the package
      // after the error, with it before (named in the README).
      const warnings = (text: string) =>
        printed(text).split('\n').filter((line, at, all) => isWarning(line, at, all));
      const isWarning = (line: string, at: number, all: string[]): boolean =>
        line.startsWith('UnhandledPromiseRejectionWarning:') ||
        (/^\s+at /.test(line) && at > 0 && isWarning(all[at - 1], at - 1, all));
      const theRest = (text: string) =>
        printed(text).split('\n').filter((line, at, all) => !isWarning(line, at, all)).join('\n');
      expect(warnings(plain.stderr)[0]).toBe('UnhandledPromiseRejectionWarning: Error: strictly unhandled');
      expect(warnings(result.stderr)).toEqual(warnings(plain.stderr));
      expect(theRest(result.stderr)).toBe(theRest(plain.stderr));
      expect(messages()).toEqual(['strictly unhandled']);
    });

    it("with throw and strict, hands a rejection made in the program's last callback to the app's listener for exceptions while a request of the package's is on its way, as Bun does while a request of the app's is", async () => {
      // Bun 1.3 raises such a rejection once the event loop is done, and
      // tells no listener of it: it is printed, and the process ends with
      // exit code 1. A request on its way is work left: Bun then raises the
      // rejection in its turn, and hands it to the app's listener, as Node
      // does (named in the README). (A test that ran into this, of the order
      // of rejections, failed one run in three on a busy machine, where the
      // report of an earlier rejection had not been answered by then.)
      answer.afterMs = 300;
      for (const mode of ['throw', 'strict']) {
        received = [];
        const flags = [`--unhandled-rejections=${mode}`];
        const program = (sends: string) =>
          `process.on('uncaughtException', (error, origin) => console.log('app saw: ' + error.message + ', ' + origin));\n` +
          `${sends}\n` +
          `setTimeout(() => Promise.reject(new Error('the last job failed')), 50);\n`;
        const result = await run(setUp() + program(`log('on its way');`), { flags });
        const plain = await run(program(''), { flags });
        const plainSending = await run(
          program(`fetch('${sinkUrl()}/slow/300', { method: 'POST', body: '{}' });`),
          { flags },
        );

        expect({ mode, code: plain.code, stdout: plain.stdout }).toEqual({ mode, code: 1, stdout: '' });
        expect(plain.stderr).toContain('error: the last job failed');
        expect(plainSending.stdout).toBe('app saw: the last job failed, unhandledRejection\n');
        expect({ mode, code: result.code, stdout: result.stdout }).toEqual({
          mode,
          code: plainSending.code,
          stdout: plainSending.stdout,
        });
        expect(messages().sort()).toEqual(['on its way', 'the last job failed']);
      }
    });
  });

  describe('a server', () => {
    /** A Bun.serve server that asks itself for each path, then stops. */
    const server = (options: string, paths: string[]) =>
      setUp() +
      `function lookUpOrder() { throw new Error('the order is missing'); }\n` +
      `const server = Bun.serve({\n` +
      `  port: 0,\n` +
      `  fetch(request) {\n` +
      `    const { pathname } = new URL(request.url);\n` +
      `    if (pathname === '/order') lookUpOrder();\n` +
      `    if (pathname === '/stray') Promise.reject(new Error('nobody awaited this'));\n` +
      `    return new Response('fine');\n` +
      `  },\n` +
      `  ${options}\n` +
      `});\n` +
      `for (const path of ${JSON.stringify(paths)}) {\n` +
      `  const answer = await fetch('http://127.0.0.1:' + server.port + path);\n` +
      `  console.log(path + ': ' + answer.status + ' ' + (await answer.text()).slice(0, 5));\n` +
      `  await new Promise((resolve) => setTimeout(resolve, 100));\n` +
      `}\n` +
      `server.stop(true);\n`;

    it("reports what Bun.serve's error handler logs, and the server goes on serving", async () => {
      const result = await run(
        server(
          `error(error) {\n` +
            `    log(error.message, 'server', undefined, undefined, error, { route: '/order' });\n` +
            `    return new Response('sorry', { status: 500 });\n` +
            `  },`,
          ['/order', '/'],
        ),
      );

      expect(result.stdout).toBe('/order: 500 sorry\n/: 200 fine\n');
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['the order is missing']);
      expect(received[0].body.meta).toEqual({ runtime: 'bun', route: '/order' });
      expect(received[0].body.stack).toMatch(/at lookUpOrder \(.*\n {4}at fetch \(/);
    });

    it('is not told of an error that Bun.serve deals with itself', async () => {
      // Bun answers 500, prints the error and goes on serving, and ends the
      // program with exit code 1 when it ends. No listener of the process is
      // told: errors from Bun.serve are reported from its error handler.
      const script = server('', ['/order', '/']);
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.stdout).toMatch(/^\/order: 500 .*\n\/: 200 fine\n$/);
      expect(result.stdout).toBe(plain.stdout);
      expect(result.code).toBe(plain.code);
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      expect(received).toEqual([]);
    });

    it('reports a rejection nobody awaited in a request, and Bun goes on serving', async () => {
      const script = server('', ['/stray', '/']);
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.stdout).toBe('/stray: 200 fine\n/: 200 fine\n');
      expect(result.stdout).toBe(plain.stdout);
      expect(result.code).toBe(plain.code);
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      expect(messages()).toEqual(['nobody awaited this']);
    });

    it("reports an error thrown in a node:http server's handler, and ends the program as Bun does", async () => {
      const script =
        setUp() +
        `import http from 'node:http';\n` +
        `function lookUpOrder() { throw new Error('the order is missing'); }\n` +
        `const server = http.createServer(() => lookUpOrder());\n` +
        `server.listen(0, '127.0.0.1', () => {\n` +
        `  http.get('http://127.0.0.1:' + server.address().port + '/order').on('error', () => {});\n` +
        `});\n`;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      expect(printed(result.stderr)).toBe(printed(plain.stderr));
      noFrameOfOurs(result.stderr);
      expect(messages()).toEqual(['the order is missing']);
    });
  });

  it('reports from TypeScript that Bun runs as it is, with its lines', async () => {
    const script =
      setUp() +
      `interface Order {\n` +
      `  id: string;\n` +
      `  total: number;\n` +
      `}\n` +
      `function charge(order: Order): never {\n` +
      `  throw new Error(\`could not charge order \${order.id}\`);\n` +
      `}\n` +
      `setTimeout(() => charge({ id: 'o-1', total: 12 }), 10);\n`;
    const result = await run(script, { ext: 'ts' });
    const plain = await run(without(script), { ext: 'ts' });

    expect(plain.code).toBe(1);
    expect(result.code).toBe(1);
    expect(printed(result.stderr)).toBe(printed(plain.stderr));
    expect(messages()).toEqual(['could not charge order o-1']);
    // The line in the TypeScript file, not in what Bun made of it.
    expect(received[0].body.stack).toMatch(/at charge \(.*case-[a-z0-9]+\.ts:14:\d+\)/);
  });

  /** Wait until `done` says so, for a few seconds at most. */
  async function waitFor(done: () => boolean) {
    const until = Date.now() + 5000;
    while (!done() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
  }

});
