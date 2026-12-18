import { init, log, traceparent } from '@catch.dev/core';
import { jest } from '@jest/globals';

// Trace context on a server: a `traceparent` header for a request the server
// sends on, and the trace of the request being handled, passed with an error.

const HEADER = /^00-([0-9a-f]{32})-([0-9a-f]{16})-(0[01])$/;
const KEPT = Symbol.for('catch.dev/trace');
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN = '00f067aa0ba902b7';

/** The parts of a header this SDK wrote, failing the test if it is not one. */
function partsOf(header: string) {
  expect(header).toHaveLength(55);
  const parts = HEADER.exec(header);
  expect(parts).not.toBeNull();
  const [, traceId, spanId, flags] = parts!;
  return { traceId, spanId, flags };
}

/** Run `body` with `crypto` in place of the process's own (undefined: none), then put it back. */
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
// of filling the one it is given, and Math.random held at 0 where there is no
// crypto (Node 18). Each gives up after a thousand calls (crypto refuses,
// Math.random gives 0.5), so that a version that draws until it gets something
// else fails here, and doesn't hang.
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

describe('trace context (node)', () => {
  let send: jest.SpiedFunction<typeof fetch>;
  const sent = () =>
    send.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string));
  /** Report an error with these details, and return what was sent. */
  async function reported(meta: Record<string, unknown>) {
    const message = `reported with ${JSON.stringify(meta)}`;
    expect(await log(message, 'api.js', undefined, undefined, new Error(message), meta)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const events = sent().filter((body) => body.message === message);
    expect(events).toHaveLength(1);
    return events[0];
  }

  beforeAll(() => {
    init('test-key', '1.2.3', 'test', 'https://ingest.example');
  });

  beforeEach(() => {
    send = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 200 }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes a header with a new trace at every call, and keeps nothing', () => {
    const headers = Array.from({ length: 20 }, () => partsOf(traceparent()));
    expect(new Set(headers.map((header) => header.traceId)).size).toBe(20);
    expect(new Set(headers.map((header) => header.spanId)).size).toBe(20);
    expect(headers.every((header) => header.flags === '01')).toBe(true);
    expect(partsOf(traceparent({ sampled: false })).flags).toBe('00');
    expect((globalThis as Record<symbol, unknown>)[KEPT]).toBeUndefined();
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
    'writes a new trace and span id at every call from a crypto that %s and a working Math.random',
    (_, standIn) => {
      const headers = withCrypto(zeroCrypto(standIn), () =>
        Array.from({ length: 5 }, () => partsOf(traceparent())),
      );
      expect(new Set(headers.map((header) => header.traceId)).size).toBe(5);
      expect(new Set(headers.map((header) => header.spanId)).size).toBe(5);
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

  it('keeps nothing even where something has put a `location` on the server', () => {
    (globalThis as { location?: unknown }).location = { pathname: '/' };
    try {
      expect(partsOf(traceparent()).traceId).not.toBe(partsOf(traceparent()).traceId);
      expect((globalThis as Record<symbol, unknown>)[KEPT]).toBeUndefined();
    } finally {
      delete (globalThis as { location?: unknown }).location;
    }
  });

  it("reports an error with the trace and span of the request's traceparent, and never the header itself", async () => {
    const event = await reported({ traceparent: `00-${TRACE}-${SPAN}-01`, route: '/orders/:id' });
    expect(event.traceId).toBe(TRACE);
    expect(event.spanId).toBe(SPAN);
    expect(event.meta).toEqual({ runtime: 'node', route: '/orders/:id' });
  });

  it('reports an error without a traceparent with no trace at all', async () => {
    const event = await reported({ route: '/orders/:id' });
    expect('traceId' in event).toBe(false);
    expect('spanId' in event).toBe(false);
  });

  it.each([
    ['with spaces and tabs around it', ` \t00-${TRACE}-${SPAN}-01 `],
    ['with flags 00: not sampled, and still the trace', `00-${TRACE}-${SPAN}-00`],
    ['of a later version, with a field of its own after the flags', `01-${TRACE}-${SPAN}-01-later`],
    ['of a later version, as long as version 00', `cc-${TRACE}-${SPAN}-09`],
  ])('reads a traceparent %s', async (_, header) => {
    const event = await reported({ traceparent: header });
    expect(event.traceId).toBe(TRACE);
    expect(event.spanId).toBe(SPAN);
    expect(event.meta.traceparent).toBeUndefined();
  });

  it.each([
    ['in capitals', `00-${TRACE.toUpperCase()}-${SPAN}-01`],
    ['with a trace id a character short', `00-${TRACE.slice(1)}-${SPAN}-01`],
    ['with a span id a character short', `00-${TRACE}-${SPAN.slice(1)}-01`],
    ['with no flags', `00-${TRACE}-${SPAN}`],
    ['with other dashes', `00_${TRACE}_${SPAN}_01`],
    ['of version ff', `ff-${TRACE}-${SPAN}-01`],
    ['of version 00, with more after the flags', `00-${TRACE}-${SPAN}-01-more`],
    ['with a trace id of zeros', `00-${'0'.repeat(32)}-${SPAN}-01`],
    ['with a span id of zeros', `00-${TRACE}-${'0'.repeat(16)}-01`],
    ['that is two headers joined into one', `00-${TRACE}-${SPAN}-01, 00-${TRACE}-${SPAN}-01`],
    ['that is two later ones joined into one', `01-${TRACE}-${SPAN}-01, 01-${TRACE}-${SPAN}-01`],
    ['that is a list of headers', [`00-${TRACE}-${SPAN}-01`]],
    ['that is empty', ''],
    ['that is a number', 42],
    ['that is an object', { traceId: TRACE, spanId: SPAN }],
    ['that is null', null],
  ])('leaves out a traceparent %s, header and all', async (_, header) => {
    const event = await reported({ traceparent: header });
    expect('traceId' in event).toBe(false);
    expect('spanId' in event).toBe(false);
    expect(event.meta).toEqual({ runtime: 'node' });
  });
});
