import { init, identify, log } from '@catch.dev/core/browser';
import { jest } from '@jest/globals';
import { TextEncoder as NodeTextEncoder } from 'node:util';

// Every browser has TextEncoder; the test environment's stand-in for one does not.
(globalThis as any).TextEncoder ??= NodeTextEncoder;

// What the SDK does to the page it is loaded into: what it listens to, what
// it stores, and what it sends.
describe('in the page (browser)', () => {
  const MINUTE = 60 * 1000;
  const answer = (status = 200) =>
    ({ status, headers: { get: () => null } }) as unknown as Response;

  let send: jest.Mock;
  const bodies = () =>
    send.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string));
  const sentWith = (message: string) =>
    bodies().filter((body) => body.message === message);

  // The app's own handler and its own storage, set up before the SDK starts.
  const appOnError = jest.fn();
  beforeAll(() => {
    window.onerror = appOnError as unknown as OnErrorEventHandler;
    localStorage.setItem('userId', 'the-apps-own-user-id');
    localStorage.setItem('vid', 'the-apps-own-vid');
    window.fetch = jest.fn() as any;
    init('test-key', '1.0.0', 'test', 'https://ingest.example');
  });

  let day = 0;
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.UTC(2030, 0, 1 + day++) });
    send = jest.fn(async () => answer());
    window.fetch = send as any;
  });

  afterEach(async () => {
    await jest.advanceTimersByTimeAsync(3 * 60 * MINUTE);
    jest.useRealTimers();
  });

  it("leaves the app's own error handler in place and reports alongside it", async () => {
    expect(window.onerror).toBe(appOnError);

    const error = new Error('render failed');
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'render failed',
        filename: 'https://app.example/main.js',
        lineno: 10,
        colno: 20,
        error,
      }),
    );
    await jest.advanceTimersByTimeAsync(0);

    expect(appOnError).toHaveBeenCalled();
    expect(sentWith('render failed')).toHaveLength(1);
    expect(sentWith('render failed')[0]).toMatchObject({
      source: 'https://app.example/main.js',
      line: '10',
      column: '20',
    });
  });

  it('reports a promise rejected with anything, or with nothing', async () => {
    const reject = (reason: unknown) => {
      const event = new Event('unhandledrejection') as Event & { reason?: unknown };
      event.reason = reason;
      // Used to read `.message` off the reason and throw when there wasn't one.
      expect(() => window.dispatchEvent(event)).not.toThrow();
    };
    reject(undefined);
    reject(null);
    reject('a plain string');
    reject(new Error('a real error'));
    await jest.advanceTimersByTimeAsync(0);

    expect(sentWith('Unhandled promise rejection')).toHaveLength(2);
    expect(sentWith('a plain string')).toHaveLength(1);
    expect(sentWith('a real error')[0].stack).toContain('a real error');
  });

  it('reports an error-like rejection that is not an Error here', async () => {
    // An Error made in another frame is not an `instanceof Error` in this one.
    const event = new Event('unhandledrejection') as Event & { reason?: unknown };
    event.reason = {
      name: 'TypeError',
      message: 'thrown in another frame',
      stack: 'TypeError: thrown in another frame\n    at frame.js:1:1',
    };
    window.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(0);

    const [reported] = sentWith('thrown in another frame');
    expect(reported.stack).toContain('frame.js:1:1');
  });

  it("keeps to its own storage keys and never sends the app's", async () => {
    await log('who is this', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    const [event] = sentWith('who is this');
    // The app's `userId` used to be read and sent with every event.
    expect(JSON.stringify(event)).not.toContain('the-apps-own-user-id');
    expect(JSON.stringify(event)).not.toContain('the-apps-own-vid');
    expect(event.meta.userId).toBeUndefined();
    expect(event.meta.visitorId).toBe(localStorage.getItem('catchdev.visitorId'));

    identify('user-42');
    // …and identify() used to overwrite it.
    expect(localStorage.getItem('userId')).toBe('the-apps-own-user-id');
    expect(localStorage.getItem('vid')).toBe('the-apps-own-vid');
    expect(localStorage.getItem('catchdev.userId')).toBe('user-42');

    await log('signed in', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('signed in')[0].meta.userId).toBe('user-42');

    // Signing out: an empty id forgets the user.
    identify('');
    expect(localStorage.getItem('catchdev.userId')).toBeNull();
    await log('signed out', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('signed out')[0].meta.userId).toBeUndefined();
  });

  it('keeps working when the browser refuses storage', async () => {
    const refuse = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    const get = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    const set = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    const remove = jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse);
    const unhandled = jest.fn();
    window.addEventListener('unhandledrejection', unhandled);
    try {
      // One click used to start an endless stream of unhandled rejections.
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      identify('user-7');
      await expect(log('no storage', 'a.js')).resolves.toBe(true);
      await jest.advanceTimersByTimeAsync(MINUTE);

      expect(unhandled).not.toHaveBeenCalled();
      const [event] = sentWith('no storage');
      expect(event.meta.userId).toBe('user-7');
      expect(event.meta.visitorId).toMatch(/^[0-9a-f-]{36}$/);
      // The same visitor for the rest of the page.
      await log('no storage again', 'a.js');
      await jest.advanceTimersByTimeAsync(0);
      expect(sentWith('no storage again')[0].meta.visitorId).toBe(event.meta.visitorId);
    } finally {
      identify('');
      window.removeEventListener('unhandledrejection', unhandled);
      get.mockRestore();
      set.mockRestore();
      remove.mockRestore();
    }
  });

  it('sends one activity ping per five minutes, and none once it is turned off', async () => {
    const click = () =>
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    for (let i = 0; i < 20; i++) click();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('ping')).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(4 * MINUTE);
    click();
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('ping')).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    click();
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('ping')).toHaveLength(2);

    // The app's choice: no activity tracking.
    init(undefined, undefined, undefined, undefined, { trackActivity: false });
    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    for (let i = 0; i < 5; i++) click();
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('ping')).toHaveLength(2);
    init(undefined, undefined, undefined, undefined, { trackActivity: true });
  });

  it("marks an activity ping as one, with nothing about the visitor, and leaves the app's own event called ping alone", async () => {
    identify('user-42');
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('ping')).toEqual([
      {
        type: 'activity',
        message: 'ping',
        source: '',
        line: '',
        column: '',
        stack: '',
        time: expect.any(String),
        key: 'test-key',
        version: '1.0.0',
        environment: 'test',
        meta: {},
      },
    ]);

    // Nothing marks this one: the server files it like any other event.
    await log('ping');
    await jest.advanceTimersByTimeAsync(0);
    const own = sentWith('ping')[1];
    expect(own).not.toHaveProperty('type');
    expect(own.meta).toMatchObject({ runtime: 'browser', userId: 'user-42' });
    identify('');
  });

  it('stores nothing when asked not to remember the visitor', async () => {
    // Left behind by an earlier visit, when remembering was on.
    localStorage.setItem('catchdev.visitorId', 'left-by-an-earlier-visit');
    localStorage.setItem('catchdev.userId', 'user-from-before');

    init(undefined, undefined, undefined, undefined, { rememberVisitor: false });
    try {
      // Turning it off removes what was stored…
      expect(localStorage.getItem('catchdev.visitorId')).toBeNull();
      expect(localStorage.getItem('catchdev.userId')).toBeNull();

      // …and nothing new is stored, not the signed-in user either.
      const stored = jest.spyOn(Storage.prototype, 'setItem');
      identify('user-9');
      await log('anonymous visit', 'a.js');
      await log('same visit', 'a.js');
      await jest.advanceTimersByTimeAsync(0);
      expect(stored).not.toHaveBeenCalled();
      stored.mockRestore();
      expect(localStorage.getItem('catchdev.visitorId')).toBeNull();
      expect(localStorage.getItem('catchdev.userId')).toBeNull();

      // Still one visitor and one user for the length of the page, and neither
      // is the one an earlier visit left behind.
      const first = sentWith('anonymous visit')[0].meta;
      expect(first.visitorId).toMatch(/^[0-9a-f-]{36}$/);
      expect(first.userId).toBe('user-9');
      expect(sentWith('same visit')[0].meta.visitorId).toBe(first.visitorId);

      // The visitor agrees to be remembered: the same ids are stored from now.
      init(undefined, undefined, undefined, undefined, { rememberVisitor: true });
      await log('after consent', 'a.js');
      await jest.advanceTimersByTimeAsync(0);
      expect(sentWith('after consent')[0].meta.visitorId).toBe(first.visitorId);
      expect(localStorage.getItem('catchdev.visitorId')).toBe(first.visitorId);
      expect(localStorage.getItem('catchdev.userId')).toBe('user-9');
    } finally {
      init(undefined, undefined, undefined, undefined, { rememberVisitor: true });
      identify('');
    }
  });

  it('follows another tab: a user signed out there is forgotten here', async () => {
    identify('user-in-both-tabs');
    await log('signed in', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('signed in').pop().meta.userId).toBe('user-in-both-tabs');

    // What identify('') in another tab does to the storage both tabs share.
    localStorage.removeItem('catchdev.userId');
    await log('after the other tab signed out', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('after the other tab signed out')[0].meta.userId).toBeUndefined();
  });

  it('counts an answer with no body as delivered', async () => {
    // What the ingest route answered for years: 200 and nothing else. Parsing
    // it as JSON failed, the send was counted as failed, and it was repeated.
    send.mockImplementation(async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
    }));
    await log('empty answer', 'a.js');
    await jest.advanceTimersByTimeAsync(2 * 60 * MINUTE);
    expect(sentWith('empty answer')).toHaveLength(1);
  });

  it('retries on a timer and installs its hooks only once', async () => {
    // A second init (React strict mode) adds nothing.
    init('test-key', '1.0.0', 'test', 'https://ingest.example');
    window.dispatchEvent(new ErrorEvent('error', { message: 'once only' }));
    await jest.advanceTimersByTimeAsync(0);
    expect(sentWith('once only')).toHaveLength(1);

    send.mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });
    await log('offline', 'a.js');
    await jest.advanceTimersByTimeAsync(30 * 1000);
    expect(sentWith('offline')).toHaveLength(1);
    send.mockImplementation(async () => answer());
    await jest.advanceTimersByTimeAsync(31 * 1000);
    expect(sentWith('offline')).toHaveLength(2);
  });

  it('gives up on a request that gets no answer in ten seconds, and tries again later', async () => {
    send.mockImplementation(
      ((_url: string, request: RequestInit) =>
        new Promise((_resolve, reject) => {
          request.signal!.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        })) as any,
    );
    await log('no answer', 'a.js');
    await jest.advanceTimersByTimeAsync(9 * 1000);
    expect(sentWith('no answer')).toHaveLength(1);

    send.mockImplementation(async () => answer());
    await jest.advanceTimersByTimeAsync(2 * 1000 + MINUTE);
    expect(sentWith('no answer')).toHaveLength(2);
  });

  it("lets a small event outlive the page, within a share of the page's allowance", async () => {
    // A browser allows a page 64 KiB of "keepalive" requests in flight, its own
    // beacons included. Asking for it on every event had a burst of errors
    // refused outright and the page's own sendBeacon failing.
    const pending: Array<() => void> = [];
    send.mockImplementation(
      (() =>
        new Promise((resolve) => pending.push(() => resolve(answer())))) as any,
    );
    const keepalive = () =>
      send.mock.calls.map((call) => (call[1] as RequestInit).keepalive);
    const bytes = (index: number) =>
      new TextEncoder().encode((send.mock.calls[index][1] as RequestInit).body as string)
        .length;

    const big = 'x'.repeat(6000);
    for (let i = 0; i < 5; i++) await log(`burst ${i} ${big}`, 'a.js');
    await jest.advanceTimersByTimeAsync(0);

    // About 6 kB each: two fit in the 16 KiB share, the rest go the ordinary way.
    expect(keepalive()).toEqual([true, true, false, false, false]);
    expect(bytes(0) + bytes(1)).toBeLessThanOrEqual(16 * 1024);

    // Once those have been answered the share is free again.
    pending.splice(0).forEach((finish) => finish());
    await jest.advanceTimersByTimeAsync(0);
    await log('after the burst', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    expect(keepalive().pop()).toBe(true);
    pending.splice(0).forEach((finish) => finish());
  });

  it('does not double the slash of an address given with one', async () => {
    init(undefined, undefined, undefined, 'https://slash.example/');
    try {
      await log('to an address with a slash', 'a.js');
      await jest.advanceTimersByTimeAsync(0);
      const call = send.mock.calls.find((sent) =>
        String((sent[1] as RequestInit).body).includes('to an address with a slash'),
      )!;
      expect(call[0]).toBe('https://slash.example/api/v1/event');
    } finally {
      init(undefined, undefined, undefined, 'https://ingest.example');
    }
  });

  it('sends the access key in the body only, and never the cookies of the page', async () => {
    await log('how it is sent', 'a.js');
    await jest.advanceTimersByTimeAsync(0);
    const call = send.mock.calls.find(
      (c) => JSON.parse((c[1] as RequestInit).body as string).message === 'how it is sent',
    )!;
    expect(call[0]).toBe('https://ingest.example/api/v1/event');
    expect((call[1] as RequestInit).credentials).toBe('omit');
  });
});
