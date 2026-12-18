import { jest } from '@jest/globals';
import { init, identify, log, traceparent } from '@catch.dev/core/browser';

// A React or Next.js app is rendered on the server before it runs in the
// browser, and the browser build of the SDK is loaded there with it. There is
// no window, no document and no storage. It must not fail, and it must not
// keep one visitor's identity for everyone the server renders pages for.
describe('the browser build, loaded on a server', () => {
  it('starts without a page, and keeps no user or visitor', async () => {
    expect(typeof window).toBe('undefined');
    const send = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 200 }));

    expect(() => init('test-key', '1.0.0', 'test', 'https://ingest.example')).not.toThrow();
    expect(() => identify('user-rendered-first')).not.toThrow();
    await expect(log('failed while rendering', 'page.tsx')).resolves.toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const bodies = send.mock.calls.map((call) =>
      JSON.parse((call[1] as RequestInit).body as string),
    );
    // No activity ping either: there is no visitor to count.
    expect(bodies.map((body) => body.message)).toEqual(['failed while rendering']);
    expect(bodies[0].meta.userId).toBeUndefined();
    expect(bodies[0].meta.visitorId).toBeUndefined();
    expect(bodies[0].meta.runtime).toBe('server-render');
    send.mockRestore();
  });

  it("keeps no page's trace: a new one for each header, and none on what it reports", async () => {
    const send = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 200 }));
    const traceOf = (header: string) => /^00-([0-9a-f]{32})-[0-9a-f]{16}-01$/.exec(header)?.[1];

    const first = traceOf(traceparent());
    const second = traceOf(traceparent());
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('catch.dev/trace')]).toBeUndefined();

    init('test-key', '1.0.0', 'test', 'https://ingest.example');
    await log('failed while rendering, again', 'page.tsx');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const [body] = send.mock.calls.map((call) =>
      JSON.parse((call[1] as RequestInit).body as string),
    );
    expect(body.message).toBe('failed while rendering, again');
    expect('traceId' in body).toBe(false);
    expect('spanId' in body).toBe(false);
    send.mockRestore();
  });
});

// A service worker, or a shared or dedicated one, bundled with the browser
// build: it has a `location`, its own script's, and no window or document. It
// serves every page of the site at once, as a server serves many people.
describe('the browser build, in a worker', () => {
  beforeAll(() => {
    (globalThis as { location?: unknown }).location = { pathname: '/sw.js' };
  });

  afterAll(() => {
    delete (globalThis as { location?: unknown }).location;
  });

  it("keeps no page's trace: a new one for each header, and none on what it reports", async () => {
    const send = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 200 }));
    const traceOf = (header: string) => /^00-([0-9a-f]{32})-[0-9a-f]{16}-01$/.exec(header)?.[1];
    init('test-key', '1.0.0', 'test', 'https://ingest.example');

    // Two failures, met while serving two pages.
    await log('the fetch for /orders failed', 'sw.js');
    await log('the fetch for /settings failed', 'sw.js');
    const first = traceOf(traceparent());
    const second = traceOf(traceparent());
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('catch.dev/trace')]).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 10));
    const bodies = send.mock.calls.map((call) =>
      JSON.parse((call[1] as RequestInit).body as string),
    );
    expect(bodies.map((body) => body.message)).toEqual([
      'the fetch for /orders failed',
      'the fetch for /settings failed',
    ]);
    for (const body of bodies) {
      expect('traceId' in body).toBe(false);
      expect('spanId' in body).toBe(false);
    }
    send.mockRestore();
  });
});
