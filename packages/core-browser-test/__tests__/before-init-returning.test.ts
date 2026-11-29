import { jest } from '@jest/globals';
import { init, identify, log } from '@catch.dev/core/browser';

// A returning visitor: an earlier visit left its ids in storage. On this visit
// the app names the signed-in user before init() has run (in React a child's
// effect runs before its parent's).
describe('before init(), in a browser that has been here before', () => {
  it('reports the user named on this page, not the one an earlier visit left', async () => {
    localStorage.setItem('catchdev.userId', 'user-from-last-week');
    localStorage.setItem('catchdev.visitorId', 'visitor-from-last-week');
    const send = jest.fn(async () => ({ status: 200, headers: { get: () => null } }));
    window.fetch = send as any;

    identify('user-signed-in-today');
    // Nothing is stored before init(): the app has not said yet whether
    // anything may be.
    expect(localStorage.getItem('catchdev.userId')).toBe('user-from-last-week');

    init('test-key', '1.0.0', 'test', 'https://ingest.example');
    await log('first event', 'a.js');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const bodies = send.mock.calls.map((call) =>
      JSON.parse(((call as unknown[])[1] as RequestInit).body as string),
    );
    const event = bodies.find((body) => body.message === 'first event');
    // The stored id used to win: the event went out under last week's user.
    expect(event.meta.userId).toBe('user-signed-in-today');
    expect(localStorage.getItem('catchdev.userId')).toBe('user-signed-in-today');
    // The browser itself is the same visitor as last week.
    expect(event.meta.visitorId).toBe('visitor-from-last-week');
    expect(localStorage.getItem('catchdev.visitorId')).toBe('visitor-from-last-week');

    // identify() before init() could not send its activity ping (no key yet).
    // That must not count as the ping for the next five minutes: the first
    // thing the visitor does after init() is counted.
    expect(bodies.filter((body) => body.message === 'ping')).toHaveLength(0);
    document.dispatchEvent(new Event('click'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const pings = send.mock.calls
      .map((call) => JSON.parse(((call as unknown[])[1] as RequestInit).body as string))
      .filter((body) => body.message === 'ping');
    expect(pings).toHaveLength(1);
    expect(pings[0].meta.userId).toBe('user-signed-in-today');
  });
});
