import { init, log } from '@catch.dev/core/browser';
import { jest } from '@jest/globals';
import { TextEncoder as NodeTextEncoder } from 'node:util';

// Every browser has TextEncoder; the test environment's stand-in for one does not.
(globalThis as any).TextEncoder ??= NodeTextEncoder;

// "Too many requests", in a page: the server says how long to wait, and the
// event is tried again no sooner. Time is faked throughout.
describe('told to wait by the server (browser)', () => {
  const MINUTE = 60 * 1000;
  const answer = (status: number, retryAfter: string | null = null) =>
    ({
      status,
      headers: {
        get: (name: string) => (name.toLowerCase() === 'retry-after' ? retryAfter : null),
      },
    }) as unknown as Response;

  let send: jest.Mock;
  const sentWith = (message: string) =>
    send.mock.calls
      .map((call) => JSON.parse((call[1] as RequestInit).body as string))
      .filter((body) => body.message === message);

  beforeAll(() => {
    window.fetch = jest.fn() as any;
    init('test-key', '1.0.0', 'test', 'https://ingest.example');
  });

  // Each test starts a day after the one before: the SDK keeps counts per
  // minute, and a clock that restarted at "now" would carry them over.
  let day = 0;
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.UTC(2030, 0, 1 + day++) });
  });

  afterEach(async () => {
    // Let anything still queued go out.
    send.mockImplementation(async () => answer(200));
    await jest.advanceTimersByTimeAsync(3 * 60 * MINUTE);
    jest.useRealTimers();
  });

  it('waits as long as it was asked to before it tries an event again', async () => {
    send = jest.fn(async () => answer(429, '300'));
    window.fetch = send as any;

    await log('too many at once', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('too many at once')).toHaveLength(1);

    // By itself it would try again after a minute. The server asked for five.
    await jest.advanceTimersByTimeAsync(5 * MINUTE - 1000);
    expect(sentWith('too many at once')).toHaveLength(1);

    send.mockImplementation(async () => answer(200));
    await jest.advanceTimersByTimeAsync(2000);
    expect(sentWith('too many at once')).toHaveLength(2);
    // Taken this time: it is not sent a third time.
    await jest.advanceTimersByTimeAsync(60 * MINUTE);
    expect(sentWith('too many at once')).toHaveLength(2);
  });

  it('never waits longer than half an hour, whatever it was asked', async () => {
    send = jest.fn(async () => answer(429, String(24 * 60 * 60)));
    window.fetch = send as any;

    await log('asked to wait a day', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('asked to wait a day')).toHaveLength(1);

    send.mockImplementation(async () => answer(200));
    await jest.advanceTimersByTimeAsync(30 * MINUTE - 1000);
    expect(sentWith('asked to wait a day')).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(2000);
    expect(sentWith('asked to wait a day')).toHaveLength(2);
  });

  it('takes an answer without the header as "try again in a minute"', async () => {
    send = jest.fn(async () => answer(429));
    window.fetch = send as any;

    await log('no time given', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    send.mockImplementation(async () => answer(200));
    await jest.advanceTimersByTimeAsync(MINUTE - 1000);
    expect(sentWith('no time given')).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(2000);
    expect(sentWith('no time given')).toHaveLength(2);
  });
});
