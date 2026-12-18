import { jest } from '@jest/globals';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The package in real Node and Bun programs, reporting to a real Catch backend.
// Each case is a process of its own (nothing is mocked), and its events go
// straight to the backend.
//
// Skipped unless the run is given a backend:
//   CATCH_E2E_ENDPOINT  the API's address, e.g. http://127.0.0.1:4018
//   CATCH_E2E_KEY       an access key of an app there
//   CATCH_E2E_RUN       an id for this run. Each test adds an ending of its own,
//                       and the errors it causes name the result.
// The monorepo's SDK e2e job sets them against a local backend, then checks
// what the backend stored for each test's id (the `check-event:` line above a
// test). This repository's own CI has no backend, and skips them.
const ENDPOINT = (process.env.CATCH_E2E_ENDPOINT ?? '').replace(/\/+$/, '');
const KEY = process.env.CATCH_E2E_KEY ?? '';
const RUN = process.env.CATCH_E2E_RUN ?? '';
const withBackend = ENDPOINT && KEY && RUN ? describe : describe.skip;

// A process that never ends is stopped after thirty seconds (see `run`).
jest.setTimeout(60000);

// The Bun cases need Bun. With a backend given they are not skipped without
// it: their checks would then fail with nothing to say why.
const bun = spawnSync('bun', ['--version']).status === 0 ? 'bun' : undefined;

