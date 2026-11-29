import { init, identify, log } from '@catch.dev/core';
import { jest } from '@jest/globals';

// How events are sent and retried. Time is faked throughout, so "a minute
// later" costs nothing, and anything that waited by looping would hang here
// instead of passing.
describe('sending and retrying events (node)', () => {
  const MINUTE = 60 * 1000;
  const answer = (status: number, headers: Record<string, string> = {}) =>
    new Response(status === 204 ? null : '', { status, headers });

  let send: jest.SpiedFunction<typeof fetch>;
  const bodies = () =>
    send.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string));
  const sentWith = (message: string) =>
    bodies().filter((body) => body.message === message).length;

  beforeAll(() => {
    init('test-key', '1.2.3', 'test', 'https://ingest.example');
  });

  // Each test starts a day after the one before. The SDK keeps counts per
  // minute and a clock that restarted at "now" would carry them over.
  let day = 0;
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.UTC(2030, 0, 1 + day++) });
    send = jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(200));
  });

  afterEach(async () => {
    // Let anything still queued go out, and move past the per-minute limit.
    send.mockResolvedValue(answer(200));
    await jest.advanceTimersByTimeAsync(3 * 60 * MINUTE);
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('sends an event once, as the strings the server expects', async () => {
    const error = new Error('boom');
    expect(await log('boom', 'app.js', 12, 34, error, { plan: 'pro', n: 5 })).toBe(true);
    await jest.advanceTimersByTimeAsync(0);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('https://ingest.example/api/v1/event');
    const [body] = bodies();
    expect(body).toMatchObject({
      message: 'boom',
      source: 'app.js',
      line: '12',
      // Used to be sent as the line again.
      column: '34',
      key: 'test-key',
      version: '1.2.3',
      environment: 'test',
    });
    expect(body.stack).toContain('boom');
    // meta is a flat map of strings; the server refuses anything else.
    expect(body.meta).toEqual({ runtime: 'node', plan: 'pro', n: '5' });
  });

  it('counts an empty answer as delivered and never sends it again', async () => {
    // The ingest route used to answer 200 with no body. That was read as a
    // failure and the event went out again and again.
    send.mockResolvedValue(answer(200));
    await log('empty answer', 'a.js');
    await jest.advanceTimersByTimeAsync(2 * 60 * MINUTE);
    expect(sentWith('empty answer')).toBe(1);
  });

  it('tries again later when the server is unreachable, without holding anything up', async () => {
    send.mockRejectedValue(new TypeError('fetch failed'));
    await log('unreachable', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('unreachable')).toBe(1);

    // Other timers keep running while the event waits for its retry. The old
    // loop gave nothing else a turn for a whole minute.
    let ticks = 0;
    const ticking = setInterval(() => (ticks += 1), 1000);
    await jest.advanceTimersByTimeAsync(59 * 1000);
    expect(ticks).toBe(59);
    expect(sentWith('unreachable')).toBe(1);
    clearInterval(ticking);

    // A minute after the failure it goes again, and this time it arrives.
    send.mockResolvedValue(answer(200));
    await jest.advanceTimersByTimeAsync(2 * 1000);
    expect(sentWith('unreachable')).toBe(2);
    await jest.advanceTimersByTimeAsync(2 * 60 * MINUTE);
    expect(sentWith('unreachable')).toBe(2);
  });

  it('gives up after five attempts, each later than the last', async () => {
    send.mockRejectedValue(new TypeError('fetch failed'));
    await log('never arrives', 'a.js');
    await jest.advanceTimersByTimeAsync(0);

    const attemptsAfter = async (minutes: number) => {
      await jest.advanceTimersByTimeAsync(minutes * MINUTE);
      return sentWith('never arrives');
    };
    expect(await attemptsAfter(0)).toBe(1);
    expect(await attemptsAfter(1)).toBe(2); // +1 min
    expect(await attemptsAfter(1)).toBe(2);
    expect(await attemptsAfter(1)).toBe(3); // +2 min
    expect(await attemptsAfter(4)).toBe(4); // +4 min
    expect(await attemptsAfter(8)).toBe(5); // +8 min
    expect(await attemptsAfter(600)).toBe(5);
  });

  it('does not retry what the server refused, and waits as long as it is asked to', async () => {
    send.mockResolvedValue(answer(400));
    await log('malformed', 'a.js');
    send.mockResolvedValue(answer(401));
    await log('bad key', 'a.js');
    await jest.advanceTimersByTimeAsync(30 * MINUTE);
    expect(sentWith('malformed')).toBe(1);
    expect(sentWith('bad key')).toBe(1);

    send.mockResolvedValue(answer(429, { 'retry-after': '300' }));
    await log('too many', 'a.js');
    await jest.advanceTimersByTimeAsync(4 * MINUTE);
    expect(sentWith('too many')).toBe(1);
    send.mockResolvedValue(answer(200));
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(sentWith('too many')).toBe(2);
  });

  it('retries a server error', async () => {
    send.mockResolvedValue(answer(503));
    await log('server down', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    send.mockResolvedValue(answer(200));
    await jest.advanceTimersByTimeAsync(61 * 1000);
    expect(sentWith('server down')).toBe(2);
  });

  it('sends at most 120 events a minute and keeps at most 30 waiting', async () => {
    send.mockRejectedValue(new TypeError('fetch failed'));
    const accepted: boolean[] = [];
    for (let i = 0; i < 200; i++) accepted.push(await log(`burst ${i}`, 'a.js'));
    await jest.advanceTimersByTimeAsync(0);
    // An error thrown in a loop must not become a request per turn of the loop.
    expect(accepted.filter(Boolean)).toHaveLength(120);
    expect(send).toHaveBeenCalledTimes(120);

    // All 120 failed; only the newest 30 are kept for another try.
    send.mockClear();
    send.mockResolvedValue(answer(200));
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(send).toHaveBeenCalledTimes(30);
    expect(bodies().map((body) => body.message)).toContain('burst 119');
    expect(bodies().map((body) => body.message)).not.toContain('burst 0');
  });

  // A fetch that never answers, and gives up only when its signal is aborted.
  const hangs = () =>
    send.mockImplementation(
      ((_url: string, request: RequestInit) =>
        new Promise((_resolve, reject) => {
          request.signal!.addEventListener('abort', () =>
            reject(new DOMException('This operation was aborted', 'AbortError')),
          );
        })) as typeof fetch,
    );

  it('gives up on a request that gets no answer in ten seconds, and tries again later', async () => {
    hangs();
    await log('no answer', 'a.js');
    await jest.advanceTimersByTimeAsync(9 * 1000);
    expect(sentWith('no answer')).toBe(1);

    // Ten seconds in, the request is abandoned; a minute after that it goes
    // again. Without the limit it would wait for as long as the socket did.
    send.mockResolvedValue(answer(200));
    await jest.advanceTimersByTimeAsync(2 * 1000 + MINUTE);
    expect(sentWith('no answer')).toBe(2);
  });

  it('does not make a new failure wait behind an older one', async () => {
    send.mockRejectedValue(new TypeError('fetch failed'));
    await log('older', 'a.js');
    // Its first retry (a minute in) fails too, so its next is two minutes on.
    await jest.advanceTimersByTimeAsync(MINUTE + 1000);
    expect(sentWith('older')).toBe(2);

    await log('newer', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('newer')).toBe(1);
    // The newer one is due a minute after it failed, which is before the older
    // one's timer. It used to wait for that timer.
    await jest.advanceTimersByTimeAsync(MINUTE + 1000);
    expect(sentWith('newer')).toBe(2);
    expect(sentWith('older')).toBe(2);
  });

  it('survives the clock being set back', async () => {
    send.mockRejectedValue(new TypeError('fetch failed'));
    await log('before the clock changed', 'a.js');
    await jest.advanceTimersByTimeAsync(0);

    // A month back. The event's retry time is now a month ahead of the clock:
    // it used to wait for the clock to catch up (and, with real timers, to
    // spin on a timer too long for Node to hold).
    jest.setSystemTime(Date.now() - 30 * 24 * 60 * MINUTE);
    send.mockResolvedValue(answer(200));
    await jest.advanceTimersByTimeAsync(MINUTE + 1000);
    expect(sentWith('before the clock changed')).toBe(2);

  });

  it("starts the minute's allowance over when the clock is set back", async () => {
    send.mockResolvedValue(answer(200));
    // A fresh minute, spent to the last event.
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    for (let i = 0; i < 120; i++) expect(await log(`spending ${i}`, 'a.js')).toBe(true);
    expect(await log('one too many', 'a.js')).toBe(false);

    // An hour back. The minute that was being counted is now in the future:
    // nothing was accepted until the clock had passed it again.
    jest.setSystemTime(Date.now() - 60 * MINUTE);
    expect(await log('after the clock changed', 'a.js')).toBe(true);
  });

  it('never keeps a finished process alive for a retry', async () => {
    const setTimer = globalThis.setTimeout;
    const made: { timer: NodeJS.Timeout; ms?: number }[] = [];
    jest.spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: () => void,
      ms?: number,
    ) => {
      const timer = setTimer(run, ms);
      made.push({ timer, ms });
      return timer;
    }) as typeof setTimeout);
    send.mockRejectedValue(new TypeError('fetch failed'));

    await log('retry timer', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    const retry = made.find(({ ms }) => (ms ?? 0) >= 59 * 1000);
    expect(retry).toBeDefined();
    // A timer that still "has a ref" holds the event loop, and the program, open.
    expect(retry!.timer.hasRef()).toBe(false);
  });

  it('prints nothing', async () => {
    const printed = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => {}),
    );
    init('test-key', '1.2.3', 'test', 'https://ingest.example');
    await log('quiet', 'a.js');
    send.mockRejectedValue(new TypeError('fetch failed'));
    await log('quiet failure', 'a.js');
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    // The access key and the message used to go to the host's console.
    for (const spy of printed) expect(spy).not.toHaveBeenCalled();
  });

  it('sends nothing for identify: a server has no single user or visitor', async () => {
    // It used to send a "ping", which counted nobody: an event on a server has
    // no visitor. A user is named per request, with the event itself.
    identify('user-1');
    await log('whose error', 'a.js');
    await jest.advanceTimersByTimeAsync(0);

    expect(sentWith('ping')).toBe(0);
    const [event] = bodies().filter((body) => body.message === 'whose error');
    expect(event.meta.userId).toBeUndefined();
    expect(event.meta.visitorId).toBeUndefined();
  });

  it('never throws into the caller', async () => {
    send.mockImplementation(() => {
      throw new Error('transport exploded');
    });
    await expect(log('still fine', 'a.js')).resolves.toBe(true);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(log('odd meta', 'a.js', 1, 1, undefined, { circular })).resolves.toBe(true);
  });
});
