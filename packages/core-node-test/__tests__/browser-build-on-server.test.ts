import { jest } from '@jest/globals';
import { init, identify, log } from '@catch.dev/core/browser';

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
});
