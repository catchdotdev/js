import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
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
  /** How long the sink takes over its first answer. */
  let firstAnswerAfterMs = 0;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'catchdev-crash-'));
    sink = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const first = received.length === 0;
        received.push({ at: Date.now(), body: JSON.parse(raw) });
        if (answers) {
          setTimeout(() => res.writeHead(200).end(), first ? firstAnswerAfterMs : 0);
        }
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
    firstAnswerAfterMs = 0;
  });

  const sinkUrl = () => `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;
  const setUp = () =>
    `import { init, log } from ${JSON.stringify(core)};\n` +
    `init('test-key', '1.0.0', 'test', '${sinkUrl()}');\n`;
  /** A listener that says what it was given and lets the process carry on. */
  const saw = `(error) => console.log('app saw: ' + error.message)`;

  /** Run a script in its own process and say how it ended. */
  function run(
    script: string,
    flags: string[] = [],
    env: Record<string, string> = {},
  ): Promise<{ code: number | null; stderr: string; stdout: string; ms: number; endedAt: number }> {
    const file = path.join(dir, `case-${Math.random().toString(36).slice(2)}.mjs`);
    writeFileSync(file, script);
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...flags, file], {
        // Not this process's own options: Jest runs with flags of its own.
        env: { ...process.env, NODE_OPTIONS: '', ...env },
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
    // Both of Node's warnings: the rejection, and what to do about it.
    expect(result.stderr.match(/UnhandledPromiseRejectionWarning: /g)).toHaveLength(2);
    expect(result.stderr).toContain('UnhandledPromiseRejectionWarning: Error: fails the script');
    expect(result.stderr).toContain('(rejection id: 1)');
    expect(messages()).toEqual(['fails the script']);
  });

  it('warns in that mode about a reason that cannot be made into text', async () => {
    // `String()` of an object with no prototype throws. Thrown from this
    // package's listener, that ended a process Node only warns in.
    const result = await run(
      setUp() +
        `Promise.reject(Object.create(null));\n` +
        `setTimeout(() => { console.log('still here'); }, 400);\n`,
      ['--unhandled-rejections=warn-with-error-code'],
    );

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(1);
    expect(result.stderr.match(/UnhandledPromiseRejectionWarning: /g)).toHaveLength(2);
    expect(result.stderr).not.toContain('TypeError');
  });

  it('ends at once in strict mode when the app listens for rejections, as Node does', async () => {
    // In this mode Node raises a rejection as an exception first and tells the
    // listeners for rejections only if the process is still there. Held back
    // for the report, it was: the app's listener ran, which it never does
    // without this package, and here it changed the exit code.
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `process.on('unhandledRejection', () => { console.log('listener ran'); process.exit(2); });\n` +
        `Promise.reject(new Error('strict, with a listener'));\n`,
      ['--unhandled-rejections=strict'],
    );

    expect(result.code).toBe(1);
    expect(result.stdout).not.toContain('listener ran');
    expect(result.stderr).toContain('Error: strict, with a listener');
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

  it('reports each rejection in strict mode in a process the app keeps alive', async () => {
    // Node calls the listener from inside its handling of rejections here, and
    // a request started from in there made the second rejection end the
    // process with a failed assertion. The report starts a turn later.
    const result = await run(
      setUp() +
        `process.on('uncaughtException', ${saw});\n` +
        `Promise.reject(new Error('first'));\n` +
        `setTimeout(() => Promise.reject(new Error('second')), 200);\n` +
        `setTimeout(() => process.exit(0), 900);\n`,
      ['--unhandled-rejections=strict'],
    );

    expect(result.stderr).not.toContain('Assertion failed');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('app saw: first');
    expect(result.stdout).toContain('app saw: second');
    expect(messages()).toEqual(['first', 'second']);
    // Node's own warning is still printed: nothing here listens in its place.
    expect(result.stderr).toContain('UnhandledPromiseRejectionWarning');
  });

  it('takes the mode from NODE_OPTIONS as Node does: quoted or not, and at startup only', async () => {
    const keepsRunning =
      setUp() +
      `Promise.reject(new Error('only a warning'));\n` +
      `setTimeout(() => { console.log('still here'); }, 400);\n`;

    const quoted = await run(keepsRunning, [], {
      NODE_OPTIONS: '"--unhandled-rejections=warn"',
    });
    expect(quoted.stdout).toContain('still here');
    expect(quoted.code).toBe(0);

    // The app changes the variable for the processes it starts. That does not
    // change the mode this process was started in.
    const changedLater = await run(
      `process.env.NODE_OPTIONS = '--max-old-space-size=256';\n` + keepsRunning,
      [],
      { NODE_OPTIONS: '--unhandled-rejections=warn' },
    );
    expect(changedLater.stdout).toContain('still here');
    expect(changedLater.code).toBe(0);

    const setLater = await run(
      `process.env.NODE_OPTIONS = '--unhandled-rejections=none';\n` +
        setUp() +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('default mode'));\n`,
    );
    expect(setLater.code).toBe(1);
  });

  it('understands the mode given as two arguments', async () => {
    const result = await run(
      setUp() +
        `Promise.reject(new Error('two arguments'));\n` +
        `setTimeout(() => { console.log('still here'); }, 400);\n`,
      ['--unhandled-rejections', 'warn'],
    );

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['two arguments']);
  });

  it('hands every rejection to an app that listens for uncaught exceptions, and goes on reporting', async () => {
    // Without this package Node raises each rejection as an uncaught exception
    // and the app's listener gets it. Handing the first one back used to take
    // this package's own listener away for good: later rejections never
    // reached the app, and later exceptions were not reported.
    const result = await run(
      setUp() +
        `process.on('uncaughtException', ${saw});\n` +
        `Promise.reject(new Error('first'));\n` +
        `setTimeout(() => Promise.reject(new Error('second')), 300);\n` +
        `setTimeout(() => { throw new Error('third'); }, 600);\n` +
        `setTimeout(() => process.exit(0), 1200);\n`,
    );

    expect(result.code).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual([
      'app saw: first',
      'app saw: second',
      'app saw: third',
    ]);
    expect(messages()).toEqual(['first', 'second', 'third']);
  });

  it('passes every one of many rejections on, and still keeps to the limit', async () => {
    const result = await run(
      setUp() +
        `let seen = 0;\n` +
        `process.on('uncaughtException', () => { seen += 1; });\n` +
        `let made = 0;\n` +
        `const timer = setInterval(() => {\n` +
        `  if (++made > 300) { clearInterval(timer); setTimeout(() => { console.log('app saw ' + seen); process.exit(0); }, 400); return; }\n` +
        `  Promise.reject(new Error('again'));\n` +
        `}, 1);\n`,
    );

    expect(result.stdout).toContain('app saw 300');
    expect(received.length).toBe(120);
  });

  it('goes on listening when something else starts to while the report is on its way', async () => {
    firstAnswerAfterMs = 1000;
    const result = await run(
      setUp() +
        `setTimeout(() => { throw new Error('first'); }, 10);\n` +
        // Added while this package waits for its report: the error it throws
        // again lands here, and the process lives on.
        `setTimeout(() => process.on('uncaughtException', ${saw}), 300);\n` +
        `setTimeout(() => { throw new Error('later'); }, 1600);\n` +
        `setTimeout(() => process.exit(0), 2400);\n`,
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('app saw: first');
    expect(result.stdout).toContain('app saw: later');
    expect(messages()).toEqual(['first', 'later']);
  });

  it("reports once a rejection that the app's own listener throws again, and waits for that report", async () => {
    firstAnswerAfterMs = 600;
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `process.on('unhandledRejection', (error) => { throw error; });\n` +
        `Promise.reject(new Error('thrown again by the app'));\n`,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: thrown again by the app');
    expect(messages()).toEqual(['thrown again by the app']);
    // The process did not go before the report was answered.
    expect(result.ms).toBeGreaterThanOrEqual(600);
  });

  it('leaves a rejection to a listener the app added with once(), before init()', async () => {
    // A listener added with once() has removed itself by the time a later
    // listener runs. Counted then, this package was the only one left, and it
    // ended a process the app had just handled the rejection for.
    const result = await run(
      `process.once('unhandledRejection', ${saw});\n` +
        setUp() +
        `Promise.reject(new Error('handled once'));\n` +
        `setTimeout(() => { console.log('still here'); process.exit(0); }, 400);\n`,
    );

    expect(result.stdout).toContain('app saw: handled once');
    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['handled once']);
  });

  it('says what kind of thing a promise was rejected with, not what was in it', async () => {
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject({ password: 'hunter2' });\n`,
    );

    expect(result.code).toBe(1);
    // What Node says for a rejection that is not an Error...
    expect(result.stderr).toContain('ERR_UNHANDLED_REJECTION');
    expect(result.stderr).toContain('The promise rejected with the reason');
    // ...without the object's contents, in the app's log or in the report.
    expect(result.stderr).not.toContain('hunter2');
    expect(JSON.stringify(received)).not.toContain('hunter2');
    expect(received).toHaveLength(1);
  });

  it("reports a crash even when the minute's allowance is spent", async () => {
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `for (let i = 0; i < 200; i++) await log('burst ' + i, 'app.js');\n` +
        `setTimeout(() => { throw new Error('the crash after the burst'); }, 300);\n`,
    );

    expect(result.code).toBe(1);
    expect(messages().filter((message) => message.startsWith('burst'))).toHaveLength(120);
    expect(messages()).toContain('the crash after the burst');
  });

  it('ends the process with the domain module loaded', async () => {
    // Once that module is loaded, Node puts a listener of its own in front of
    // any other. Taken for the app's, it would keep a crashed process up.
    const result = await run(
      `import 'node:domain';\n` +
        setUp() +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('with domain loaded'); }, 10);\n`,
    );

    expect(result.code).toBe(1);
    expect(messages()).toEqual(['with domain loaded']);
  });

  it('is not a listener for uncaught exceptions while nothing has crashed', async () => {
    // Others decide what to do by counting the listeners (see the two tests
    // below). One of this package's that is always there is counted too.
    const result = await run(
      setUp() +
        `console.log('listeners: ' + process.listeners('uncaughtException').length);\n`,
    );

    expect(result.stdout).toContain('listeners: 0');
    expect(result.code).toBe(0);
  });

  it('leaves the ending to another crash reporter that asks the same question', async () => {
    // What Sentry's Node SDK does: it sends its own report and then ends the
    // process, unless a listener other than its own is registered, which it
    // takes for the app handling its own errors. Two reporters that counted
    // each other both stood back, and the crashed process stayed up.
    const otherReporter =
      `process.on('uncaughtException', function reporter() {\n` +
      `  const others = process.listeners('uncaughtException').filter((listener) => listener !== reporter);\n` +
      `  if (others.length === 0) setTimeout(() => process.exit(1), 300);\n` +
      `});\n`;
    for (const script of [otherReporter + setUp(), setUp() + otherReporter]) {
      received = [];
      const result = await run(
        script +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw new Error('beside another reporter'); }, 10);\n`,
      );

      expect(result.code).toBe(1);
      expect(messages()).toEqual(['beside another reporter']);
    }
  });

  it('lets a process manager end a crashed process and start it again', async () => {
    // What PM2 does in cluster mode: its listener logs the error and exits at
    // once, unless another listener is registered. Counted as that other
    // listener, this package left the crashed process up, with nothing to
    // restart it.
    const manager =
      `process.on('uncaughtException', function managed(error) {\n` +
      `  console.error('manager saw: ' + error.message);\n` +
      `  const others = process.listeners('uncaughtException').filter((listener) => listener !== managed);\n` +
      `  if (others.length === 0) process.exit(1);\n` +
      `});\n`;
    for (const script of [manager + setUp(), setUp() + manager]) {
      const result = await run(
        script +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw new Error('under a process manager'); }, 10);\n`,
      );

      expect(result.code).toBe(1);
      expect(result.stderr.match(/manager saw: under a process manager/g)).toHaveLength(1);
      expect(result.ms).toBeLessThan(1500);
    }
  });

  it('reports what Node raises, and leaves alone an event the app emits by hand', async () => {
    const result = await run(
      setUp() +
        `process.on('uncaughtException', ${saw});\n` +
        `process.emit('uncaughtException', new Error('emitted by hand'));\n` +
        `setTimeout(() => { throw new Error('thrown later'); }, 200);\n` +
        `setTimeout(() => process.exit(0), 700);\n`,
    );

    expect(result.stdout.trim().split('\n')).toEqual([
      'app saw: emitted by hand',
      'app saw: thrown later',
    ]);
    expect(messages()).toEqual(['thrown later']);
  });

  it('does not end a process over an event emitted by hand that nobody listens for', async () => {
    // Node tells whoever emitted it that nobody was listening, and carries on.
    // A listener of this package's took the event for a crash and ended the
    // process.
    const result = await run(
      setUp() +
        `console.log('heard: ' + process.emit('uncaughtException', new Error('emitted by hand')));\n` +
        `setTimeout(() => console.log('still here'), 300);\n`,
    );

    expect(result.stdout).toContain('heard: false');
    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(messages()).toEqual([]);
  });

  it("leaves a promise library's own rejections to the library", async () => {
    // Bluebird and Q raise `unhandledRejection` on the process themselves, for
    // their own promises, and carry on when nobody listens (Bluebird prints
    // the rejection). Taken for one of Node's, the rejection was thrown back
    // as an uncaught exception, and the process ended.
    const result = await run(
      setUp() +
        `const reason = new Error('rejected in a promise library');\n` +
        // What Bluebird does: tell the process, and print if nobody listened.
        `const heard = process.emit('unhandledRejection', reason, { then() {} });\n` +
        `if (!heard) console.error('Unhandled rejection ' + reason.stack);\n` +
        `setTimeout(() => console.log('still here'), 400);\n`,
    );

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['rejected in a promise library']);
    // The line is still printed, once: by this package, whose listener is why
    // the library did not.
    expect(
      result.stderr.match(/Unhandled rejection Error: rejected in a promise library/g),
    ).toHaveLength(1);
  });

  it('passes on an error made in another realm as it is', async () => {
    // Node passes on any reason that has a stack of its own. An error from a
    // `vm` context is not an `instanceof Error` here, and used to be replaced
    // by a wrapper that had lost its message and its stack.
    const result = await run(
      `import vm from 'node:vm';\n` +
        setUp() +
        `process.on('uncaughtException', (error) => {\n` +
        `  console.log('app got: ' + error.name + ': ' + error.message);\n` +
        `  setTimeout(() => process.exit(5), 300);\n` +
        `});\n` +
        `Promise.reject(vm.runInNewContext('new Error("from another realm")'));\n`,
    );

    expect(result.stdout).toContain('app got: Error: from another realm');
    expect(result.code).toBe(5);
    expect(messages()).toEqual(['from another realm']);
    expect(received[0].body.stack).toContain('Error: from another realm');
  });

  it('reports a rejection as often as it happened, when one error is rejected twice', async () => {
    const result = await run(
      setUp() +
        `process.on('uncaughtException', ${saw});\n` +
        `const failed = Promise.reject(new Error('one error, two branches'));\n` +
        `failed.then(() => {});\n` +
        `failed.then(() => {});\n` +
        `setTimeout(() => process.exit(0), 600);\n`,
    );

    expect(result.stdout.match(/app saw: one error, two branches/g)).toHaveLength(2);
    expect(messages()).toEqual(['one error, two branches', 'one error, two branches']);
  });

  it('reports a crash with an error that was rejected, and handled, a while before', async () => {
    // A rejection that comes round again as an exception in the same turn is
    // one event. The same error object thrown later is another.
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `const reused = new Error('seen before');\n` +
        `process.once('unhandledRejection', () => {});\n` +
        `Promise.reject(reused);\n` +
        `setTimeout(() => { throw reused; }, 300);\n`,
    );

    expect(result.code).toBe(1);
    expect(messages()).toEqual(['seen before', 'seen before']);
  });

  // Next.js 16 puts a handler of its own in front of every listener for
  // unhandled rejections, and keeps the server running when one happens.
  const nextSixteen = (() => {
    try {
      return createRequire(
        path.resolve(process.cwd(), '../next-browser-test-v16/package.json'),
      ).resolve('next/dist/server/node-environment-extensions/unhandled-rejection.external.js');
    } catch {
      return undefined;
    }
  })();
  (nextSixteen && existsSync(nextSixteen) ? it : it.skip)(
    "reports under Next.js 16's own handling of rejections, and leaves the server running",
    async () => {
      // Next answers listeners() for the listeners it holds, but not
      // listenerCount(): counted that way, this package took itself for the
      // only one, threw the rejection again, and stopped reporting.
      const result = await run(
        `import { createRequire } from 'node:module';\n` +
          `createRequire(import.meta.url)(${JSON.stringify(nextSixteen)});\n` +
          setUp() +
          `Promise.reject(new Error('first in a route'));\n` +
          `setTimeout(() => Promise.reject(new Error('second in a route')), 200);\n` +
          `setTimeout(() => { console.log('still serving'); process.exit(0); }, 700);\n`,
      );

      expect(result.stdout).toContain('still serving');
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['first in a route', 'second in a route']);
      // Next prints a rejection nobody else listens for. It still gets printed.
      expect(result.stderr).toContain('Unhandled Rejection:');
      expect(result.stderr).toContain('first in a route');
    },
  );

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

  it('ends the process, and reports once per destination, when two copies of the package are loaded', async () => {
    // Two versions in node_modules is enough. Each copy used to take the other
    // for the app's own listener, report, and leave the crashed process up.
    // (Two files, because loading the same file twice gives one copy.)
    const built = path.resolve(process.cwd(), '../core/dist/cjs/node/index.js');
    const [first, second] = ['copy-one.cjs', 'copy-two.cjs'].map((name) => {
      copyFileSync(built, path.join(dir, name));
      return pathToFileURL(path.join(dir, name)).href;
    });
    const twoCopies = (secondKey: string) =>
      `import one from ${JSON.stringify(first)};\n` +
      `import two from ${JSON.stringify(second)};\n` +
      `if (one.init === two.init) throw new Error('one copy, not two');\n` +
      `one.init('test-key', '1.0.0', 'test', '${sinkUrl()}');\n` +
      `two.init('${secondKey}', '1.0.0', 'test', '${sinkUrl()}');\n` +
      `setInterval(() => {}, 60000);\n` +
      `setTimeout(() => { throw new Error('two copies'); }, 10);\n`;

    // Set up alike (the app and one of its dependencies both call init): the
    // crash is one event, not one per copy.
    const alike = await run(twoCopies('test-key'));
    expect(alike.code).toBe(1);
    expect(alike.stderr).toContain('Error: two copies');
    expect(received.map((event) => event.body.key)).toEqual(['test-key']);

    // Set up for two apps: each gets its report.
    received = [];
    const apart = await run(twoCopies('another-key'));
    expect(apart.code).toBe(1);
    expect(received.map((event) => event.body.key).sort()).toEqual([
      'another-key',
      'test-key',
    ]);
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
