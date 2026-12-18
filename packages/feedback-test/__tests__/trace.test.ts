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
});
