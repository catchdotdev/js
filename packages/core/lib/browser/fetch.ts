/** What the server said: its status, and how long it asked us to wait, if it did. */
export type Answer = { status: number; retryAfterSeconds?: number };

const TIMEOUT_MS = 10 * 1000;

// `keepalive` lets a request outlive the page, which matters here: an error is
// often the last thing that happens before a navigation. But a page may have
// only 64 KiB of keepalive requests in flight at once, all told, its own
// `navigator.sendBeacon` calls included, and the browser refuses whatever goes
// over. So this SDK keeps to a quarter of that. Events beyond it are sent the
// ordinary way: they arrive unless the page goes away first. (Using the
// allowance for every event, as an earlier version did, had a burst of errors
// refused by the browser and made the page's own beacons fail.)
const KEEPALIVE_SHARE_BYTES = 16 * 1024;
let keepaliveBytesInFlight = 0;

function byteLength(text: string): number {
  return typeof TextEncoder !== "undefined"
    ? new TextEncoder().encode(text).length
    : text.length * 3;
}

async function send(url: string, payload: string, keepalive: boolean): Promise<Response> {
  // A request that gets no answer is given up on, so that it can be tried
  // again later instead of hanging for as long as the browser lets it.
  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const timer = controller && setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    // The global fetch, not window.fetch: this build also runs where there is
    // no window (a React app rendered on a server).
    return await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: payload,
      // Never the page's cookies: the access key in the body is the only identity.
      credentials: "omit",
      keepalive,
      signal: controller?.signal,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * POST one event. Resolves with the status for any answer at all and rejects
 * only when there was none (offline, blocked, timed out).
 *
 * The body of the answer is not read. An earlier version parsed it as JSON and
 * treated a body it couldn't parse as a failed send, so an event the server
 * had accepted with an empty answer was sent again and again.
 */
export async function post(url: string, body: unknown): Promise<Answer> {
  const payload = JSON.stringify(body);
  const size = byteLength(payload);
  const keepalive = keepaliveBytesInFlight + size <= KEEPALIVE_SHARE_BYTES;

  let response: Response;
  if (keepalive) keepaliveBytesInFlight += size;
  try {
    response = await send(url, payload, keepalive);
  } finally {
    if (keepalive) keepaliveBytesInFlight -= size;
  }

  const retryAfter = Number(response.headers?.get?.("retry-after"));
  return {
    status: response.status,
    retryAfterSeconds:
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
  };
}
