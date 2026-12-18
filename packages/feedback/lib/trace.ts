// The page's trace (W3C Trace Context, https://www.w3.org/TR/trace-context/):
// a copy of the few lines in @catch.dev/core, which this package doesn't depend
// on. Both keep the trace in the same place on the page and by the same rules,
// so a report and the page's errors name the same trace.

export interface TraceparentOptions {
  /**
   * Whether the trace is to be recorded by the tracing tools along its way:
   * `false` writes the flags as `00`, which asks them not to. Catch reads the
   * trace either way. Default true.
   */
  sampled?: boolean;
}

const ZEROS = /^0+$/;
const TRACE_ID = /^[0-9a-f]{32}$/;

type RandomSource = { getRandomValues?: (array: Uint8Array) => Uint8Array };

/**
 * The global object: the window on a page, `self` in a worker. A browser older
 * than `globalThis` (Chrome 71, Firefox 65, Safari 12.1) can still parse this
 * package, whose syntax is ES2018, and a bare `globalThis` there throws.
 */
function theGlobal(): Record<PropertyKey, unknown> | undefined {
  if (typeof globalThis !== 'undefined') return globalThis as unknown as Record<PropertyKey, unknown>;
  if (typeof window !== 'undefined') return window as unknown as Record<PropertyKey, unknown>;
  if (typeof self !== 'undefined') return self as unknown as Record<PropertyKey, unknown>;
  return undefined;
}

/** Random bytes from `crypto`, where there is one. */
function fromCrypto(values: Uint8Array): void {
  try {
    const random = theGlobal()?.crypto as RandomSource | undefined;
    if (typeof random?.getRandomValues === 'function') random.getRandomValues(values);
  } catch {
    // Refused: the bytes are left as they were.
  }
}

/** Random bytes from Math.random. */
function fromMathRandom(values: Uint8Array): void {
  for (let i = 0; i < values.length; i++) values[i] = Math.floor(Math.random() * 256);
}

// How many times a source is asked while the id comes out as zeros. A working
// one all but never gives zeros (once in 2^64 span ids). One that gives nothing
// gives zeros every time: a `crypto` that fills nothing, a polyfill's that
// returns a new array instead of filling the one it is given, Math.random held
// at 0. Asking it until it gives anything else never ends.
const DRAWS = 3;

/**
 * This many random bytes as lowercase hex, from `crypto`, or from Math.random
 * where `crypto` gives only zeros. Never all zeros: an id of zeros names nothing.
 */
function randomId(bytes: number): string {
  const values = new Uint8Array(bytes);
  const zeros = () => values.every((value) => value === 0);
  for (let draw = 0; draw < DRAWS && zeros(); draw++) fromCrypto(values);
  for (let draw = 0; draw < DRAWS && zeros(); draw++) fromMathRandom(values);
  // Zeros from both: the id is made non-zero by setting its last byte.
  if (zeros()) values[bytes - 1] = 1;
  let id = '';
  for (const value of values) id += value.toString(16).padStart(2, '0');
  return id;
}

/** Where the page's trace is kept, under a name every copy of Catch's SDKs knows. */
const PAGE_TRACE = Symbol.for('catch.dev/trace');

/**
 * The path of the page, or undefined where there is none: a server rendering
 * the app, or a worker. A service worker or a shared one has a `location` too,
 * its own script's, and serves every page of the site at once. So a page is
 * judged by its window and its document, as in @catch.dev/core.
 */
function pagePath(): string | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
  try {
    return typeof location === 'undefined' ? undefined : String(location.pathname);
  } catch {
    return undefined;
  }
}

/**
 * The trace of the page as it is now. Each call compares the page's path with
 * the last call's: the same path keeps the trace, another begins a new one. A
 * page that leaves a path and comes back with no call in between keeps the
 * first trace. None where there is no page.
 */
export function pageTraceId(): string | undefined {
  const path = pagePath();
  const page = theGlobal();
  if (path === undefined || page === undefined) return undefined;
  try {
    const kept = page[PAGE_TRACE] as { traceId?: unknown; path?: unknown } | null;
    if (
      kept?.path === path &&
      typeof kept.traceId === 'string' &&
      TRACE_ID.test(kept.traceId) &&
      !ZEROS.test(kept.traceId)
    ) {
      return kept.traceId;
    }
  } catch {
    // Whatever is there can't be read. It is replaced below.
  }
  const traceId = randomId(16);
  try {
    page[PAGE_TRACE] = { traceId, path };
  } catch {
    // It can't be replaced: this trace is for this call alone.
  }
  return traceId;
}

/**
 * A `traceparent` header for a request your page is about to send, so that the
 * server that answers it can be linked to this page, and to what its visitors
 * report from it:
 *
 *     fetch('/api/orders', { headers: { traceparent: traceparent() } });
 *
 * The trace is the page's, and the one a report carries. It stays while each
 * call finds the page on the path of the call before, and a call on another
 * path begins a new one. Each call makes a new span id, for the header alone.
 * Where there is no page (a worker), each call begins a new trace.
 */
export function traceparent(options?: TraceparentOptions): string {
  const flags = options?.sampled === false ? '00' : '01';
  return `00-${pageTraceId() ?? randomId(16)}-${randomId(8)}-${flags}`;
}
