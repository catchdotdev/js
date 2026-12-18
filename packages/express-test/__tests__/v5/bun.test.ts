import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

// The Express app of fixtures/server.mjs on Bun, beside the same app on Node.
// Each is a process of its own (nothing is mocked), and reports to a server in
// this one. Skipped where Bun is not installed, but not in CI, which installs
// it: a Bun that has gone missing there would skip them without anyone seeing.
const bun = spawnSync('bun', ['--version']).status === 0 ? 'bun' : undefined;
if (!bun && process.env.CI) throw new Error('Bun is not installed, and CI runs these tests on it.');
const onBun = bun ? describe : describe.skip;

// Every wait here is for another process on a machine that may be busy.
jest.setTimeout(60000);

type Sink = { url: string; events: any[]; close: () => Promise<void> };

/** A stand-in for the ingest server, which keeps what it is sent. */
async function startSink(): Promise<Sink> {
  const events: any[] = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', () => {
      events.push(JSON.parse(raw));
      response.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    events,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

type App = {
  port: number;
  sink: Sink;
  ended: Promise<{ code: number | null; stderr: string }>;
  child: ChildProcess;
};

/** Start the app with this runtime, and wait until it listens. */
async function startApp(runtime: string): Promise<App> {
  const sink = await startSink();
  const child = spawn(runtime, [path.join('fixtures', 'server.mjs')], {
    // Not this process's own options: Jest runs with flags of its own.
    env: { ...process.env, NODE_OPTIONS: '', BUN_OPTIONS: '', SINK: sink.url },
  });
  let stdout = '';
  let stderr = '';
  child.stderr!.on('data', (chunk) => (stderr += chunk));
  const ended = new Promise<{ code: number | null; stderr: string }>((resolve) =>
    child.on('close', (code) => resolve({ code, stderr })),
  );
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout!.on('data', (chunk) => {
      stdout += chunk;
      const found = /listening on (\d+)/.exec(stdout);
      if (found) resolve(Number(found[1]));
    });
    void ended.then(({ code }) => reject(new Error(`${runtime} ended (${code}) before it listened\n${stderr}`)));
  });
  return { port, sink, ended, child };
}

/** Wait until `done` says so, for ten seconds at most. */
async function waitFor(done: () => boolean) {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
}

onBun('the Express handler on Bun', () => {
  let onBunApp: App;
  let onNodeApp: App;

  beforeAll(async () => {
    [onBunApp, onNodeApp] = await Promise.all([startApp(bun!), startApp(process.execPath)]);
  });

  afterAll(async () => {
    for (const app of [onBunApp, onNodeApp]) {
      app?.child.kill('SIGKILL');
      await app?.sink.close();
    }
  });

  const ask = async (app: App, address: string) => {
    const answer = await fetch(`http://127.0.0.1:${app.port}${address}`);
    return `${answer.status} ${await answer.text()}`;
  };

  it('answers and reports each request as it does on Node, and says it ran on Bun', async () => {
    const addresses = [
      '/users/1/orders?token=secret-token',
      '/thrown',
      '/rejected',
      '/missing',
      '/not-an-error',
    ];
    for (const address of addresses) {
      expect(await ask(onBunApp, address)).toBe(await ask(onNodeApp, address));
    }
    // Four of them are errors to report. The 404 is the app saying no.
    await waitFor(() => onBunApp.sink.events.length >= 4 && onNodeApp.sink.events.length >= 4);
    await new Promise((resolve) => setTimeout(resolve, 200));

    const byMessage = (app: App) =>
      Object.fromEntries(app.sink.events.map((event) => [event.message, event]));
    const fromBun = byMessage(onBunApp);
    const fromNode = byMessage(onNodeApp);
    expect(Object.keys(fromBun).sort()).toEqual([
      'orders lookup failed',
      'rejected in an async handler',
      'something went wrong',
      'thrown in a handler',
    ]);
    expect(Object.keys(fromNode).sort()).toEqual(Object.keys(fromBun).sort());

    // The same events, but for where each ran and how each writes a stack.
    const comparable = (event: any) => ({
      ...event,
      time: undefined,
      stack: undefined,
      meta: { ...event.meta, runtime: undefined },
    });
    for (const message of Object.keys(fromBun)) {
      expect(comparable(fromBun[message])).toEqual(comparable(fromNode[message]));
      expect(fromBun[message].meta.runtime).toBe('bun');
      expect(fromNode[message].meta.runtime).toBe('node');
    }
    expect(fromBun['orders lookup failed'].meta).toEqual({
      runtime: 'bun',
      userId: 'user-1',
      method: 'GET',
      route: '/users/:id/orders',
    });
    // Each stack starts where the app made the error.
    for (const [message, line] of [
      ['orders lookup failed', 14],
      ['thrown in a handler', 18],
      ['rejected in an async handler', 22],
    ] as const) {
      expect(fromBun[message].stack).toMatch(
        new RegExp(`^Error: ${message}\\n {4}at .*server\\.mjs:${line}:\\d+`),
      );
    }
    // The address as it was requested stays in the app.
    expect(JSON.stringify(onBunApp.sink.events)).not.toContain('secret-token');
  });

  it('reports a crash outside a request, and Bun ends the server as Node does', async () => {
    expect(await ask(onBunApp, '/crash')).toBe('200 {"crashing":true}');
    expect(await ask(onNodeApp, '/crash')).toBe('200 {"crashing":true}');
    const [bunEnded, nodeEnded] = await Promise.all([onBunApp.ended, onNodeApp.ended]);

    expect(bunEnded.code).toBe(1);
    expect(nodeEnded.code).toBe(1);
    // The crash was reported before the process ended.
    expect(onBunApp.sink.events.at(-1)).toMatchObject({
      message: 'the server crashed',
      meta: { runtime: 'bun' },
    });
    expect(onNodeApp.sink.events.at(-1)).toMatchObject({
      message: 'the server crashed',
      meta: { runtime: 'node' },
    });
    // Bun printed the error as its own, at the app's line, with nothing of
    // the package's in it.
    expect(bunEnded.stderr).toContain('error: the server crashed');
    expect(bunEnded.stderr).toMatch(/server\.mjs:35:\d+/);
    expect(bunEnded.stderr).not.toContain('/core/dist/');
  });
});