withBackend('a Node program, against a real backend', () => {
  const core = pathToFileURL(
    path.resolve(process.cwd(), '../core/dist/node/index.js'),
  ).href;
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'catchdev-real-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // The program says when it sends an event, and what came back. Its fetch is
  // still Node's own: this only watches it.
  const sayAnswers =
    `const send = globalThis.fetch;\n` +
    `globalThis.fetch = async (address, options) => {\n` +
    `  console.log('sent to the backend');\n` +
    `  try {\n` +
    `    const answer = await send(address, options);\n` +
    `    console.log('the backend answered ' + answer.status);\n` +
    `    return answer;\n` +
    `  } catch (error) {\n` +
    `    console.log('the backend could not be reached');\n` +
    `    throw error;\n` +
    `  }\n` +
    `};\n`;
  /** Set up as an app does it in code, with its key and address from its own settings. */
  const setUp =
    sayAnswers +
    `import { init, log } from ${JSON.stringify(core)};\n` +
    `init(process.env.APP_KEY, '1.2.3', 'e2e', process.env.APP_BACKEND);\n`;

  type Ended = { code: number | null; stderr: string; stdout: string };

  const started = new Set<ReturnType<typeof spawn>>();
  afterAll(() => {
    for (const child of started) child.kill('SIGKILL');
  });

  /** Run a script in its own process and say how it ended. */
  function run(
    script: string,
    env: Record<string, string> = {},
    runtime: string = process.execPath,
  ): Promise<Ended> {
    const file = path.join(dir, `case-${Math.random().toString(36).slice(2)}.mjs`);
    writeFileSync(file, script);
    return new Promise((resolve, reject) => {
      const child = spawn(runtime, [file], {
        // Not this process's own options: Jest runs with flags of its own.
        env: {
          ...process.env,
          NODE_OPTIONS: '',
          BUN_OPTIONS: '',
          APP_KEY: KEY,
          APP_BACKEND: ENDPOINT,
          ...env,
        },
      });
      started.add(child);
      let stderr = '';
      let stdout = '';
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.stdout.on('data', (chunk) => (stdout += chunk));
      const stuck = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`still running after 30 s\n${stdout}\n${stderr}`));
      }, 30000);
      child.on('close', (code) => {
        clearTimeout(stuck);
        started.delete(child);
        resolve({ code, stderr, stdout });
      });
    });
  }

  /** What the program heard back for its events: nothing, an answer, or that there was none to be had. */
  const answers = (result: Ended) =>
    result.stdout.split('\n').filter((line) => line.startsWith('the backend '));

  /**
   * A program that is crashing sent its report, and heard nothing bad back.
   *
   * It gives the report two seconds. On a busy machine the backend's answer
   * can take longer than that: the process is then gone before it comes, and
   * only the check that goes with the test can say that the event arrived.
   */
  const reportedTheCrash = (result: Ended) => {
    expect(result.stdout).toContain('sent to the backend');
    expect([[], ['the backend answered 200']]).toContainEqual(answers(result));
  };

  // check-event: <run>-node-logged environment=e2e meta.runtime=node source=billing meta.invoice=inv-42 userId=- visitorId=-
  it('reports an error the program caught, and ends when the report has left', async () => {
    const id = `${RUN}-node-logged`;
    const result = await run(
      setUp +
        `try {\n` +
        `  throw new Error('SDK e2e ${id}: the invoice could not be sent');\n` +
        `} catch (error) {\n` +
        `  const handed = await log(error.message, 'billing', undefined, undefined, error, { invoice: 'inv-42' });\n` +
        `  console.log('handed to the network: ' + handed);\n` +
        `}\n`,
    );

    expect(result.stdout).toContain('handed to the network: true');
    expect(answers(result)).toEqual(['the backend answered 200']);
    // Nothing held the program open once the backend had answered.
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
  });

  // check-event: <run>-node-crash environment=e2e meta.runtime=node userId=-
  it('reports an uncaught exception before the process ends as Node ends it', async () => {
    const id = `${RUN}-node-crash`;
    const result = await run(
      setUp +
        // Something that would keep the program running for a minute if the
        // crash did not end it.
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('SDK e2e ${id}: nobody caught this'); }, 10);\n`,
    );

    // The report left before the process went...
    reportedTheCrash(result);
    // ...which it did as Node ends a crashed program: the error printed, exit code 1.
    expect(result.stderr).toContain(`Error: SDK e2e ${id}: nobody caught this`);
    expect(result.code).toBe(1);
  });

  // check-event: <run>-node-rejection environment=e2e meta.runtime=node
  it('reports an unhandled promise rejection before the process ends', async () => {
    const id = `${RUN}-node-rejection`;
    const result = await run(
      setUp +
        `setInterval(() => {}, 60000);\n` +
        `Promise.reject(new Error('SDK e2e ${id}: nobody awaited this'));\n`,
    );

    reportedTheCrash(result);
    expect(result.stderr).toContain(`Error: SDK e2e ${id}: nobody awaited this`);
    expect(result.code).toBe(1);
  });

  // check-event: <run>-node-env environment=e2e meta.runtime=node
  it('reports with settings that come from the environment alone', async () => {
    const id = `${RUN}-node-env`;
    const result = await run(
      sayAnswers +
        `import { init } from ${JSON.stringify(core)};\n` +
        `init();\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('SDK e2e ${id}: set up by the environment'); }, 10);\n`,
      {
        CATCH_API_KEY: KEY,
        CATCH_VERSION: '1.2.3',
        CATCH_ENVIRONMENT: 'e2e',
        // With a slash at the end, as an address is often written.
        CATCH_BASE_URL: `${ENDPOINT}/`,
      },
    );

    reportedTheCrash(result);
    expect(result.stderr).toContain(`Error: SDK e2e ${id}: set up by the environment`);
    expect(result.code).toBe(1);
  });

  describe('on Bun', () => {
    beforeAll(() => {
      if (!bun) throw new Error('Bun is not installed, and these cases send with it.');
    });

    // check-event: <run>-bun-logged environment=e2e meta.runtime=bun source=billing meta.invoice=inv-42 userId=- visitorId=-
    it('reports an error the program caught, and says it ran on Bun', async () => {
      const id = `${RUN}-bun-logged`;
      const result = await run(
        setUp +
          `try {\n` +
          `  throw new Error('SDK e2e ${id}: the invoice could not be sent');\n` +
          `} catch (error) {\n` +
          `  const handed = await log(error.message, 'billing', undefined, undefined, error, { invoice: 'inv-42' });\n` +
          `  console.log('handed to the network: ' + handed);\n` +
          `}\n`,
        {},
        bun,
      );

      expect(result.stdout).toContain('handed to the network: true');
      expect(answers(result)).toEqual(['the backend answered 200']);
      expect(result.code).toBe(0);
      expect(result.stderr).toBe('');
    });

    // check-event: <run>-bun-crash environment=e2e meta.runtime=bun userId=-
    it('reports an uncaught exception before Bun ends the process', async () => {
      const id = `${RUN}-bun-crash`;
      const result = await run(
        setUp +
          `setInterval(() => {}, 60000);\n` +
          `setTimeout(() => { throw new Error('SDK e2e ${id}: nobody caught this'); }, 10);\n`,
        {},
        bun,
      );

      reportedTheCrash(result);
      // Bun prints the error its own way ("error: ..."), and ends with exit code 1.
      expect(result.stderr).toContain(`SDK e2e ${id}: nobody caught this`);
      expect(result.code).toBe(1);
    });

    // check-event: <run>-bun-rejection environment=e2e meta.runtime=bun
    it('reports an unhandled promise rejection before Bun ends the process', async () => {
      const id = `${RUN}-bun-rejection`;
      const result = await run(
        setUp +
          `setInterval(() => {}, 60000);\n` +
          `Promise.reject(new Error('SDK e2e ${id}: nobody awaited this'));\n`,
        {},
        bun,
      );

      reportedTheCrash(result);
      expect(result.stderr).toContain(`SDK e2e ${id}: nobody awaited this`);
      expect(result.code).toBe(1);
    });

    // A stack that starts with the message: on Bun, the stack of an error that
    // failed a top-level await is written out late, and without it.
    // check-event: <run>-bun-await environment=e2e meta.runtime=bun stack~="^Error: SDK e2e "
    it('reports a failed top-level await, with its message in its stack', async () => {
      const id = `${RUN}-bun-await`;
      const result = await run(
        setUp +
          `async function main() {\n` +
          `  await null;\n` +
          `  throw new Error('SDK e2e ${id}: the program could not start');\n` +
          `}\n` +
          `await main();\n`,
        {},
        bun,
      );

      reportedTheCrash(result);
      expect(result.stderr).toContain(`SDK e2e ${id}: the program could not start`);
      expect(result.code).toBe(1);
    });

    // check-event: <run>-bun-server environment=e2e meta.runtime=bun meta.route=/order source=orders
    it("reports what Bun.serve's error handler logs", async () => {
      const id = `${RUN}-bun-server`;
      const result = await run(
        setUp +
          `const server = Bun.serve({\n` +
          `  port: 0,\n` +
          `  fetch() {\n` +
          `    throw new Error('SDK e2e ${id}: the order is missing');\n` +
          `  },\n` +
          `  error(error) {\n` +
          `    log(error.message, 'orders', undefined, undefined, error, { route: '/order' });\n` +
          `    return new Response('sorry', { status: 500 });\n` +
          `  },\n` +
          `});\n` +
          // Asked with the fetch of its own, not the one that says it sent to the backend.
          `const answer = await send('http://127.0.0.1:' + server.port + '/order');\n` +
          `console.log('the server answered ' + answer.status);\n` +
          `server.stop(true);\n`,
        {},
        bun,
      );

      expect(result.stdout).toContain('the server answered 500');
      // The program ended once the report had been answered.
      expect(answers(result)).toEqual(['the backend answered 200']);
      expect(result.code).toBe(0);
    });
  });
});
