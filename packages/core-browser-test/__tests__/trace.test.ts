import { init, log, traceparent } from '@catch.dev/core/browser';
import { jest } from '@jest/globals';

// The page's trace (W3C Trace Context): the `traceparent` header a page sends
// with its requests, and the trace its errors are reported with.

const HEADER = /^00-([0-9a-f]{32})-([0-9a-f]{16})-(0[01])$/;
const KEPT = Symbol.for('catch.dev/trace');
const page = globalThis as unknown as Record<symbol, unknown>;

/** The parts of a header this SDK wrote, failing the test if it is not one. */
function partsOf(header: string) {
  expect(header).toHaveLength(55);
  const parts = HEADER.exec(header);
  expect(parts).not.toBeNull();
  const [, traceId, spanId, flags] = parts!;
  return { traceId, spanId, flags };
}
const pageTrace = () => partsOf(traceparent()).traceId;

/** Go to another path in the page, as an app that routes in the browser does. */
const goTo = (address: string) => history.pushState({}, '', address);

/** Run `body` with `crypto` in place of the page's own (undefined: none), then put it back. */
function withCrypto<T>(crypto: unknown, body: () => T): T {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: crypto, configurable: true });
  try {
    return body();
  } finally {
    if (own) Object.defineProperty(globalThis, 'crypto', own);
    else delete (globalThis as { crypto?: unknown }).crypto;
  }
}

// Random sources that give only zeros, as a test's stand-ins can: a crypto
// that fills nothing (a bare jest.fn()), one that returns a new array instead
// of filling the one it is given, and Math.random held at 0. Each gives up
// after a thousand calls (crypto refuses, Math.random gives 0.5), so that a
// version that draws until it gets something else fails here, and doesn't hang.
const GIVES_UP = 1000;
const zeroCryptos: [string, (array: Uint8Array) => Uint8Array][] = [
  ['fills nothing', (array) => array],
  ['returns a new array instead', (array) => new Uint8Array(array.length).fill(7)],
];
function zeroCrypto(standIn: (array: Uint8Array) => Uint8Array) {
  const crypto = {
    calls: 0,
    getRandomValues(array: Uint8Array) {
      if (++crypto.calls > GIVES_UP) throw new Error('asked too often');
      return standIn(array);
    },
  };
  return crypto;
}

