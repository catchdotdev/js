import { jest } from '@jest/globals';
import { CatchDev } from '../../feedback/lib/catchdev';
import { traceparent } from '../../feedback/lib/trace';

// The widget's copy of the page's trace (W3C Trace Context). It keeps the trace
// where the error tracker (@catch.dev/core) keeps it, by the same rules, so the
// two name the same trace on one page.

const HEADER = /^00-([0-9a-f]{32})-([0-9a-f]{16})-(0[01])$/;
const KEPT = Symbol.for('catch.dev/trace');
const page = globalThis as unknown as Record<symbol, unknown>;

/** The parts of a header the widget wrote, failing the test if it is not one. */
function partsOf(header: string) {
  expect(header).toHaveLength(55);
  const parts = HEADER.exec(header);
  expect(parts).not.toBeNull();
  const [, traceId, spanId, flags] = parts!;
  return { traceId, spanId, flags };
}
const pageTrace = () => partsOf(traceparent()).traceId;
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

beforeEach(() => {
  goTo('/');
  delete page[KEPT];
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the widget's traceparent()", () => {
  it('writes version 00, the trace, a new span at every call, and flags 01 unless not sampled', () => {
    const first = partsOf(traceparent());
    const second = partsOf(traceparent({ sampled: false }));
    expect(first.flags).toBe('01');
    expect(second.flags).toBe('00');
    expect(second.traceId).toBe(first.traceId);
    expect(second.spanId).not.toBe(first.spanId);
    // The same function on the object the script tag puts on the page.
    expect(partsOf(CatchDev.traceparent()).traceId).toBe(first.traceId);
  });

  it('keeps one trace for the path, and begins a new one on another path', () => {
    const home = pageTrace();
    expect(pageTrace()).toBe(home);
    goTo('/orders/42?tab=items#total');
    const order = pageTrace();
    expect(order).not.toBe(home);
    goTo('/orders/42');
    expect(pageTrace()).toBe(order);
  });

  it("compares the path with the last call's, so a page that leaves a path and comes back with no call in between keeps its trace", () => {
    const home = pageTrace();
    // Nothing asks for the trace on the way: no request, no report.
    goTo('/orders/42');
    goTo('/orders/42/items');
    goTo('/');
    expect(pageTrace()).toBe(home);
    expect(page[KEPT]).toEqual({ traceId: home, path: '/' });
    // With a call on another path, the way back begins a new trace.
    goTo('/orders/42');
    pageTrace();
    goTo('/');
    expect(pageTrace()).not.toBe(home);
  });

  it('takes up the trace the error tracker made, and keeps its own where the tracker finds it', () => {
    // What @catch.dev/core leaves on the page.
    const theirs = 'abcdef0123456789abcdef0123456789';
    page[KEPT] = { traceId: theirs, path: '/' };
    expect(pageTrace()).toBe(theirs);

    goTo('/checkout');
    const ours = pageTrace();
    expect(page[KEPT]).toEqual({ traceId: ours, path: '/checkout' });
  });

  it('replaces whatever else is kept under its name', () => {
    const unreadable = {};
    Object.defineProperty(unreadable, 'path', {
      get() {
        throw new Error('not for reading');
      },
    });
    for (const value of [
      'a string',
      null,
      unreadable,
      { traceId: 'ABCDEF0123456789ABCDEF0123456789', path: '/' },
      { traceId: '0'.repeat(32), path: '/' },
      { traceId: 'abcdef0123456789abcdef0123456789', path: '/elsewhere' },
    ]) {
      page[KEPT] = value;
      const traceId = pageTrace();
      expect(traceId).not.toBe('abcdef0123456789abcdef0123456789');
      expect(page[KEPT]).toEqual({ traceId, path: '/' });
    }
  });

  it('never makes an id of zeros', () => {
    const random = jest
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementationOnce(((array: Uint8Array) => array) as typeof crypto.getRandomValues);
    const { traceId, spanId } = partsOf(traceparent());
    expect(random.mock.calls.length).toBeGreaterThan(2);
    expect(traceId).not.toMatch(/^0+$/);
    expect(spanId).not.toMatch(/^0+$/);

    // Where there is no crypto: from Math.random, zeros first.
    const crypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      delete page[KEPT];
      let calls = 0;
      jest.spyOn(Math, 'random').mockImplementation(() => (calls++ < 16 ? 0 : 0.5));
      expect(partsOf(traceparent()).traceId).toBe('80'.repeat(16));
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
});
