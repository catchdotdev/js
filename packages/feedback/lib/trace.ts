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

/** Random bytes from `crypto` where there is one, else from Math.random. */
function fillRandom(values: Uint8Array): void {
  const random = (globalThis as { crypto?: RandomSource }).crypto;
  try {
    if (typeof random?.getRandomValues === 'function') {
      random.getRandomValues(values);
      return;
    }
  } catch {
    // Refused: Math.random below.
  }
  for (let i = 0; i < values.length; i++) values[i] = Math.floor(Math.random() * 256);
}

// How many times an id is drawn while it comes out as zeros. A working source
// all but never gives zeros (once in 2^64 span ids); one that gives only zeros
// (a test's stand-in for `crypto` that fills nothing, Math.random held at 0)
// gives them every time, and drawing until it gives anything else never ends.
const DRAWS = 3;

/** This many random bytes as lowercase hex. Never all zeros: an id of zeros names nothing. */
function randomId(bytes: number): string {
  const values = new Uint8Array(bytes);
  const zeros = () => values.every((value) => value === 0);
  for (let draw = 1; draw <= DRAWS; draw++) {
    fillRandom(values);
    if (!zeros()) break;
  }
  // Zeros every time: the id is made non-zero by setting its last byte.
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
 * The trace of the page as it is now. One for each path it shows: a page that
 * moves to another path begins a new one. None where there is no page.
 */
export function pageTraceId(): string | undefined {
  const path = pagePath();
  if (path === undefined) return undefined;
  const page = globalThis as unknown as Record<symbol, unknown>;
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
 * The trace is the page's: the same for every request sent from one path, and
 * the one a report sent from that path carries. Each call makes a new span id.
 * Where there is no page, each call begins a new trace.
 */
export function traceparent(options?: TraceparentOptions): string {
  const flags = options?.sampled === false ? '00' : '01';
  return `00-${pageTraceId() ?? randomId(16)}-${randomId(8)}-${flags}`;
}
