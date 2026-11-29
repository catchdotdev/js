import { jest } from '@jest/globals';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// A program that is set up by its environment alone: CATCH_API_KEY and the
// rest in the process's environment, and `init()` with nothing in it. A real
// Node process (nothing is mocked), sending to a server on this machine.
jest.setTimeout(30000);

describe('a program set up by its environment (node)', () => {
  const core = pathToFileURL(
    path.resolve(process.cwd(), '../core/dist/node/index.js'),
  ).href;
  let dir: string;
  let sink: http.Server;
  let received: { url: string | undefined; body: any }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'catchdev-env-'));
    sink = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        received.push({ url: req.url, body: JSON.parse(raw) });
        res.writeHead(200).end();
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
  });

  const sinkUrl = () => `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;

  const started = new Set<ReturnType<typeof spawn>>();
  afterAll(() => {
    for (const child of started) child.kill('SIGKILL');
  });

  /** Run a script in its own process, with this in its environment, and say how it ended. */
  function run(
    script: string,
    env: Record<string, string>,
  ): Promise<{ code: number | null; stderr: string; stdout: string }> {
    const file = path.join(dir, `case-${Math.random().toString(36).slice(2)}.mjs`);
    writeFileSync(file, script);
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [file], {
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
      child.on('close', (code) => {
        clearTimeout(stuck);
        started.delete(child);
        resolve({ code, stderr, stdout });
      });
    });
  }

  it('reports a crash with the key, release, environment and address from its environment', async () => {
    const result = await run(
      `import { init } from ${JSON.stringify(core)};\n` +
        `init();\n` +
        `setInterval(() => {}, 60000);\n` +
        `setTimeout(() => { throw new Error('set up by the environment'); }, 10);\n`,
      {
        CATCH_API_KEY: 'key-from-env',
        CATCH_VERSION: '9.9.9',
        CATCH_ENVIRONMENT: 'staging',
        // With a slash at the end, which is not doubled.
        CATCH_BASE_URL: `${sinkUrl()}/`,
      },
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: set up by the environment');
    expect(received).toHaveLength(1);
    expect(received[0].url).toBe('/api/v1/event');
    expect(received[0].body).toMatchObject({
      message: 'set up by the environment',
      key: 'key-from-env',
      version: '9.9.9',
      environment: 'staging',
      meta: { runtime: 'node' },
    });
  });

  it('lets what init() is given win over the environment', async () => {
    const result = await run(
      `import { init, log } from ${JSON.stringify(core)};\n` +
        `init('key-from-code', '1.0.0', 'production', '${sinkUrl()}');\n` +
        `await log('set up in code', 'a.js');\n`,
      {
        CATCH_API_KEY: 'key-from-env',
        CATCH_VERSION: '9.9.9',
        CATCH_ENVIRONMENT: 'staging',
        // Nothing listens here: an event sent to it would be lost.
        CATCH_BASE_URL: 'http://127.0.0.1:9',
      },
    );

    expect(result.code).toBe(0);
    expect(received.map((event) => event.body)).toMatchObject([
      {
        message: 'set up in code',
        key: 'key-from-code',
        version: '1.0.0',
        environment: 'production',
      },
    ]);
  });

  it('sends nothing, and says nothing, with no key anywhere', async () => {
    const result = await run(
      `import { init, log } from ${JSON.stringify(core)};\n` +
        `init();\n` +
        `console.log('handed to the network: ' + await log('nobody to send this to', 'a.js'));\n`,
      // An address, but no key: without one there is no app to file an event under.
      { CATCH_API_KEY: '', CATCH_BASE_URL: sinkUrl() },
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('handed to the network: false\n');
    expect(result.stderr).toBe('');
    expect(received).toEqual([]);
  });
});