describe("the page's trace (browser)", () => {
  let send: jest.Mock;
  const sent = () =>
    send.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string));
  const sentWith = (message: string) => sent().filter((body) => body.message === message);
  const delivered = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeAll(() => {
    send = jest.fn(async () => ({ status: 200, headers: { get: () => null } }));
    window.fetch = send as any;
    init('test-key', '1.0.0', 'test', 'https://ingest.example');
  });

  beforeEach(() => {
    goTo('/');
    delete page[KEPT];
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes a traceparent header: version 00, the trace, a span, and flags 01 (sampled) by default', () => {
    expect(partsOf(traceparent()).flags).toBe('01');
    expect(partsOf(traceparent({})).flags).toBe('01');
    expect(partsOf(traceparent({ sampled: true })).flags).toBe('01');
  });

  it('writes flags 00 when the trace is not to be sampled, in the same trace', () => {
    const sampled = partsOf(traceparent());
    const unsampled = partsOf(traceparent({ sampled: false }));
    expect(unsampled.flags).toBe('00');
    expect(unsampled.traceId).toBe(sampled.traceId);
  });

  it('keeps one trace for the path, with a new span at every call', () => {
    const headers = Array.from({ length: 20 }, () => partsOf(traceparent()));
    expect(new Set(headers.map((header) => header.traceId)).size).toBe(1);
    expect(new Set(headers.map((header) => header.spanId)).size).toBe(20);
  });

  it('begins a new trace when the page moves to another path, and not for a query or a fragment', () => {
    const home = pageTrace();
    goTo('/orders/42');
    const order = pageTrace();
    expect(order).not.toBe(home);
    goTo('/orders/42?tab=items#total');
    expect(pageTrace()).toBe(order);
    // Back on the first path, after a call on another: the path differs from the
    // last call's, so a new trace again.
    goTo('/');
    const again = pageTrace();
    expect(again).not.toBe(home);
    expect(again).not.toBe(order);
  });

  it("compares the path with the last call's, so a page that leaves a path and comes back with no call in between keeps its trace", () => {
    const home = pageTrace();
    // Nothing asks for the trace on the way: no request, no error.
    goTo('/orders/42');
    goTo('/orders/42/items');
    goTo('/');
    expect(pageTrace()).toBe(home);
    expect(page[KEPT]).toEqual({ traceId: home, path: '/' });
  });

  it('keeps the trace where every copy on the page finds it, and takes up one that another copy made', () => {
    const traceId = pageTrace();
    expect(page[KEPT]).toEqual({ traceId, path: '/' });

    // What another copy of the SDK (the feedback widget's, say) leaves there.
    const theirs = 'abcdef0123456789abcdef0123456789';
    page[KEPT] = { traceId: theirs, path: '/' };
    expect(pageTrace()).toBe(theirs);
  });

  it('names the same trace as a second copy of the SDK on the page', async () => {
    // The CommonJS build: an app and a library it uses can each bring a copy.
    const copy = (await import('../../core/dist/cjs/browser/index.js')) as {
      traceparent: typeof traceparent;
    };
    expect(copy.traceparent).not.toBe(traceparent);
    const first = partsOf(copy.traceparent());
    expect(pageTrace()).toBe(first.traceId);
    goTo('/checkout');
    const second = pageTrace();
    expect(partsOf(copy.traceparent()).traceId).toBe(second);
    expect(second).not.toBe(first.traceId);
  });

  it('replaces whatever else is kept under its name', () => {
    const unreadable = {};
    Object.defineProperty(unreadable, 'traceId', {
      get() {
        throw new Error('not for reading');
      },
    });
    const garbage: unknown[] = [
      'a string',
      42,
      null,
      {},
      unreadable,
      { traceId: 'abcdef0123456789abcdef0123456789' }, // no path
      { traceId: 'abcdef0123456789abcdef0123456789', path: '/elsewhere' },
      { traceId: 'ABCDEF0123456789ABCDEF0123456789', path: '/' },
      { traceId: '0'.repeat(32), path: '/' },
      { traceId: 'abcdef', path: '/' },
      { traceId: 42, path: '/' },
    ];
    for (const value of garbage) {
      page[KEPT] = value;
      const traceId = pageTrace();
      expect(traceId).not.toBe('abcdef0123456789abcdef0123456789');
      expect(page[KEPT]).toEqual({ traceId, path: '/' });
    }
  });

  it('still writes a header when nothing can be kept, with a new trace each time', () => {
    Object.defineProperty(globalThis, KEPT, { value: 'fixed', writable: false, configurable: true });
    try {
      const first = pageTrace();
      expect(pageTrace()).not.toBe(first);
      expect(page[KEPT]).toBe('fixed');
    } finally {
      delete page[KEPT];
    }
  });

  it('never makes an id of zeros, from crypto', () => {
    const random = jest
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementationOnce((array) => array); // left as zeros
    const { traceId, spanId } = partsOf(traceparent());
    expect(random.mock.calls.length).toBeGreaterThan(2);
    expect(traceId).not.toMatch(/^0+$/);
    expect(spanId).not.toMatch(/^0+$/);
  });

  it('never makes an id of zeros, from Math.random where there is no crypto', () => {
    const crypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      // Zeros for the first id, then something else.
      let calls = 0;
      jest.spyOn(Math, 'random').mockImplementation(() => (calls++ < 16 ? 0 : 0.5));
      const { traceId, spanId } = partsOf(traceparent());
      expect(calls).toBeGreaterThan(16);
      expect(traceId).toBe('80'.repeat(16));
      expect(spanId).toBe('80'.repeat(8));
    } finally {
      if (crypto) Object.defineProperty(globalThis, 'crypto', crypto);
      else delete (globalThis as { crypto?: unknown }).crypto;
    }
  });

  it.each(zeroCryptos)('writes a header at once from a crypto that %s', (_, standIn) => {
    const crypto = zeroCrypto(standIn);
    const { traceId, spanId } = withCrypto(crypto, () => partsOf(traceparent()));
    // Three draws for each of the two ids at most, then ids that aren't zeros.
    expect(crypto.calls).toBeLessThanOrEqual(6);
    expect(traceId).not.toMatch(/^0+$/);
    expect(spanId).not.toMatch(/^0+$/);
  });

  it.each(zeroCryptos)(
    'writes a new span id at every call, and a new trace on every path, from a crypto that %s and a working Math.random',
    (_, standIn) => {
      const headers = withCrypto(zeroCrypto(standIn), () =>
        ['/one', '/two', '/three'].flatMap((path) => {
          goTo(path);
          return [partsOf(traceparent()), partsOf(traceparent())];
        }),
      );
      expect(new Set(headers.map((header) => header.traceId)).size).toBe(3);
      expect(new Set(headers.map((header) => header.spanId)).size).toBe(6);
    },
  );

  it('writes a header at once from Math.random held at 0, where there is no crypto', () => {
    let calls = 0;
    jest.spyOn(Math, 'random').mockImplementation(() => (++calls > GIVES_UP ? 0.5 : 0));
    const { traceId, spanId } = withCrypto(undefined, () => partsOf(traceparent()));
    // Three draws of a byte each for the two ids at most.
    expect(calls).toBeLessThanOrEqual(3 * (16 + 8));
    expect(traceId).not.toMatch(/^0+$/);
    expect(spanId).not.toMatch(/^0+$/);
  });

  it('reports an event at once on a new path from a crypto that fills nothing', async () => {
    goTo('/orders/43');
    const crypto = zeroCrypto((array) => array);
    const reported = withCrypto(crypto, () => log('the order did not load', 'orders.js'));
    expect(crypto.calls).toBeLessThanOrEqual(3);
    expect(await reported).toBe(true);
    await delivered();
    const [event] = sentWith('the order did not load');
    expect(event.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(event.traceId).not.toMatch(/^0+$/);
    expect(event.traceId).toBe(pageTrace());
  });

  it("reports an event with the page's trace, and no span", async () => {
    await log('the cart did not load', 'cart.js');
    await delivered();
    const [event] = sentWith('the cart did not load');
    expect(event.traceId).toBe(pageTrace());
    expect('spanId' in event).toBe(false);
    expect(event.meta.traceparent).toBeUndefined();
  });

  it("reports an uncaught error with the trace of the path it happened on", async () => {
    goTo('/settings');
    const traceId = pageTrace();
    window.dispatchEvent(
      new ErrorEvent('error', { message: 'settings failed', error: new Error('settings failed') }),
    );
    await delivered();
    expect(sentWith('settings failed')[0].traceId).toBe(traceId);
  });

  it('reports an event with the trace and span its traceparent names, and never the header itself', async () => {
    const theirs = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    await log('the order failed', 'api.js', undefined, undefined, undefined, {
      traceparent: theirs,
      orderId: 'order-42',
    });
    await delivered();
    const [event] = sentWith('the order failed');
    expect(event.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(event.spanId).toBe('00f067aa0ba902b7');
    expect(event.meta).toEqual(expect.objectContaining({ orderId: 'order-42' }));
    expect(JSON.stringify(event.meta)).not.toContain('traceparent');
    expect(JSON.stringify(event.meta)).not.toContain('4bf92f3577b34da6a3ce929d0e0e4736');
  });

  it("reports an event whose traceparent is not valid with the page's trace, and without the header", async () => {
    await log('a header from somewhere else', 'api.js', undefined, undefined, undefined, {
      traceparent: 'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    });
    await delivered();
    const [event] = sentWith('a header from somewhere else');
    expect(event.traceId).toBe(pageTrace());
    expect('spanId' in event).toBe(false);
    expect(JSON.stringify(event)).not.toContain('4bf92f3577b34da6a3ce929d0e0e4736');
  });

  it('sends no trace with an activity ping', async () => {
    pageTrace();
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await delivered();
    const [ping] = sentWith('ping');
    expect(ping.type).toBe('activity');
    expect('traceId' in ping).toBe(false);
    expect('spanId' in ping).toBe(false);
  });
});
