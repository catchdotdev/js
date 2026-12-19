import { jest } from '@jest/globals';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
// Each case starts one process or several, and some wait out the two seconds
// the package gives a report. Jest's five seconds per test is not much on a
// slow machine; a process that never ends is stopped after fifteen (see `run`).
jest.setTimeout(30000);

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

  type Ended = {
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: string;
    stdout: string;
    ms: number;
    endedAt: number;
  };

  // Every process started here, so that none outlives the tests: one that a
  // defect leaves running would otherwise run for good.
  const started = new Set<ReturnType<typeof spawn>>();
  afterAll(() => {
    for (const child of started) child.kill('SIGKILL');
  });

  /** Run a script in its own process and say how it ended. */
  function run(
    script: string,
    flags: string[] = [],
    env: Record<string, string> = {},
    runtime: string = process.execPath,
  ): Promise<Ended> {
    const file = path.join(dir, `case-${Math.random().toString(36).slice(2)}.mjs`);
    writeFileSync(file, script);
    const began = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(runtime, [...flags, file], {
        // Not this process's own options: Jest runs with flags of its own.
        env: { ...process.env, NODE_OPTIONS: '', ...env },
      });
      started.add(child);
      let stderr = '';
      let stdout = '';
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.stdout.on('data', (chunk) => (stdout += chunk));
      const stuck = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`still running after 15 s\n${stderr}`));
      }, 15000);
      child.on('close', (code, signal) => {
        clearTimeout(stuck);
        started.delete(child);
        resolve({ code, signal, stderr, stdout, ms: Date.now() - began, endedAt: Date.now() });
      });
    });
  }

  /**
   * The same script without this package: what the process does by itself.
   * `setUp()` is what loads the package, so a script is written once and run
   * both ways.
   */
  const without = (script: string) => script.replace(setUp(), '\n\n');
  /** What a process printed, without what differs from one run to the next. */
  const steady = (text: string) =>
    text.replace(/case-[a-z0-9]+\.mjs/g, 'case.mjs').replace(/\(node:\d+\)/g, '(node)');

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
    const flag = ['--unhandled-rejections=warn'];
    const script =
      setUp() +
      `Promise.reject(new Error('only a warning'));\n` +
      `Promise.reject('not an error');\n` +
      // One of Node's own errors, whose first line carries its code.
      `try { Buffer.alloc(-1); } catch (error) { Promise.reject(error); }\n` +
      `setTimeout(() => { console.log('still here'); }, 400);\n`;
    const result = await run(script, flag);
    const plain = await run(without(script), flag);

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    // Node's warnings, as they are without this package: the reports are made
    // from them.
    expect(steady(result.stderr)).toBe(steady(plain.stderr));
    expect(messages().slice(0, 2)).toEqual(['only a warning', 'not an error']);
    // The message as the error has it, without its name and code in front.
    expect(messages()[2]).toMatch(/^The value of "size" is out of range/);
    expect(received[0].body.stack).toContain('Error: only a warning\n    at ');
    expect(received[2].body.stack).toContain('RangeError [ERR_OUT_OF_RANGE]');
  });

  it('reports a rejection once where Node warns and the app listens as well', async () => {
    // There Node warns about a rejection and tells the listeners too. That is
    // one event, whichever way this package comes to know of it.
    const result = await run(
      setUp() +
        `process.once('unhandledRejection', ${saw});\n` +
        `Promise.reject(new Error('heard by the app'));\n` +
        `Promise.reject(new Error('heard by nobody'));\n` +
        `setTimeout(() => {\n` +
        `  process.on('unhandledRejection', ${saw});\n` +
        `  Promise.reject(new Error('heard by the app again'));\n` +
        `}, 100);\n` +
        `setTimeout(() => { console.log('still here'); }, 400);\n`,
      ['--unhandled-rejections=warn'],
    );

    expect(result.stdout).toContain('still here');
    expect(result.stdout).toContain('app saw: heard by the app\n');
    expect(result.stdout).not.toContain('app saw: heard by nobody');
    expect(messages()).toEqual(['heard by the app', 'heard by nobody', 'heard by the app again']);
  });

  it('says nothing, and hears nothing, where Node was told to ignore rejections', async () => {
    // In this mode Node tells the listeners for rejections and nobody else. A
    // listener of this package's that was always there was counted by whatever
    // asks whether anybody listens: a promise library then kept its own
    // rejections to itself. So this package is told only when the app is.
    const flag = ['--unhandled-rejections=none'];
    const script =
      setUp() +
      `Promise.reject(new Error('ignored by Node'));\n` +
      `setTimeout(() => { console.log('still here'); }, 400);\n`;
    const result = await run(script, flag);

    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(messages()).toEqual([]);

    const heard = await run(script.replace(`Promise.reject`, `process.on('unhandledRejection', ${saw});\nPromise.reject`), flag);
    expect(heard.stdout).toContain('app saw: ignored by Node');
    expect(heard.stderr).toBe('');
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
    expect(received[0].body.stack).toContain('Error: fails the script\n    at ');

    // To the letter, for errors and for anything else: Node numbers the
    // rejections it warns about and says what kind of thing each reason was,
    // and a copy of that got both wrong.
    const script =
      setUp() +
      `const unheard = Promise.reject(new Error('handled later'));\n` +
      `unheard.catch(() => {});\n` +
      `for (const reason of [new Error('an error'), [1, 2], () => 1, new Date(0), 'text']) Promise.reject(reason);\n` +
      `setTimeout(() => { console.log('still here'); }, 400);\n`;
    const flag = ['--unhandled-rejections=warn-with-error-code'];
    const withIt = await run(script, flag);
    const plain = await run(without(script), flag);
    expect(steady(withIt.stderr)).toBe(steady(plain.stderr));
    expect(withIt.code).toBe(plain.code);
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
    // Not reported, and the README says so: the process ends in the turn the
    // rejection is raised in, and a report cannot start from in there.
    expect(messages()).toEqual([]);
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

    // The quotes may stand anywhere in an argument: Node drops them all. Read
    // as some mode there is none of, nothing was reported.
    received = [];
    const valueQuoted = await run(keepsRunning, [], {
      NODE_OPTIONS: '--max-old-space-size=256 --unhandled-rejections="warn"',
    });
    expect(valueQuoted.stdout).toContain('still here');
    expect(valueQuoted.code).toBe(0);
    expect(messages()).toEqual(['only a warning']);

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

  it("reports once a reason that is no error when the app's own listener throws it again", async () => {
    // Rejections that may come round as exceptions were remembered by the
    // object they are. A string, a number or nothing at all thrown again was
    // not known for the rejection just reported, and was reported twice.
    const script =
      setUp() +
      `process.on('unhandledRejection', (reason) => { throw reason; });\n` +
      `process.on('uncaughtException', (error) => console.log('app saw: ' + String(error)));\n` +
      `Promise.reject('timeout');\n` +
      `setTimeout(() => Promise.reject(503), 100);\n` +
      `setTimeout(() => Promise.reject(), 200);\n` +
      `setTimeout(() => process.exit(0), 600);\n`;
    const result = await run(script);
    const plain = await run(without(script));

    expect(plain.stdout).toBe('app saw: timeout\napp saw: 503\napp saw: undefined\n');
    expect(result.stdout).toBe(plain.stdout);
    expect(received).toHaveLength(3);
    expect(messages().slice(0, 2)).toEqual(['timeout', '503']);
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

    // That listener of Node's is there whenever any other is, this package's
    // own included (for a moment, after a monitor event that code emitted by
    // hand). A crash in that moment is still nobody's but Node's.
    received = [];
    const rightAfter = await run(
      `import 'node:domain';\n` +
        setUp() +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => {\n` +
        `  process.emit('uncaughtExceptionMonitor', new Error('not thrown'), 'uncaughtException');\n` +
        `  throw new Error('thrown right after');\n` +
        `}, 10);\n`,
    );
    expect(rightAfter.code).toBe(1);
    expect(rightAfter.stderr).toContain('Error: thrown right after');
    expect(messages()).toEqual(['thrown right after']);
  });

  it('goes on as Node does where the listeners cannot be looked at', async () => {
    // This package asks who else is listening from where Node deals with a
    // crash. An error thrown in there ends the process with exit code 7 and
    // that error, in place of the app's own.
    const replaced = `process.listeners = () => { throw new Error('listeners() was replaced'); };\n`;
    const crashed = await run(
      setUp() +
        replaced +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the real error'); }, 10);\n`,
    );
    expect(crashed.code).toBe(1);
    expect(crashed.stderr).toContain('Error: the real error');
    expect(crashed.stderr).not.toContain('listeners() was replaced');

    const rejected = await run(
      setUp() +
        replaced +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('the real rejection'));\n`,
    );
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toContain('Error: the real rejection');
    expect(rejected.stderr).not.toContain('listeners() was replaced');
    expect(messages()).toEqual(['the real error', 'the real rejection']);

    // Whatever else fails in there: the app's error is the one Node ends on.
    const broken = await run(
      setUp() +
        `process.hasUncaughtExceptionCaptureCallback = () => { throw new Error('this was replaced too'); };\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('still the real error'); }, 10);\n`,
    );
    expect(broken.code).toBe(1);
    expect(broken.stderr).toContain('Error: still the real error');
    expect(broken.stderr).not.toContain('this was replaced too');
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

  // Bluebird and Q raise `unhandledRejection` on the process themselves, for
  // their own promises, and carry on when nobody listens (Bluebird prints the
  // rejection, Q says nothing). zone.js does the same, and its promises pass
  // for Node's own when asked what they are ("[object Promise]").
  const libraryRejection = (print: string) =>
    `class LibraryPromise { get [Symbol.toStringTag]() { return 'Promise'; } then() {} }\n` +
    `const reason = new Error('rejected in a promise library');\n` +
    `const heard = process.emit('unhandledRejection', reason, new LibraryPromise());\n` +
    `console.log('heard: ' + heard);\n` +
    `if (!heard) { ${print} }\n` +
    `setTimeout(() => console.log('still here'), 400);\n`;

  it("leaves a promise library's own rejections to the library", async () => {
    // Taken for one of Node's, the rejection was thrown back as an uncaught
    // exception, and the process ended. And this package's listener was why
    // the library printed nothing, so it printed the line in the library's
    // place: also for libraries that print nothing.
    for (const print of [`console.error('Unhandled rejection ' + reason.stack);`, ``]) {
      const script = setUp() + libraryRejection(print);
      const result = await run(script);
      const plain = await run(without(script));

      expect(result.stdout).toContain('heard: false');
      expect(result.stdout).toContain('still here');
      expect(result.code).toBe(0);
      // Whatever the library prints, and nothing else.
      expect(steady(result.stderr)).toBe(steady(plain.stderr));
      expect(result.stdout).toBe(plain.stdout);
    }
    // Nobody was listening, so there was nothing to hear: not reported.
    expect(messages()).toEqual([]);
  });

  it("reports a promise library's rejection when the app listens for rejections", async () => {
    const result = await run(
      setUp() +
        `process.on('unhandledRejection', ${saw});\n` +
        libraryRejection(`console.error('Unhandled rejection ' + reason.stack);`),
    );

    expect(result.stdout).toContain('app saw: rejected in a promise library');
    expect(result.stdout).toContain('heard: true');
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['rejected in a promise library']);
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
    // Also in "strict" mode, where a rejection that was raised is kept for a
    // moment, in case the app's listener for rejections throws it again: a
    // second rejection with the same error is not that.
    for (const flags of [[], ['--unhandled-rejections=strict']]) {
      received = [];
      const result = await run(
        setUp() +
          `process.on('uncaughtException', ${saw});\n` +
          `const failed = Promise.reject(new Error('one error, two branches'));\n` +
          `failed.then(() => {});\n` +
          `failed.then(() => {});\n` +
          `setTimeout(() => process.exit(0), 600);\n`,
        flags,
      );

      expect(result.stdout.match(/app saw: one error, two branches/g)).toHaveLength(2);
      expect({ flags, reported: messages() }).toEqual({
        flags,
        reported: ['one error, two branches', 'one error, two branches'],
      });
    }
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

      // Whichever of the two is set up first, and with a listener of the app's
      // that comes and goes: each rejection is printed as often as without
      // this package, and reported once.
      const app =
        `Promise.reject(new Error('first in a route'));\n` +
        `setTimeout(() => {\n` +
        `  const listener = ${saw};\n` +
        `  process.on('unhandledRejection', listener);\n` +
        `  Promise.reject(new Error('second, with a listener'));\n` +
        `  setTimeout(() => { process.removeListener('unhandledRejection', listener); Promise.reject(new Error('third, listener gone')); }, 100);\n` +
        `}, 150);\n` +
        `setTimeout(() => { console.log('still serving'); process.exit(0); }, 700);\n`;
      const loadNext =
        `import { createRequire } from 'node:module';\n` +
        `createRequire(import.meta.url)(${JSON.stringify(nextSixteen)});\n`;
      for (const [script, plainScript] of [
        [loadNext + setUp() + app, loadNext + app],
        // (Imports run first, so "after" here means required from the code.)
        [setUp() + loadNext.replace('import { createRequire }', 'import { createRequire as load }').replace('createRequire(import.meta.url)', 'load(import.meta.url)') + app, loadNext + app],
      ]) {
        received = [];
        const beside = await run(script);
        const plain = await run(plainScript);
        const lines = (text: string) => text.split('\n').filter((line) => !/^\s+at /.test(line));
        expect(lines(beside.stderr)).toEqual(lines(plain.stderr));
        expect(beside.stdout).toBe(plain.stdout);
        expect(messages()).toEqual([
          'first in a route',
          'second, with a listener',
          'third, listener gone',
        ]);
      }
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

  it("tells a worker thread's parent about the error also when the worker ends itself while it is reported", async () => {
    // Without the package the crash ends the worker at once, and what the
    // program had queued never runs. With it, the worker runs on while the
    // report leaves, and ends itself: later, or in the crash's own turn.
    firstAnswerAfterMs = 1500;
    const worker = path.join(dir, 'worker-that-exits.mjs');
    const parent =
      `import { Worker } from 'node:worker_threads';\n` +
      `const worker = new Worker(${JSON.stringify(worker)});\n` +
      `worker.on('error', (error) => console.log('parent heard: ' + error.message));\n` +
      `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n`;
    const crash = `setTimeout(() => { throw new Error('failed in the worker'); }, 10);\n`;
    for (const [ends, reported] of [
      [`setTimeout(() => process.exit(0), 300);\n`, ['failed in the worker']],
      [`setTimeout(() => process.exit(5), 10);\n`, undefined],
    ] as const) {
      const body = `setInterval(() => {}, 60000);\n` + crash + ends;
      writeFileSync(worker, body);
      const plain = await run(parent);
      received = [];
      writeFileSync(worker, setUp() + body);
      const result = await run(parent);

      expect(plain.stdout).toBe('parent heard: failed in the worker\nworker exit code: 1\n');
      expect(result.stdout).toBe(plain.stdout);
      expect(result.stderr).toBe(plain.stderr);
      expect(result.code).toBe(0);
      // Ended in the crash's own turn, the report may not have left.
      if (reported) expect(messages()).toEqual(reported);
    }
  });

  it("tells a worker thread's parent about the error also when the worker's code catches what process.exit() throws while it is reported", async () => {
    // The package ends such a worker by throwing the crash from its listener
    // for 'exit', which process.exit() throws on to whoever called it. Code
    // that catches it there is handed the error (named in the README), and
    // the worker still ends with exit code 1, with its parent told.
    firstAnswerAfterMs = 1500;
    const worker = path.join(dir, 'worker-that-catches.mjs');
    const parent =
      `import { Worker } from 'node:worker_threads';\n` +
      `const worker = new Worker(${JSON.stringify(worker)});\n` +
      `worker.on('error', (error) => console.log('parent heard: ' + error.message));\n` +
      `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n` +
      `setTimeout(() => { console.log('the parent gave up'); process.exit(9); }, 5000).unref();\n`;
    const crash = `setInterval(() => {}, 60000);\nsetTimeout(() => { throw new Error('failed in the worker'); }, 10);\n`;
    for (const ends of [
      `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); } }, 300);\n`,
      `setTimeout(() => { Promise.resolve().then(() => process.exit(0)).catch((error) => console.log('caught: ' + error.message)); }, 300);\n`,
      `process.on('unhandledRejection', (reason) => console.log('a rejection: ' + reason.message));\n` +
        `setTimeout(async () => { await null; process.exit(0); }, 300);\n`,
      // A shutdown that ends the worker itself when it fails, as many do: a
      // second process.exit() tells no listener for 'exit', and the code it
      // was given would have been the worker's.
      `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); process.exit(0); } }, 300);\n`,
      `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); process.exit(4); } }, 300);\n`,
      `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); process.exit(); } }, 300);\n`,
      `setTimeout(async () => { try { await null; process.exit(0); } catch (error) { console.log('caught: ' + error.message); process.exit(4); } }, 300);\n`,
      `setTimeout(() => { try { process.exit(0); } finally { process.exit(2); } }, 300);\n`,
      `setTimeout(() => { try { process.exit(0); } catch (error) { console.log('caught: ' + error.message); process.exitCode = 3; } }, 300);\n`,
    ]) {
      received = [];
      writeFileSync(worker, setUp() + crash + ends);
      const result = await run(parent);

      expect(result.stdout).toContain('parent heard: failed in the worker\n');
      expect(result.stdout).toContain('worker exit code: 1\n');
      expect(result.stdout).not.toContain('the parent gave up');
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['failed in the worker']);
    }
  });

  it("tells a worker thread's parent of the error that ends it, when the worker's code throws its own over what process.exit() throws", async () => {
    // Its own error, with the crash as its cause, is what ends the worker
    // then: with exit code 1, as for any crash, and with the parent told of
    // it. And in strict mode, a rejection whose listener ends the worker:
    // Node 22.13 to 22.19 throw from queueMicrotask in such a listener, and
    // the parent heard of that instead of the crash.
    firstAnswerAfterMs = 1500;
    const worker = path.join(dir, 'worker-that-throws-its-own.mjs');
    const parent =
      `import { Worker } from 'node:worker_threads';\n` +
      `const worker = new Worker(${JSON.stringify(worker)});\n` +
      `worker.on('error', (error) => console.log('parent heard: ' + error.message + (error.cause ? ' (' + error.cause.message + ')' : '')));\n` +
      `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n` +
      `setTimeout(() => { console.log('the parent gave up'); process.exit(9); }, 5000).unref();\n`;
    const crash = `setInterval(() => {}, 60000);\nsetTimeout(() => { throw new Error('failed in the worker'); }, 10);\n`;
    for (const [ends, flags, heard] of [
      [
        `setTimeout(() => { try { process.exit(0); } catch (error) { throw new Error('shutdown failed', { cause: error }); } }, 300);\n`,
        [],
        'parent heard: shutdown failed (failed in the worker)\n',
      ],
      ...[1, 0].map(
        (code) =>
          [
            `process.on('unhandledRejection', (reason) => { console.log('a rejection: ' + reason.message); process.exit(${code}); });\n` +
              `setTimeout(() => { Promise.reject(new Error('a later rejection')); }, 300);\n`,
            ['--unhandled-rejections=strict'],
            'parent heard: failed in the worker\n',
          ] as const,
      ),
    ] as const) {
      received = [];
      writeFileSync(worker, setUp() + crash + ends);
      const result = await run(parent, [...flags]);

      expect(result.stdout).toContain(heard);
      expect(result.stdout).toContain('worker exit code: 1\n');
      expect(result.stdout).not.toContain('the parent gave up');
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['failed in the worker']);
    }
  });

  it("runs a worker's listener for 'exit' that came after the crash, and its parent then hears only of the exit code", async () => {
    // Thrown from a listener for 'exit', the error would keep the ones after
    // it from running. One that the app added after the crash runs, and the
    // worker ends with exit code 1, as without the package.
    firstAnswerAfterMs = 1500;
    const worker = path.join(dir, 'worker-listening-late.mjs');
    const ran = path.join(dir, `late-exit-listener-${Math.random().toString(36).slice(2)}.txt`);
    writeFileSync(
      worker,
      setUp() +
        `import { writeFileSync } from 'node:fs';\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('failed in the worker'); }, 10);\n` +
        `setTimeout(() => process.on('exit', (code) => writeFileSync(${JSON.stringify(ran)}, 'ran with ' + code)), 50);\n` +
        `setTimeout(() => process.exit(0), 300);\n`,
    );
    const result = await run(
      `import { Worker } from 'node:worker_threads';\n` +
        `const worker = new Worker(${JSON.stringify(worker)});\n` +
        `worker.on('error', (error) => console.log('parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n`,
    );

    expect(readFileSync(ran, 'utf8')).toBe('ran with 0');
    expect(result.stdout).toBe('worker exit code: 1\n');
    expect(result.stderr).toContain('failed in the worker');
    expect(messages()).toEqual(['failed in the worker']);
  });

  it("ends a worker thread with exit code 1, and tells its parent of the crash, where a handler of signal-exit's throws as the worker ends itself while the crash is reported", async () => {
    // signal-exit runs its handlers from its own process.reallyExit, which
    // Node calls as it ends the worker over the crash that the package throws
    // from its listener for 'exit'. Node, left to itself, runs them as it
    // tells the listeners for 'exit', and ignores what they throw: here, what
    // one throws comes out of process.reallyExit, inside what Node ends the
    // worker with, and a throw there ends it with exit code 7. The package
    // calls signal-exit's process.reallyExit again, which runs its handlers
    // once and then ends the worker. (It ended with exit code 7.)
    firstAnswerAfterMs = 1500;
    const resolve = createRequire(path.join(process.cwd(), 'package.json')).resolve;
    const signalExit = JSON.stringify(pathToFileURL(resolve('signal-exit')).href);
    // signal-exit 4, which foreground-child brings into this repository.
    const signalExit4 = JSON.stringify(
      pathToFileURL(
        path.join(path.dirname(createRequire(resolve('foreground-child')).resolve('signal-exit')), '../mjs/index.js'),
      ).href,
    );
    const worker = path.join(dir, 'worker-with-signal-exit.mjs');
    const parent =
      `import { Worker } from 'node:worker_threads';\n` +
      `const worker = new Worker(${JSON.stringify(worker)});\n` +
      `worker.on('error', (error) => console.log('parent heard: ' + error.message));\n` +
      `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n`;
    const body =
      `onExit(() => { console.log('the handler runs'); throw new Error('the exit handler failed'); });\n` +
      `setInterval(() => {}, 60000);\n` +
      `setTimeout(() => { throw new Error('failed in the worker'); }, 10);\n` +
      `setTimeout(() => process.exit(0), 300);\n`;
    for (const library of [`import onExit from ${signalExit};\n`, `import { onExit } from ${signalExit4};\n`]) {
      writeFileSync(worker, library + body);
      const plain = await run(parent);
      received = [];
      writeFileSync(worker, library + setUp() + body);
      const result = await run(parent);

      expect(plain.stdout).toBe('the handler runs\nparent heard: failed in the worker\nworker exit code: 1\n');
      // What the worker logs reaches the parent's output in a turn of its
      // own, so the handler's line may come after the parent hears the crash.
      const lines = (text: string) => text.split('\n').sort();
      expect(lines(result.stdout)).toEqual(lines(plain.stdout));
      expect(result.stdout.endsWith('worker exit code: 1\n')).toBe(true);
      expect(result.stderr).toBe(plain.stderr);
      expect(result.code).toBe(0);
      expect(messages()).toEqual(['failed in the worker']);
    }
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

  it('ends the process when a second crash comes just as the first is handed back', async () => {
    // The listener that holds the process back was taken away when the wait
    // for the report was over, a turn before the error was thrown again. A
    // second crash in that turn put it back, for good: the error thrown again
    // was then "handled", the crashed process stayed up, and nothing was
    // printed. A burst of failing requests was enough.
    answers = false;
    const result = await run(
      setUp() +
        `setTimeout(() => {\n` +
        // A timer as long as the two seconds this package waits, started in
        // the same turn: Node runs it right behind the end of that wait.
        `  process.nextTick(() => setTimeout(() => { throw new Error('second'); }, 2000));\n` +
        `  throw new Error('first');\n` +
        `}, 10);\n` +
        `setTimeout(() => { console.log('STILL ALIVE'); process.exit(0); }, 3500);\n`,
    );

    expect(result.stdout).not.toContain('STILL ALIVE');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: first');
    // (The second crash is reported too, but the process ends in the same
    // turn: whether that report gets out is not for a test to say.)
    expect(messages()[0]).toBe('first');
  });

  it('ends with the first of two crashes, and reports both', async () => {
    // The second comes while the first is being reported. Without this
    // package the first had ended the process: it is the one handed back, and
    // its report the one that is waited for.
    firstAnswerAfterMs = 400;
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the first crash'); }, 10);\n` +
        `setTimeout(() => { throw new Error('the second crash'); }, 60);\n`,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: the first crash');
    expect(result.stderr).not.toContain('Error: the second crash');
    expect(messages()).toEqual(['the first crash', 'the second crash']);
    expect(result.ms).toBeGreaterThanOrEqual(400);
  });

  it('while it holds a crash back, leaves alone what the app emits by hand', async () => {
    firstAnswerAfterMs = 300;
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('the crash'); }, 10);\n` +
        `setTimeout(() => process.emit('uncaughtException', new Error('emitted by hand')), 60);\n`,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: the crash');
    expect(messages()).toEqual(['the crash']);
  });

  it('is no listener for long after a monitor event that no exception followed', async () => {
    // Emitted by hand, that event is not a crash. A listener put there for
    // one and left would be counted by everything that counts them.
    const result = await run(
      setUp() +
        `process.emit('uncaughtExceptionMonitor', new Error('not thrown'), 'uncaughtException');\n` +
        `setTimeout(() => console.log('listeners: ' + process.listeners('uncaughtException').length), 50);\n`,
    );

    expect(result.stdout).toContain('listeners: 0');
    expect(result.code).toBe(0);
    expect(messages()).toEqual([]);
  });

  it('lets an error thrown while the process is ending end it, as Node does', async () => {
    // There is no later turn of the event loop to hand the error back in.
    // Held back for the report, it was swallowed: exit code 0, nothing printed.
    const thrown = `process.on('exit', () => { throw new Error('thrown on the way out'); });\n`;
    for (const script of [
      setUp() + thrown,
      setUp() + thrown + `setInterval(() => {}, 1000);\nsetTimeout(() => process.exit(3), 20);\n`,
    ]) {
      const result = await run(script);
      const plain = await run(without(script));

      expect(result.stderr).toContain('Error: thrown on the way out');
      expect(result.code).toBe(plain.code);
      expect(result.code).not.toBe(0);
      expect(result.ms).toBeLessThan(1500);
    }
  });

  it('still ends as a crash when the program exits by itself while the report is on its way', async () => {
    // The program runs on while the report leaves, and a shutdown handler may
    // end it in that time. Without this package it had ended at the crash,
    // with the error printed and exit code 1.
    firstAnswerAfterMs = 1000;
    const script =
      setUp() +
      `process.on('exit', (code) => console.log('exit listener: ' + code));\n` +
      `setInterval(() => {}, 60000);\n` +
      `setTimeout(() => { throw new Error('crashed, then exited'); }, 10);\n` +
      `setTimeout(() => process.exit(0), 200);\n`;
    const result = await run(script);
    const plain = await run(without(script));

    expect(plain.code).toBe(1);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: crashed, then exited');
    expect(result.ms).toBeLessThan(900);
    // A listener for 'exit' is told the code the program gave (named in the
    // README).
    expect(plain.stdout).toBe('exit listener: 1\n');
    expect(result.stdout).toBe('exit listener: 0\n');
  });

  it('lets Node print an unhandled rejection, as it does', async () => {
    // The rejection goes back to Node as a rejection, so what is printed is
    // Node's own, to the letter. But for one thing: above an error, Node shows
    // the line of source that made it, as long as nothing has read the error's
    // stack. This package has, to report it, so Node shows a line of its own
    // (as it does when the app's own code has logged the error first).
    const sourceLine = /^[^\n]*\n[^\n]*\n\s*\^\n/;
    for (const [rejected, toTheLetter] of [
      [`new Error('nobody awaited this')`, false],
      [`{ not: 'an error' }`, true],
      [`'a string'`, true],
    ] as const) {
      const script =
        setUp() + `setInterval(() => {}, 60000);\n` + `Promise.reject(${rejected});\n`;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect(result.code).toBe(1);
      if (toTheLetter) {
        expect(steady(result.stderr)).toBe(steady(plain.stderr));
      } else {
        expect(steady(result.stderr).replace(sourceLine, '')).toBe(
          steady(plain.stderr).replace(sourceLine, ''),
        );
        expect(result.stderr).toMatch(/^node:internal\/process\/promises:\d+\n/);
      }
      // Nothing of this package's in what the app's logs get.
      expect(result.stderr).not.toContain('/core/dist/');
    }
    expect(messages()).toEqual(['nobody awaited this', '#<Object>', 'a string']);
  });

  it('passes a rejection on with the origin Node gives it', async () => {
    const script =
      setUp() +
      `process.on('uncaughtExceptionMonitor', (error, origin) => console.log('monitor: ' + origin));\n` +
      `process.on('uncaughtException', (error, origin) => console.log('listener: ' + origin + ', ' + error.constructor.name));\n` +
      `Promise.reject(new Error('where from'));\n` +
      `Promise.reject(42);\n` +
      `setTimeout(() => process.exit(0), 300);\n`;
    const result = await run(script);
    const plain = await run(without(script));

    expect(result.stdout).toBe(plain.stdout);
    // Both: the error as it is, and the error Node makes for a reason that is
    // none (whose class has had more than one name).
    expect(result.stdout.match(/listener: unhandledRejection, /g)).toHaveLength(2);
    expect(messages()).toEqual(['where from', '42']);
  });

  it('hands a strict-mode rejection back as the rejection it was', async () => {
    // Whoever watches sees a crash that was held back twice, and with the
    // origin Node gave it both times.
    const result = await run(
      setUp() +
        `process.on('uncaughtExceptionMonitor', (error, origin) => console.log('monitor: ' + origin));\n` +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('strict, and nobody listens'));\n`,
      ['--unhandled-rejections=strict'],
    );

    expect(result.code).toBe(1);
    expect(result.stdout).toBe('monitor: unhandledRejection\nmonitor: unhandledRejection\n');
    expect(result.stderr).toContain('Error: strict, and nobody listens');
  });

  it('ends as Node does when the program fails as it starts', async () => {
    // Node raises the failure of an ES module that is the program's entry
    // point as a rejection, in every mode and with whatever was thrown, and
    // not through its handling of rejections. Handed back as a rejection it
    // did not come back as that crash: a string came back wrapped in an error
    // this package took for a second crash, an error went to the app's
    // listener for rejections, and where Node only warns or ignores, nothing
    // came back at all. Each time the program ended with exit code 0.
    const cases: Array<[string, string[]]> = [
      [`const config = await Promise.reject('config.json: ENOENT');\n`, []],
      [`throw { code: 'E_CONFIG' };\n`, []],
      [`throw new Error('DATABASE_URL is not set');\n`, []],
      [
        `process.on('unhandledRejection', (reason) => console.log('app logs a rejection: ' + reason.message));\n` +
          `const db = await Promise.reject(new Error('connect ECONNREFUSED'));\n`,
        [],
      ],
      [`throw new Error('DATABASE_URL is not set');\n`, ['--unhandled-rejections=none']],
      [`throw new Error('DATABASE_URL is not set');\n`, ['--unhandled-rejections=warn']],
      [`throw new Error('DATABASE_URL is not set');\n`, ['--unhandled-rejections=warn-with-error-code']],
      [`throw new Error('DATABASE_URL is not set');\n`, ['--unhandled-rejections=strict']],
    ];
    for (const [fails, flags] of cases) {
      received = [];
      const script =
        setUp() + `setTimeout(() => console.log('STILL RUNNING'), 300);\n` + fails;
      const result = await run(script, flags);
      const plain = await run(without(script), flags);

      expect(plain.code).toBe(1);
      expect({ fails, flags, code: result.code }).toEqual({ fails, flags, code: 1 });
      expect(result.stdout).toBe(plain.stdout);
      // What Node prints is what it prints without the package, but for the
      // three lines above the error that say where it was last thrown from.
      const thrownFrom = /^\n?[^\n]*\n[^\n]*\n\s*\^+\n/;
      expect({ fails, flags, printed: steady(result.stderr).replace(thrownFrom, '') }).toEqual({
        fails,
        flags,
        printed: steady(plain.stderr).replace(thrownFrom, ''),
      });
      expect(received).toHaveLength(1);
    }
  });

  it("ends over a rejection where the global Promise is a promise library's", async () => {
    // zone.js replaces the global `Promise`, and so does an app that makes
    // Bluebird the global one. Such a library deals with the rejections of
    // its own promises itself: it prints them and tells Node nothing. A crash
    // handed back with `Promise.reject()` was one of those, and the crashed
    // program ran on, to end with exit code 0. (Seen with zone.js 0.15 and
    // Bluebird 3.7; this stands in for them.)
    const library =
      `const Native = Promise;\n` +
      `globalThis.Promise = class LibraryPromise extends Native {\n` +
      `  static reject(reason) {\n` +
      `    const promise = super.reject(reason);\n` +
      `    promise.catch(() => {});\n` +
      `    console.error('printed by the library: ' + reason.message);\n` +
      `    return promise;\n` +
      `  }\n` +
      `};\n`;
    for (const fails of [
      // An async function's promise is Node's own, whatever `Promise` is.
      `(async () => { throw new Error('rejected in an async function'); })();\n`,
      `throw new Error('failed as it started');\n`,
    ]) {
      received = [];
      const script =
        setUp() + library + `setTimeout(() => console.log('STILL RUNNING'), 600);\n` + fails;
      const result = await run(script);
      const plain = await run(without(script));

      expect(plain.code).toBe(1);
      expect({ fails, code: result.code }).toEqual({ fails, code: 1 });
      expect(result.stdout).toBe(plain.stdout);
      expect(result.stderr).not.toContain('printed by the library');
      expect(result.stderr).toMatch(/Error: (rejected in an async function|failed as it started)/);
      expect(received).toHaveLength(1);
    }
  });

  it('ends a program that fails as it starts, whatever it made of NODE_OPTIONS first', async () => {
    // The mode is read from NODE_OPTIONS when this package is loaded. An app
    // that has emptied the variable by then (for the processes it starts) is
    // taken to run in Node's default mode, where a crash that came as a
    // rejection goes back as one. Node, told to warn or to ignore, did not
    // raise it again, and the program that had failed ran on.
    for (const mode of ['warn', 'none']) {
      received = [];
      const loads =
        `const { init } = await import(${JSON.stringify(core)});\n` +
        `init('test-key', '1.0.0', 'test', '${sinkUrl()}');\n`;
      const script = (loading: string) =>
        `process.env.NODE_OPTIONS = '';\n` +
        loading +
        `setTimeout(() => console.log('STILL RUNNING'), 300);\n` +
        `throw new Error('failed as it started');\n`;
      const env = { NODE_OPTIONS: `--unhandled-rejections=${mode}` };
      const result = await run(script(loads), [], env);
      const plain = await run(script(''), [], env);

      expect(plain.code).toBe(1);
      expect({ mode, code: result.code }).toEqual({ mode, code: 1 });
      expect(result.stdout).toBe(plain.stdout);
      expect(result.stderr).toContain('Error: failed as it started');
      expect(messages()).toEqual(['failed as it started']);
    }
  });

  it("tells a worker's parent of a worker that fails as it starts, whatever the parent made of NODE_OPTIONS", async () => {
    // A worker thread is given its parent's copy of NODE_OPTIONS, and Node
    // goes on applying the mode the process was started in.
    const worker = path.join(dir, 'failing-worker.mjs');
    const fails =
      `setTimeout(() => console.log('WORKER STILL RUNNING'), 300);\n` +
      `throw new Error('the worker failed as it started');\n`;
    const parent =
      `import { Worker } from 'node:worker_threads';\n` +
      `process.env.NODE_OPTIONS = '';\n` +
      `const worker = new Worker(${JSON.stringify(worker)});\n` +
      `worker.on('error', (error) => console.log('parent heard: ' + error.message));\n` +
      `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n`;
    const env = { NODE_OPTIONS: '--unhandled-rejections=warn' };

    writeFileSync(worker, fails);
    const plain = await run(parent, [], env);
    writeFileSync(worker, setUp() + fails);
    const result = await run(parent, [], env);

    expect(plain.stdout).toContain('parent heard: the worker failed as it started');
    expect(plain.stdout).toContain('worker exit code: 1');
    expect(result.stdout).toBe(plain.stdout);
    expect(messages()).toEqual(['the worker failed as it started']);
  });

  it('keeps a strict-mode process running when its own listener for rejections throws', async () => {
    // That exception comes from inside Node's handling of the rejection, with
    // the origin of any other. A request started in there aborted the process
    // (a failed assertion in Node 22.13 to 22.19), where it ran on without
    // this package.
    const script =
      setUp() +
      `process.on('uncaughtException', ${saw});\n` +
      `process.on('unhandledRejection', (reason) => { throw new Error('thrown by the listener for: ' + reason.message); });\n` +
      `setTimeout(() => Promise.reject(new Error('one')), 20);\n` +
      `setTimeout(() => Promise.reject(new Error('two')), 60);\n` +
      // An object that is no error is raised as an error of the runtime's,
      // and what the listener throws for it is still an error of its own.
      `setTimeout(() => Promise.reject({ message: 'three' }), 100);\n` +
      `setTimeout(() => { console.log('still here'); process.exit(0); }, 500);\n`;
    const flag = ['--unhandled-rejections=strict'];
    const result = await run(script, flag);
    const plain = await run(without(script), flag);

    expect(result.stderr).not.toContain('Assertion failed');
    expect(result.signal).toBeNull();
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(plain.stdout);
    expect(result.stdout).toContain('still here');
    // Each rejection once, and each exception the listener threw.
    expect(messages().sort()).toEqual([
      '#<Object>',
      'one',
      'thrown by the listener for: one',
      'thrown by the listener for: three',
      'thrown by the listener for: two',
      'two',
    ]);
  });

  it('is not left listening alone by something that takes the listeners away and puts them back', async () => {
    // What Next.js 16 does when its own listener is removed, and what a
    // framework may do to put its own first: this package's listener was
    // registered a second time, and one copy stayed when the app's had gone.
    // Alone, it was the reason the next rejection did not end the process.
    const script =
      setUp() +
      `const mine = (reason) => console.log('app saw: ' + reason.message);\n` +
      `process.on('unhandledRejection', mine);\n` +
      `const kept = process.listeners('unhandledRejection');\n` +
      `process.removeAllListeners('unhandledRejection');\n` +
      `for (const listener of kept) process.on('unhandledRejection', listener);\n` +
      `console.log('put back: ' + process.listeners('unhandledRejection').length);\n` +
      `process.emit('unhandledRejection', new Error('emitted by hand'));\n` +
      `setTimeout(() => {\n` +
      `  process.removeListener('unhandledRejection', mine);\n` +
      `  console.log('left: ' + process.listeners('unhandledRejection').length);\n` +
      `  Promise.reject(new Error('nobody handles this'));\n` +
      `}, 50);\n` +
      `setTimeout(() => console.log('STILL RUNNING'), 400);\n`;
    const result = await run(script);

    expect(result.stdout).toContain('left: 0');
    expect(result.stdout).not.toContain('STILL RUNNING');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: nobody handles this');
    // Once each: also the one that came while there were two copies.
    expect(messages()).toEqual(['emitted by hand', 'nobody handles this']);
  });

  it('listens again beside the app when something took its listener away', async () => {
    // Code that clears the listeners it did not add itself. The app's own
    // stays, so rejections are the app's to deal with, and still reported.
    const result = await run(
      setUp() +
        `const mine = ${saw};\n` +
        `process.on('unhandledRejection', mine);\n` +
        `for (const listener of process.listeners('unhandledRejection')) {\n` +
        `  if (listener !== mine) process.removeListener('unhandledRejection', listener);\n` +
        `}\n` +
        `console.log('left: ' + process.listeners('unhandledRejection').length);\n` +
        `setTimeout(() => Promise.reject(new Error('after the others were cleared')), 50);\n` +
        `setTimeout(() => process.exit(0), 400);\n`,
    );

    expect(result.stdout).toContain('left: 1');
    expect(result.stdout).toContain('app saw: after the others were cleared');
    expect(messages()).toEqual(['after the others were cleared']);
  });

  it('reports once what is emitted while every listener is registered a second time', async () => {
    // Listeners put back that had not been taken away first.
    const result = await run(
      setUp() +
        `process.on('unhandledRejection', ${saw});\n` +
        `for (const listener of process.listeners('unhandledRejection')) {\n` +
        `  process.on('unhandledRejection', listener);\n` +
        `}\n` +
        `process.emit('unhandledRejection', new Error('emitted at once'));\n` +
        `setTimeout(() => process.emit('unhandledRejection', new Error('emitted later')), 50);\n` +
        `setTimeout(() => process.exit(0), 300);\n`,
    );

    // The app's own listener is there twice, which is the app's doing.
    expect(result.stdout.match(/app saw: emitted at once/g)).toHaveLength(2);
    expect(messages()).toEqual(['emitted at once', 'emitted later']);
  });

  it('does not stay when its listener is the only one put back', async () => {
    // Alone, it would be the reason the next rejection did not end the
    // process.
    const result = await run(
      setUp() +
        `const mine = () => {};\n` +
        `process.on('unhandledRejection', mine);\n` +
        `const others = process.listeners('unhandledRejection').filter((listener) => listener !== mine);\n` +
        `process.removeAllListeners('unhandledRejection');\n` +
        `for (const listener of others) process.on('unhandledRejection', listener);\n` +
        `console.log('put back: ' + others.length);\n` +
        `setTimeout(() => Promise.reject(new Error('nobody handles this')), 50);\n` +
        `setTimeout(() => console.log('STILL RUNNING'), 400);\n`,
    );

    expect(result.stdout).toContain('put back: 1');
    expect(result.stdout).not.toContain('STILL RUNNING');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: nobody handles this');
    expect(messages()).toEqual(['nobody handles this']);
  });

  it('ends over a crash that comes right after one it handed back to a new listener', async () => {
    // Something began to listen while the first report was on its way, took
    // the crash that was handed back, and went again. What goes wrong next,
    // in that same turn, is nobody's but Node's: it used to be taken for "a
    // second crash while the first is on its way out", and swallowed.
    firstAnswerAfterMs = 300;
    const result = await run(
      setUp() +
        // Something that runs in every turn of the event loop, as a server has.
        `setInterval(() => {}, 1);\n` +
        `setTimeout(() => { throw new Error('first'); }, 10);\n` +
        `setTimeout(() => process.once('uncaughtException', (error) => {\n` +
        `  console.log('app saw: ' + error.message);\n` +
        // Thrown as soon as Node next runs anything: in the very next turn,
        // the timer above being due by then.
        `  process.nextTick(() => { throw new Error('right after'); });\n` +
        `  const until = Date.now() + 5; while (Date.now() < until);\n` +
        `}), 100);\n` +
        `setTimeout(() => { console.log('STILL RUNNING'); process.exit(0); }, 3500);\n`,
    );

    expect(result.stdout).toContain('app saw: first');
    expect(result.stdout).not.toContain('STILL RUNNING');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: right after');
    expect(messages()).toEqual(['first', 'right after']);
  });

  it('ends over a crash that comes right after a rejection it handed back to a new listener', async () => {
    // The same, for a crash that came as a rejection and goes back as one.
    // Nothing is thrown in the turn that hands it back, so what the listener
    // schedules runs before that turn is over: a turn later was too late for
    // "from here on a crash is a crash of its own", and the second crash was
    // swallowed. (After a throw, Node runs the next turn first, which is why
    // the test above passes either way.)
    firstAnswerAfterMs = 300;
    const result = await run(
      setUp() +
        `setInterval(() => {}, 1);\n` +
        `Promise.reject(new Error('first'));\n` +
        `setTimeout(() => process.once('uncaughtException', (error) => {\n` +
        `  console.log('app saw: ' + error.message);\n` +
        `  process.nextTick(() => { throw new Error('right after'); });\n` +
        `}), 100);\n` +
        `setTimeout(() => { console.log('STILL RUNNING'); process.exit(0); }, 3500);\n`,
    );

    expect(result.stdout).toContain('app saw: first');
    expect(result.stdout).not.toContain('STILL RUNNING');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: right after');
    expect(messages()).toEqual(['first', 'right after']);
  });

  it('reports an error again when it is thrown again later', async () => {
    // Handed back and taken by a listener that turned up meanwhile, the same
    // error object thrown a while later is a new event.
    firstAnswerAfterMs = 300;
    const result = await run(
      setUp() +
        `let again = false;\n` +
        `setTimeout(() => { throw new Error('thrown twice'); }, 10);\n` +
        `setTimeout(() => process.on('uncaughtException', (error) => {\n` +
        `  console.log('app saw: ' + error.message);\n` +
        `  if (!again) { again = true; setTimeout(() => { throw error; }, 200); }\n` +
        `}), 100);\n` +
        `setTimeout(() => process.exit(0), 1000);\n`,
    );

    expect(result.stdout.match(/app saw: thrown twice/g)).toHaveLength(2);
    expect(messages()).toEqual(['thrown twice', 'thrown twice']);
  });

  it('reports a strict-mode rejection once when the app listens for both events', async () => {
    const result = await run(
      setUp() +
        `process.on('uncaughtException', ${saw});\n` +
        `process.on('unhandledRejection', () => console.log('and was told of the rejection'));\n` +
        `Promise.reject(new Error('strict, heard twice by the app'));\n` +
        `setTimeout(() => process.exit(0), 400);\n`,
      ['--unhandled-rejections=strict'],
    );

    expect(result.stdout).toContain('app saw: strict, heard twice by the app');
    expect(result.stdout).toContain('and was told of the rejection');
    expect(messages()).toEqual(['strict, heard twice by the app']);
  });

  /**
   * In "strict" mode: an app that listens for both events, and throws the
   * rejection again. Reasons of every kind: an error, things that are no
   * object, and objects that are no error (the runtime raises an error of its
   * own for those, which keeps only what kind of thing the reason was).
   */
  const strictRethrown =
    `process.on('uncaughtException', (error, origin) => console.log('app saw: ' + origin));\n` +
    `process.on('unhandledRejection', (reason) => { throw reason; });\n` +
    `Promise.reject(new Error('thrown again in strict mode'));\n` +
    `setTimeout(() => Promise.reject('timeout'), 100);\n` +
    `setTimeout(() => Promise.reject(503), 200);\n` +
    `setTimeout(() => Promise.reject({ code: 42 }), 300);\n` +
    `setTimeout(() => Promise.reject({ message: 'an object with a message' }), 400);\n` +
    `setTimeout(() => Promise.reject([1, 2]), 500);\n` +
    `setTimeout(() => process.exit(0), 800);\n`;
  /** Once each, in order: what kind of thing an object was is the runtime's to say. */
  const reportedOnceEach = (reported: string[]) => {
    expect(reported.slice(0, 3)).toEqual(['thrown again in strict mode', 'timeout', '503']);
    expect(reported).toHaveLength(6);
  };

  it("reports once a strict-mode rejection that the app's own listener throws again", async () => {
    // In "strict" mode the runtime raises a rejection first, and tells the
    // listeners for rejections afterwards: Node when the process lived
    // through the raise, Bun always. One that throws the reason again raises
    // the same event a second time, and it was reported twice.
    const flag = ['--unhandled-rejections=strict'];
    const result = await run(setUp() + strictRethrown, flag);
    const plain = await run(strictRethrown, flag);

    expect(plain.stdout).toBe(
      'app saw: unhandledRejection\napp saw: uncaughtException\n'.repeat(6),
    );
    expect(result.stdout).toBe(plain.stdout);
    reportedOnceEach(messages());

    // Only what is thrown right after the raise is that rejection: an object
    // thrown a moment later, where the listener did not throw again, is an
    // exception of its own.
    received = [];
    const later = await run(
      setUp() +
        `process.on('uncaughtException', (error, origin) => console.log('app saw: ' + origin));\n` +
        `process.on('unhandledRejection', () => {});\n` +
        `Promise.reject({ code: 'rejected' });\n` +
        `setTimeout(() => { throw { message: 'thrown a moment later' }; }, 50);\n` +
        `setTimeout(() => process.exit(0), 300);\n`,
      flag,
    );
    expect(later.stdout).toBe('app saw: unhandledRejection\napp saw: uncaughtException\n');
    expect(messages()).toEqual(['#<Object>', 'thrown a moment later']);
  });

  it('ends a strict-mode process over a second rejection in one turn after a crash handler took the first', async () => {
    // Node 22.13 and later throw from queueMicrotask (ERR_INVALID_ASYNC_ID)
    // where they raise the second and later rejections of one turn. The
    // report of such a crash threw with it, the package stayed a listener for
    // uncaught exceptions, and Node took the crash for handled: the process
    // ran on, to exit code 0.
    for (const reason of [`{ code: 'second' }`, `'second'`]) {
      received = [];
      const script =
        setUp() +
        `process.once('uncaughtException', (error) => console.log('handled the first crash: ' + error.message));\n` +
        `setTimeout(() => { Promise.reject(new Error('first')); Promise.reject(${reason}); }, 20);\n` +
        `setTimeout(() => console.log('still here'), 500);\n`;
      const flag = ['--unhandled-rejections=strict'];
      const result = await run(script, flag);
      const plain = await run(without(script), flag);

      expect({ reason, code: plain.code }).toEqual({ reason, code: 1 });
      expect({ reason, code: result.code, stdout: result.stdout }).toEqual({
        reason,
        code: 1,
        stdout: plain.stdout,
      });
      expect({ reason, reported: messages().length }).toEqual({ reason, reported: 2 });
    }

    // Beside a crash handler that stays and a listener for rejections, the
    // report threw after it had begun to take what comes next for the
    // rejection, and went on taking: an object thrown much later was not
    // reported.
    received = [];
    const lasting =
      setUp() +
      `process.on('uncaughtException', (error, origin) => console.log('app saw: ' + origin));\n` +
      `process.on('unhandledRejection', () => {});\n` +
      `setTimeout(() => { Promise.reject({ code: 'one' }); Promise.reject({ code: 'two' }); }, 20);\n` +
      `setTimeout(() => { throw { message: 'thrown much later' }; }, 220);\n` +
      `setTimeout(() => process.exit(0), 500);\n`;
    const flag = ['--unhandled-rejections=strict'];
    const kept = await run(lasting, flag);
    const keptPlain = await run(without(lasting), flag);
    expect(kept.stdout).toBe(keptPlain.stdout);
    expect(messages()).toHaveLength(3);
    expect(messages()[2]).toBe('thrown much later');
  });

  it('ends the process over a crash whose report cannot even be started', async () => {
    // Whatever becomes of the report, the crash is handed back. When the
    // report threw (a broken Promise.all here; queueMicrotask on Node 22.13
    // and later in strict mode, before), the package stayed a listener for
    // uncaught exceptions, and Node took the crash for handled.
    const script =
      setUp() +
      `Promise.all = () => { throw new Error('Promise.all is broken here'); };\n` +
      `setTimeout(() => { throw new Error('crashed'); }, 20);\n` +
      `setTimeout(() => console.log('still here'), 400);\n`;
    const result = await run(script);
    const plain = await run(without(script));

    expect(plain.code).toBe(1);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe(plain.stdout);
    expect(result.stderr).toContain('Error: crashed');
  });

  it('in strict mode, reports an object thrown right after a rejection that nobody throws again', async () => {
    // A listener for rejections that throws an object reason again throws
    // the object itself, which is taken for the rejection (above). Only
    // there: with nothing listening for rejections, for a reason that is no
    // object, and once the runtime has told the listeners, an object thrown
    // next is an exception of its own, and is reported.
    const flag = ['--unhandled-rejections=strict'];
    const cleanup = `() => process.nextTick(() => { throw { message: 'thrown by the cleanup' }; })`;
    const cases: Record<string, string> = {
      'nothing listens for rejections':
        `process.once('uncaughtException', ${cleanup});\n` + `Promise.reject({ code: 'A' });\n`,
      'a reason that is no object, and nothing listens for rejections':
        `process.once('uncaughtException', ${cleanup});\n` + `Promise.reject('timeout');\n`,
      'a listener for rejections that lets it be':
        `process.on('unhandledRejection', () => {});\n` +
        `process.once('uncaughtException', ${cleanup});\n` +
        `Promise.reject({ code: 'A' });\n`,
      'a listener that throws an object of its own for a reason that is no object':
        `process.on('unhandledRejection', () => { throw { message: 'thrown by the listener' }; });\n` +
        `Promise.reject('timeout');\n`,
      // Two in one turn: what the listener throws for the second is no
      // longer taken for the first.
      'an object reason nobody throws again, then an error whose listener throws an object':
        `process.on('unhandledRejection', (reason) => { if (reason instanceof Error) throw { message: 'thrown by the listener' }; });\n` +
        `Promise.reject({ code: 'A' });\n` +
        `Promise.reject(new Error('B'));\n`,
      // Nothing listened when the rejection was raised.
      'a listener that the crash handler adds, which throws an object of its own':
        `process.once('uncaughtException', () => process.on('unhandledRejection', () => { throw { message: 'thrown by the listener' }; }));\n` +
        `Promise.reject({ code: 'A' });\n`,
    };
    for (const [shape, program] of Object.entries(cases)) {
      received = [];
      const result = await run(
        setUp() +
          `process.on('uncaughtException', (error, origin) => console.log('app saw: ' + origin));\n` +
          program +
          `setTimeout(() => process.exit(0), 300);\n`,
        flag,
      );
      const events = result.stdout.split('\n').filter(Boolean);
      expect({ shape, last: events.at(-1) }).toEqual({ shape, last: 'app saw: uncaughtException' });
      // Each event the app was handed, reported once.
      expect({ shape, reported: messages().length }).toEqual({ shape, reported: events.length });
    }
  });

  it("does not take a promise library's rejection for one that Node warns about", async () => {
    // Where Node warns and tells the listeners too, the warning for a
    // rejection this package was told of is not a second event. That count is
    // of Node's own promises only: a library's gets no warning from Node.
    const result = await run(
      setUp() +
        `class LibraryPromise { get [Symbol.toStringTag]() { return 'Promise'; } then() {} }\n` +
        `process.once('unhandledRejection', ${saw});\n` +
        `process.emit('unhandledRejection', new Error('from a library'), new LibraryPromise());\n` +
        `Promise.reject(new Error('from Node, heard by nobody'));\n` +
        `setTimeout(() => console.log('still here'), 300);\n`,
      ['--unhandled-rejections=warn'],
    );

    expect(result.stdout).toContain('app saw: from a library');
    expect(result.stdout).toContain('still here');
    expect(messages()).toEqual(['from a library', 'from Node, heard by nobody']);
  });

  it('prints nothing for a listener that only has the name of the one Next.js adds', async () => {
    const result = await run(
      setUp() +
        `process.on('unhandledRejection', function filteringUnhandledRejectionHandler() {});\n` +
        `Promise.reject(new Error('heard by the app'));\n` +
        `setTimeout(() => console.log('still here'), 300);\n`,
    );

    expect(result.stdout).toContain('still here');
    expect(result.stderr).toBe('');
    expect(messages()).toEqual(['heard by the app']);
  });

  it('listens for rejections only while something else does', async () => {
    // A listener that is always there is counted by whatever asks whether
    // anybody listens: Node, promise libraries, test runners.
    const count = `process.listeners('unhandledRejection').length`;
    const result = await run(
      setUp() +
        `const mine = () => {};\n` +
        `console.log('alone: ' + ${count});\n` +
        `process.on('unhandledRejection', mine);\n` +
        `console.log('beside the app: ' + ${count});\n` +
        `process.removeListener('unhandledRejection', mine);\n` +
        `console.log('alone again: ' + ${count});\n` +
        `process.once('unhandledRejection', mine);\n` +
        `process.removeAllListeners('unhandledRejection');\n` +
        `console.log('after all were removed: ' + ${count});\n` +
        `process.on('unhandledRejection', mine);\n` +
        // An event with nothing in it (zone.js raises these) is not an error.
        `process.emit('unhandledRejection', undefined, undefined);\n` +
        `console.log('beside the app again: ' + ${count});\n`,
    );

    expect(result.stdout.trim().split('\n')).toEqual([
      'alone: 0',
      'beside the app: 2',
      'alone again: 0',
      'after all were removed: 0',
      'beside the app again: 2',
    ]);
    expect(messages()).toEqual([]);
  });

  it('hands every error to an app that has taken uncaught exceptions over', async () => {
    // With a capture callback set, Node gives it every rejection as it comes.
    // This package held the first one back for its report and only reported
    // the ones that came meanwhile: the app never saw them.
    firstAnswerAfterMs = 200;
    const script =
      setUp() +
      `process.setUncaughtExceptionCaptureCallback((error) => console.log('captured: ' + error.message));\n` +
      `Promise.reject(new Error('r1'));\n` +
      `Promise.reject(new Error('r2'));\n` +
      `setTimeout(() => Promise.reject(new Error('r3')), 20);\n` +
      `setTimeout(() => { throw new Error('thrown'); }, 40);\n` +
      `setTimeout(() => { console.log('still here'); process.exit(0); }, 500);\n`;
    const result = await run(script);
    const plain = await run(without(script));

    expect(plain.stdout.trim().split('\n')).toEqual([
      'captured: r1',
      'captured: r2',
      'captured: r3',
      'captured: thrown',
      'still here',
    ]);
    expect(result.stdout).toBe(plain.stdout);
    expect(result.code).toBe(0);
    // (Sorted: reports on their way at the same moment arrive in any order.)
    expect(messages().sort()).toEqual(['r1', 'r2', 'r3', 'thrown']);
  });

  it('reports once a rejection that a test runner passes on by hand', async () => {
    // What Mocha's runner does with a rejection from the code under test: its
    // listener takes itself away, raises the event again for whoever else
    // listens, and puts itself back. This package, found to be the only
    // listener that second time, took the rejection for a new one that nobody
    // handled and threw it: a failed test where there was none.
    const script =
      setUp() +
      `function runner(reason, promise) {\n` +
      `  process.removeListener('unhandledRejection', runner);\n` +
      `  try { console.log('anybody else listening? ' + process.emit('unhandledRejection', reason, promise)); }\n` +
      `  finally { process.on('unhandledRejection', runner); }\n` +
      `}\n` +
      `process.on('unhandledRejection', runner);\n` +
      `process.on('uncaughtException', (error) => console.log('uncaught: ' + error.message));\n` +
      `Promise.reject(new Error('rejected in a test'));\n` +
      `setTimeout(() => { console.log('still here'); process.exit(0); }, 400);\n`;
    const result = await run(script);
    const plain = await run(without(script));

    expect(result.stdout).toBe(plain.stdout);
    expect(result.stdout).toContain('anybody else listening? false');
    expect(result.stdout).not.toContain('uncaught:');
    expect(messages()).toEqual(['rejected in a test']);
  });

  it('reports once a rejection that a listener raises again without stepping aside', async () => {
    // The same promise, heard twice: one rejection.
    const result = await run(
      setUp() +
        `let passingOn = false;\n` +
        `process.on('unhandledRejection', (reason, promise) => {\n` +
        `  if (passingOn) return;\n` +
        `  passingOn = true;\n` +
        `  try { process.emit('unhandledRejection', reason, promise); } finally { passingOn = false; }\n` +
        `});\n` +
        `Promise.reject(new Error('raised twice'));\n` +
        `setTimeout(() => { console.log('still here'); process.exit(0); }, 300);\n`,
    );

    expect(result.stdout).toContain('still here');
    expect(messages()).toEqual(['raised twice']);
  });

  it('ends over a rejection even when something starts to listen for rejections meanwhile', async () => {
    // Without this package the process had ended at the rejection, and that
    // listener had never been told of it. Handed back as a rejection, it went
    // to the listener and the process lived on.
    firstAnswerAfterMs = 500;
    const result = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('nobody listened yet'));\n` +
        `setTimeout(() => process.on('unhandledRejection', ${saw}), 100);\n`,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: nobody listened yet');
    expect(result.stdout).not.toContain('app saw');
    expect(messages()).toEqual(['nobody listened yet']);
  });

  it('leaves a rejection to a listener put in front after init(), that takes itself away', async () => {
    // Called after that listener, this package found itself alone and ended
    // the process the app had just handled the rejection for.
    const result = await run(
      setUp() +
        `process.prependOnceListener('unhandledRejection', ${saw});\n` +
        `Promise.reject(new Error('handled once, in front'));\n` +
        `setTimeout(() => { console.log('still here'); process.exit(0); }, 400);\n`,
    );

    expect(result.stdout).toContain('app saw: handled once, in front');
    expect(result.stdout).toContain('still here');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['handled once, in front']);
  });

  it('lets Node abort over a rejection where it was told to abort', async () => {
    // Started with --abort-on-uncaught-exception, Node prints an unhandled
    // rejection and aborts, asking nobody. With a listener of this package's
    // in the way, the abort came from the engine instead, at this package's
    // own throw, and the error's stack never reached the log.
    const result = await run(
      setUp() +
        `Promise.reject(new Error('rejected, with the abort flag'));\n` +
        `setTimeout(() => console.log('still here'), 400);\n`,
      ['--abort-on-uncaught-exception'],
    );

    expect(result.signal).toBe('SIGABRT');
    expect(result.stdout).not.toContain('still here');
    expect(result.stderr).toContain('Error: rejected, with the abort flag');
    expect(result.stderr).toMatch(/\n {4}at .*case-/);
  });

  it("tells a worker thread's parent about a rejection, as Node does", async () => {
    const worker = path.join(dir, 'rejecting-worker.mjs');
    writeFileSync(worker, setUp() + `Promise.reject(new Error('rejected in the worker'));\n`);
    const result = await run(
      `import { Worker } from 'node:worker_threads';\n` +
        `const worker = new Worker(${JSON.stringify(worker)});\n` +
        `worker.on('error', (error) => console.log('parent heard: ' + error.message));\n` +
        `worker.on('exit', (code) => console.log('worker exit code: ' + code));\n`,
    );

    expect(result.stdout).toContain('parent heard: rejected in the worker');
    expect(result.stdout).toContain('worker exit code: 1');
    expect(result.code).toBe(0);
    expect(messages()).toEqual(['rejected in the worker']);
  });

  // Bun ends a process over a rejection nobody listens for, and raises no
  // exception first. Tested where Bun is installed.
  const bun = spawnSync('bun', ['--version']).status === 0 ? 'bun' : undefined;
  (bun ? it : it.skip)('reports a rejection on Bun, and lets Bun end the process', async () => {
    const script =
      setUp() +
      `setInterval(() => {}, 60000);\n` +
      `Promise.reject(new Error('rejected on Bun'));\n`;
    const result = await run(script, [], {}, bun);
    const plain = await run(without(script), [], {}, bun);

    expect(plain.code).toBe(1);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('rejected on Bun');
    expect(messages()).toEqual(['rejected on Bun']);

    // A promise library's rejection is the library's, there too.
    received = [];
    const library = await run(setUp() + libraryRejection(''), [], {}, bun);
    expect(library.stdout).toContain('still here');
    expect(library.code).toBe(0);

    // And an app that listens decides for itself.
    received = [];
    const kept = await run(
      setUp() +
        `process.on('unhandledRejection', ${saw});\n` +
        `Promise.reject(new Error('kept on Bun'));\n` +
        `setTimeout(() => { console.log('still here'); process.exit(0); }, 400);\n`,
      [],
      {},
      bun,
    );
    expect(kept.stdout.match(/app saw: kept on Bun/g)).toHaveLength(1);
    expect(kept.stdout).toContain('still here');
    expect(messages()).toEqual(['kept on Bun']);

    // A program that fails as it starts: Bun does raise something for that,
    // and this package's listener must not be what takes it.
    received = [];
    const failing = setUp() + `throw new Error('config is missing, on Bun');
`;
    const failed = await run(failing, [], {}, bun);
    const failedPlain = await run(without(failing), [], {}, bun);
    expect(failedPlain.code).toBe(1);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain('config is missing, on Bun');

    // Left to itself, Bun tells no listener for uncaught exceptions of a
    // rejection, and the package hands nothing to one either.
    received = [];
    const exceptionsOnly =
      setUp() +
      `process.on('uncaughtException', ${saw});\n` +
      `Promise.reject(new Error('not for that listener'));\n` +
      `setTimeout(() => console.log('STILL RUNNING'), 600);\n`;
    const unheard = await run(exceptionsOnly, [], {}, bun);
    const unheardPlain = await run(without(exceptionsOnly), [], {}, bun);
    expect(unheardPlain.code).toBe(1);
    expect(unheard.code).toBe(1);
    expect(unheard.stdout).toBe(unheardPlain.stdout);
    expect(messages()).toEqual(['not for that listener']);

    // Something that starts to listen for rejections while the report is on
    // its way was never told of this one by Bun, and is not told by the
    // package either.
    received = [];
    firstAnswerAfterMs = 500;
    const late = await run(
      setUp() +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('nobody listened yet, on Bun'));\n` +
        `setTimeout(() => process.on('unhandledRejection', ${saw}), 100);\n`,
      [],
      {},
      bun,
    );
    expect(late.code).toBe(1);
    expect(late.stdout).not.toContain('app saw');
    expect(late.stderr).toContain('nobody listened yet, on Bun');
  });

  (bun ? it : it.skip)('on Bun, does what Bun does where it was told a mode', async () => {
    // Started with --unhandled-rejections, Bun does what Node does in that
    // mode, and takes the flag from its command line only.

    // A reason that is no error is raised as an error Bun makes for it, and
    // made anew each time round: handed back as a rejection, it never came
    // back as itself. The process did not end, and sent a report for every
    // turn it took (114 in six seconds).
    for (const mode of ['throw', 'strict']) {
      received = [];
      const script = setUp() + `Promise.reject('a string');\n`;
      const flags = [`--unhandled-rejections=${mode}`];
      const result = await run(script, flags, {}, bun);
      const plain = await run(without(script), flags, {}, bun);

      expect(plain.code).toBe(1);
      expect({ mode, code: result.code }).toEqual({ mode, code: 1 });
      expect(messages()).toEqual(['a string']);
    }

    // An app that listens for uncaught exceptions is handed every rejection.
    // With a listener of this package's always on, it was not handed the
    // second of two in one turn.
    received = [];
    const listens =
      setUp() +
      `process.on('uncaughtException', (error, origin) => console.log('app saw: ' + error.message + ', ' + origin));\n` +
      `setTimeout(() => { Promise.reject(new Error('one')); Promise.reject(new Error('two')); }, 20);\n` +
      `setTimeout(() => Promise.reject(new Error('three')), 300);\n` +
      `setTimeout(() => process.exit(0), 600);\n`;
    const heardAll = await run(listens, ['--unhandled-rejections=throw'], {}, bun);
    const heardAllPlain = await run(without(listens), ['--unhandled-rejections=throw'], {}, bun);
    expect(heardAllPlain.stdout).toContain('app saw: two, unhandledRejection');
    expect(heardAll.stdout).toBe(heardAllPlain.stdout);
    expect(messages().sort()).toEqual(['one', 'three', 'two']);

    // Bun prints a warning only while nothing listens for warnings, so the
    // package is no such listener there: every warning the process has went
    // unprinted.
    const warns =
      setUp() +
      `process.emitWarning('a warning of the app');\n` +
      `Promise.reject(new Error('only warned about'));\n` +
      `setTimeout(() => console.log('still here'), 200);\n`;
    const warned = await run(warns, ['--unhandled-rejections=warn'], {}, bun);
    const warnedPlain = await run(without(warns), ['--unhandled-rejections=warn'], {}, bun);
    expect(warnedPlain.stderr).toContain('a warning of the app');
    expect(warnedPlain.code).toBe(0);
    expect(steady(warned.stderr)).toBe(steady(warnedPlain.stderr));
    expect(warned.stdout).toBe(warnedPlain.stdout);
    expect(warned.code).toBe(0);

    // NODE_OPTIONS is not where Bun reads the mode from.
    received = [];
    const env = { NODE_OPTIONS: '--unhandled-rejections=warn' };
    const notTold = await run(warns, [], env, bun);
    const notToldPlain = await run(without(warns), [], env, bun);
    expect(notToldPlain.code).toBe(1);
    expect(notTold.code).toBe(1);
    expect(notTold.stderr).toContain('a warning of the app');
    expect(notTold.stdout).toBe(notToldPlain.stdout);
    expect(messages()).toEqual(['only warned about']);
  });

  (bun ? it : it.skip)('on Bun, ends over a rejection once the app has stopped listening, where it was told a mode', async () => {
    // Bun never says that a listener has gone: it has no `removeListener`
    // event. The package, a listener while the app has one, stayed when the
    // app's had gone, and the next rejection was taken for handled: the
    // process ran on, to exit code 0, where without the package it ended
    // (with `throw`) or ended with exit code 1 (`warn-with-error-code`).
    const both = ['after it stopped', 'while the app listened'];
    const shapes: Record<string, [string, string[]]> = {
      'taken away': [
        `const mine = ${saw};\n` +
          `process.on('unhandledRejection', mine);\n` +
          `Promise.reject(new Error('while the app listened'));\n` +
          `setTimeout(() => { process.off('unhandledRejection', mine); Promise.reject(new Error('after it stopped')); }, 50);\n`,
        both,
      ],
      'taken away before anything was rejected': [
        `const mine = ${saw};\n` +
          `process.on('unhandledRejection', mine);\n` +
          `setTimeout(() => { process.off('unhandledRejection', mine); Promise.reject(new Error('after it stopped')); }, 50);\n`,
        ['after it stopped'],
      ],
      'added with once()': [
        `process.once('unhandledRejection', ${saw});\n` +
          `Promise.reject(new Error('while the app listened'));\n` +
          `setTimeout(() => Promise.reject(new Error('after it stopped')), 50);\n`,
        both,
      ],
      'added with once(), two in one turn': [
        `process.once('unhandledRejection', ${saw});\n` +
          `setTimeout(() => { Promise.reject(new Error('while the app listened')); Promise.reject(new Error('after it stopped')); }, 20);\n`,
        both,
      ],
      // What Bun raises for a reason that is no error is an error of its own:
      // still the rejection that was reported.
      'added with once(), reasons that are no errors': [
        `process.once('unhandledRejection', (reason) => console.log('app saw: ' + reason));\n` +
          `Promise.reject('while the app listened');\n` +
          `setTimeout(() => Promise.reject('after it stopped'), 50);\n`,
        both,
      ],
    };
    for (const mode of ['throw', 'warn-with-error-code']) {
      for (const [shape, [program, reports]] of Object.entries(shapes)) {
        received = [];
        const script = setUp() + program + `setTimeout(() => console.log('still here'), 500);\n`;
        const flags = [`--unhandled-rejections=${mode}`];
        const result = await run(script, flags, {}, bun);
        const plain = await run(without(script), flags, {}, bun);

        expect({ mode, shape, code: plain.code }).toEqual({ mode, shape, code: 1 });
        expect({ mode, shape, code: result.code, stdout: result.stdout }).toEqual({
          mode,
          shape,
          code: plain.code,
          stdout: plain.stdout,
        });
        expect({ mode, shape, reported: messages().sort() }).toEqual({
          mode,
          shape,
          reported: reports,
        });
      }
    }
  });

  (bun ? it : it.skip)("on Bun, leaves a rejection to a listener put in front, and listens again beside the app's", async () => {
    // A listener put in front of the package's (prependOnceListener) has
    // been told of a rejection by the time the package is, and has gone
    // again. Finding nobody else there is then not being left alone.
    const flags = ['--unhandled-rejections=throw'];
    const handledInFront =
      setUp() +
      `process.prependOnceListener('unhandledRejection', ${saw});\n` +
      `Promise.reject(new Error('handled in front'));\n` +
      `setTimeout(() => console.log('still here'), 300);\n`;
    const handled = await run(handledInFront, flags, {}, bun);
    const handledPlain = await run(without(handledInFront), flags, {}, bun);
    expect(handledPlain.code).toBe(0);
    expect(handled.code).toBe(0);
    expect(handled.stdout).toBe(handledPlain.stdout);
    expect(messages()).toEqual(['handled in front']);

    // Once it has gone, the next rejection is nobody's.
    received = [];
    const goneFromFront =
      setUp() +
      `process.prependOnceListener('unhandledRejection', ${saw});\n` +
      `Promise.reject(new Error('handled in front'));\n` +
      `setTimeout(() => Promise.reject(new Error('nobody listens now')), 100);\n` +
      `setTimeout(() => console.log('still here'), 400);\n`;
    const gone = await run(goneFromFront, flags, {}, bun);
    const gonePlain = await run(without(goneFromFront), flags, {}, bun);
    expect(gonePlain.code).toBe(1);
    expect(gone.code).toBe(1);
    expect(gone.stdout).toBe(gonePlain.stdout);
    expect(messages()).toEqual(['handled in front', 'nobody listens now']);

    // Where Bun warns about every rejection, whoever listens, the package
    // left alone steps aside and gives nothing back: given back, the
    // rejection was warned about twice.
    received = [];
    const warns =
      setUp() +
      `process.once('unhandledRejection', ${saw});\n` +
      `Promise.reject(new Error('heard by the app'));\n` +
      `setTimeout(() => Promise.reject(new Error('only warned about')), 50);\n` +
      `setTimeout(() => console.log('still here'), 300);\n`;
    const warned = await run(warns, ['--unhandled-rejections=warn'], {}, bun);
    const warnedPlain = await run(without(warns), ['--unhandled-rejections=warn'], {}, bun);
    expect(warnedPlain.stderr).toContain('only warned about');
    expect(steady(warned.stderr)).toBe(steady(warnedPlain.stderr));
    expect(warned.stdout).toBe(warnedPlain.stdout);
    expect(messages().sort()).toEqual(['heard by the app', 'only warned about']);

    // `removeAllListeners` takes the package's listener away too, and Bun
    // does not say so: when the app listened again, the package did not,
    // and what the app's listener handled went unreported.
    for (const mode of [[], ['--unhandled-rejections=throw']]) {
      received = [];
      const cleared = await run(
        setUp() +
          `process.on('unhandledRejection', () => {});\n` +
          `process.removeAllListeners('unhandledRejection');\n` +
          `process.on('unhandledRejection', ${saw});\n` +
          `Promise.reject(new Error('heard by the listener put back'));\n` +
          `setTimeout(() => { console.log('still here'); process.exit(0); }, 300);\n`,
        mode,
        {},
        bun,
      );
      expect(cleared.stdout).toBe('app saw: heard by the listener put back\nstill here\n');
      expect({ mode, reported: messages() }).toEqual({
        mode,
        reported: ['heard by the listener put back'],
      });
    }
  });

  (bun ? it : it.skip)('on Bun, gives a rejection it was left alone with back before a listener added next can take it', async () => {
    // A listener that the app adds just after a rejection that nobody listens
    // for was never told of it by Bun, and is not told by the package either.
    // Given back from a setImmediate callback, the rejection was dealt with by
    // Bun only after the timers due next: a listener added in one of them, or
    // in a setImmediate of the app's, was handed the crash. Exit code 0 and
    // nothing printed with `throw`; no warning and no exit code with
    // `warn-with-error-code`.
    for (const mode of ['throw', 'warn-with-error-code']) {
      for (const later of ['setTimeout(listen, 0)', 'setImmediate(listen)']) {
        received = [];
        const script =
          setUp() +
          `const listen = () => process.on('unhandledRejection', (reason) => console.log('late listener: ' + reason.message));\n` +
          `process.once('unhandledRejection', ${saw});\n` +
          `Promise.reject(new Error('handled'));\n` +
          `setTimeout(() => {\n` +
          `  Promise.reject(new Error('nobody listened yet'));\n` +
          `  ${later};\n` +
          `}, 50);\n` +
          `setTimeout(() => console.log('still here'), 500);\n`;
        const flags = [`--unhandled-rejections=${mode}`];
        const result = await run(script, flags, {}, bun);
        const plain = await run(without(script), flags, {}, bun);

        expect({ mode, later, code: plain.code }).toEqual({ mode, later, code: 1 });
        expect({ mode, later, code: result.code, stdout: result.stdout }).toEqual({
          mode,
          later,
          code: plain.code,
          stdout: plain.stdout,
        });
        expect({ mode, later, reported: messages() }).toEqual({
          mode,
          later,
          reported: ['handled', 'nobody listened yet'],
        });
      }
    }
  });

  (bun ? it : it.skip)("on Bun, keeps the order of rejections once the app's once() listener has had one", async () => {
    // The app's listener, added with once(), has gone, which Bun does not
    // say. Found alone at the next rejection, the package gave it back to
    // Bun, which dealt with it after the other rejections of that turn: an
    // app's listener for exceptions was handed them in another order, and
    // one that ends the process with a code taken from the first ended it
    // with another code. The package now steps aside as soon as that
    // listener has gone, and Bun deals with each rejection in its turn.
    const errors =
      `const R2 = Object.assign(new Error('R2'), { exitCode: 78 });\n` +
      `const R3 = Object.assign(new Error('R3'), { exitCode: 69 });\n`;
    const start = `process.once('unhandledRejection', ${saw});\n` + `Promise.reject(new Error('R1'));\n`;
    const twoInOneTurn = `setTimeout(() => { Promise.reject(R2); Promise.reject(R3); }, 50);\n`;
    const shapes: Record<string, [string, string[] | undefined]> = {
      'the app logs every exception': [
        `process.on('uncaughtException', (error, origin) => console.log('app saw ' + error.message + ' (' + origin + ')'));\n` +
          `setTimeout(() => console.log('still here'), 400);\n`,
        ['R1', 'R2', 'R3'],
      ],
      // (It ends the process at once: what has been reported by then varies.)
      // With work left, as in the other shapes: Bun 1.3 hands a rejection
      // made in the program's last callback to no listener for exceptions,
      // but the report of R1, while on its way, is work left too (see
      // bun.test.ts). With nothing else to do, this shape ended as Bun alone
      // ends it only where that report had been answered by then.
      'the app ends with a code taken from the first exception': [
        `process.on('uncaughtException', (error) => { console.log('fatal: ' + error.message); process.exit(error.exitCode); });\n` +
          `setTimeout(() => {}, 400);\n`,
        undefined,
      ],
      'the app starts listening for rejections at its first exception': [
        `process.once('uncaughtException', (error) => { console.log('first: ' + error.message); process.on('unhandledRejection', (reason) => console.log('listener got: ' + reason.message)); });\n` +
          `setTimeout(() => console.log('still here'), 400);\n`,
        ['R1', 'R2', 'R3'],
      ],
    };
    for (const [shape, [program, reports]] of Object.entries(shapes)) {
      received = [];
      const script = setUp() + errors + start + program + twoInOneTurn;
      const flags = ['--unhandled-rejections=throw'];
      const result = await run(script, flags, {}, bun);
      const plain = await run(without(script), flags, {}, bun);

      expect({ shape, code: result.code, stdout: result.stdout }).toEqual({
        shape,
        code: plain.code,
        stdout: plain.stdout,
      });
      if (reports) {
        expect({ shape, reported: messages().sort() }).toEqual({ shape, reported: reports });
      } else {
        expect(plain.stdout).toBe('app saw: R1\nfatal: R2\n');
        expect(plain.code).toBe(78);
      }
    }
  });

  (bun ? it : it.skip)('on Bun, reports once a rejection it gave back that a listener added meanwhile takes', async () => {
    // Taken away with off(), the app's listener is noticed at the next
    // rejection, which is given back to Bun, and dealt with after the other
    // rejections of that turn. A listener that the app adds at the first of
    // those is handed it, and the package, listening beside it again, was
    // told of it once more and reported it twice.
    const result = await run(
      setUp() +
        `const mine = ${saw};\n` +
        `process.on('unhandledRejection', mine);\n` +
        `process.once('uncaughtException', () => process.on('unhandledRejection', (reason) => console.log('listener got: ' + reason.message)));\n` +
        `setTimeout(() => { process.off('unhandledRejection', mine); Promise.reject(new Error('R2')); Promise.reject(new Error('R3')); }, 50);\n` +
        `setTimeout(() => console.log('still here'), 400);\n`,
      ['--unhandled-rejections=throw'],
      {},
      bun,
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('still here');
    expect(messages().sort()).toEqual(['R2', 'R3']);
  });

  (bun ? it : it.skip)('on Bun left to itself, does not end a process over a rejection that a listener in front handled', async () => {
    // Left to itself, Bun ends a process over a rejection that nobody listens
    // for, and the package holds back one that it finds nobody else listening
    // for until its report has left, then gives it back. A listener put in
    // front of the package's has been told of the rejection by the time the
    // package is, and may have gone again: added with prependOnceListener, or
    // a test runner that steps aside to pass the rejection on. Found alone,
    // the package gave the rejection back, and Bun ended a process that runs
    // on without the package.
    const handledInFront =
      setUp() +
      `process.prependOnceListener('unhandledRejection', ${saw});\n` +
      `Promise.reject(new Error('handled in front'));\n` +
      `setTimeout(() => console.log('still here'), 300);\n`;
    const handled = await run(handledInFront, [], {}, bun);
    const handledPlain = await run(without(handledInFront), [], {}, bun);
    expect(handledPlain.code).toBe(0);
    expect({ code: handled.code, stdout: handled.stdout }).toEqual({
      code: 0,
      stdout: handledPlain.stdout,
    });
    expect(messages()).toEqual(['handled in front']);

    received = [];
    const testRunner =
      setUp() +
      `function runner(reason, promise) {\n` +
      `  process.removeListener('unhandledRejection', runner);\n` +
      `  try { console.log('passed on: ' + process.emit('unhandledRejection', reason, promise)); }\n` +
      `  finally { process.prependListener('unhandledRejection', runner); }\n` +
      `}\n` +
      `process.prependListener('unhandledRejection', runner);\n` +
      `Promise.reject(new Error('rejected in a test'));\n` +
      `setTimeout(() => Promise.reject(new Error('rejected in the next test')), 50);\n` +
      `setTimeout(() => console.log('still here'), 300);\n`;
    const tested = await run(testRunner, [], {}, bun);
    const testedPlain = await run(without(testRunner), [], {}, bun);
    expect(testedPlain.code).toBe(0);
    expect({ code: tested.code, stdout: tested.stdout }).toEqual({
      code: 0,
      stdout: testedPlain.stdout,
    });
    expect(messages()).toEqual(['rejected in a test', 'rejected in the next test']);

    // Once the listener in front has gone, the next rejection is nobody's,
    // and Bun ends the process over it.
    received = [];
    const goneFromFront =
      setUp() +
      `process.prependOnceListener('unhandledRejection', ${saw});\n` +
      `Promise.reject(new Error('handled in front'));\n` +
      `setTimeout(() => Promise.reject(new Error('nobody listens now')), 100);\n` +
      `setTimeout(() => console.log('still here'), 400);\n`;
    const gone = await run(goneFromFront, [], {}, bun);
    const gonePlain = await run(without(goneFromFront), [], {}, bun);
    expect(gonePlain.code).toBe(1);
    expect({ code: gone.code, stdout: gone.stdout }).toEqual({ code: 1, stdout: gonePlain.stdout });
    expect(messages()).toEqual(['handled in front', 'nobody listens now']);
  });

  (bun ? it : it.skip)("on Bun, reports once a strict-mode rejection that the app's own listener throws again", async () => {
    // Bun tells the listeners for rejections after it has raised one, also
    // where nothing listens for exceptions (Node ends the process first).
    const flag = ['--unhandled-rejections=strict'];
    const result = await run(setUp() + strictRethrown, flag, {}, bun);
    const plain = await run(strictRethrown, flag, {}, bun);
    expect(result.stdout).toBe(plain.stdout);
    reportedOnceEach(messages());

    // Nothing listens for exceptions: Bun ends the process once the listener
    // for rejections has run. Reported once at most (the report may not be
    // out by then), never twice.
    received = [];
    const alone =
      setUp() +
      `setInterval(() => {}, 60000);\n` +
      `process.on('unhandledRejection', (reason) => { throw reason; });\n` +
      `Promise.reject(new Error('thrown again, nobody else listens'));\n`;
    const ended = await run(alone, flag, {}, bun);
    const endedPlain = await run(without(alone), flag, {}, bun);
    expect(endedPlain.code).toBe(1);
    expect(ended.code).toBe(1);
    expect(ended.stdout).toBe(endedPlain.stdout);
    expect(messages().length).toBeLessThanOrEqual(1);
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
