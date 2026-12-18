import { pagePath } from "@catch.dev/globals";

// Trace context, as the W3C writes it (https://www.w3.org/TR/trace-context/)
// and OpenTelemetry uses it. A `traceparent` header names the trace a request
// belongs to and the span that made it:
//
//   00-<trace id: 32 hex>-<span id: 16 hex>-<flags: 01 sampled, 00 not>
//
// An error reported with the trace of the request that led to it links the
// two: the page that sent the request, the server that failed, and what each
// of them reported.

export interface TraceparentOptions {
  /**
   * Whether the trace is to be recorded by the tracing tools along its way:
   * `false` writes the flags as `00`, which asks them not to. Catch reads the
   * trace either way. Default true.
   */
  sampled?: boolean;
}

/** The trace and the span that one `traceparent` header names. */
export interface Trace {
  traceId: string;
  spanId: string;
}

const ZEROS = /^0+$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}/;

type RandomSource = { getRandomValues?: (array: Uint8Array) => Uint8Array };

/**
 * Random bytes from `crypto` where there is one (Node 18 has none by default),
 * else from Math.random.
 */
function fillRandom(values: Uint8Array): void {
  const random = (globalThis as { crypto?: RandomSource }).crypto;
  try {
    if (typeof random?.getRandomValues === "function") {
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
  let id = "";
  for (const value of values) id += value.toString(16).padStart(2, "0");
  return id;
}

// Where the page's trace is kept: on the page itself, under a name every copy
// of this SDK knows, the feedback widget's included. Two copies on one page
// (an app and a library it uses, each with its own) then name the same trace.
const PAGE_TRACE = Symbol.for("catch.dev/trace");

/**
 * The trace of the page as it is now. One for each path it shows: a page that
 * moves to another path (an app that routes in the browser) begins a new one.
 * None where there is no page (a server rendering the app, a worker), as a
 * server handles many people's requests at once.
 */
export function pageTraceId(): string | undefined {
  const path = pagePath();
  if (path === undefined) return undefined;
  const page = globalThis as unknown as Record<symbol, unknown>;
  try {
    const kept = page[PAGE_TRACE] as { traceId?: unknown; path?: unknown } | null;
    if (
      kept?.path === path &&
      typeof kept.traceId === "string" &&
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
 * A `traceparent` header for a request your code is about to send, so that
 * the server that answers it, and the errors either side reports, can be
 * linked:
 *
 *     fetch('/api/orders', { headers: { traceparent: traceparent() } });
 *
 * In a browser the trace is the page's: the same for every request sent from
 * one path, and the one the page's own errors are reported with. Each call
 * makes a new span id. On a server, and in a worker, each call begins a new
 * trace and nothing is kept. On a server the trace to report an error with is
 * the one of the request being handled, passed to `log()` as
 * `meta.traceparent`.
 */
export function traceparent(options?: TraceparentOptions): string {
  const flags = options?.sampled === false ? "00" : "01";
  return `00-${pageTraceId() ?? randomId(16)}-${randomId(8)}-${flags}`;
}

/**
 * The trace and the span that a `traceparent` header names, or undefined when
 * the value is not one such header: not a string, not of that form, version
 * `ff`, an id of zeros, or two headers joined into one (", ").
 */
export function readTraceparent(value: unknown): Trace | undefined {
  if (typeof value !== "string") return undefined;
  const header = value.trim();
  const parts = TRACEPARENT.exec(header);
  if (!parts) return undefined;
  const [, version, traceId, spanId] = parts;
  if (version === "ff") return undefined;
  // Version 00 is exactly this long. A later version may add fields after the
  // flags, each after a dash.
  if (version === "00" ? header.length !== 55 : header.length > 55 && header[55] !== "-") {
    return undefined;
  }
  if (ZEROS.test(traceId) || ZEROS.test(spanId)) return undefined;
  return { traceId, spanId };
}
