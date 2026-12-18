import { builtin } from "./builtin.js";
import { rejectionMode } from "./rejections.js";

/** What the server said: its status, and how long it asked us to wait, if it did. */
export type Answer = { status: number; retryAfterSeconds?: number };

const TIMEOUT_MS = 10 * 1000;

const bun = typeof process !== "undefined" && typeof process.versions?.bun === "string";

// What gives up each request that is on its way (see stopWaiting).
const onTheirWay = new Set<AbortController>();

/**
 * Gives up on every request of this package's that is still on its way. Each
 * fails as one that got no answer, and the event waits to be tried again (see
 * log.ts), on a timer that does not keep a program going. For when this
 * package has stopped waiting for the report of a crash and the program goes
 * on (see init.ts): on Bun, an open request keeps going a program that would
 * otherwise end, for up to ten seconds, and a worker thread that ends itself
 * then does not end until it is answered.
 */
export function stopWaiting(): void {
  for (const controller of onTheirWay) {
    try {
      controller.abort();
    } catch {
      // Then it ends as it would have.
    }
  }
  onTheirWay.clear();
}

const waitAsked = (header: unknown): number | undefined => {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
};

/**
 * POST one event. Resolves with the status for any answer at all and rejects
 * only when there was none (unreachable, or no answer within ten seconds). The
 * body of the answer is not read.
 */
export async function post(url: string, body: unknown): Promise<Answer> {
  // One case where fetch cannot be used. Started with
  // `--unhandled-rejections=strict`, Node raises an unhandled rejection as an
  // uncaught exception straight away, and from then on no fetch in that process
  // ever gets an answer (Node 22.13 and 22.19: tried at once, seconds later,
  // and with fetch already used before). Node's own http client keeps working,
  // so in that mode it is what sends, from the start. Not on Bun, where fetch
  // keeps working (Bun 1.3), and where a program that has used the http client
  // runs what its listeners for 'beforeExit' queue, which it never runs
  // otherwise.
  if (rejectionMode() === "strict" && !bun) {
    const client = httpClient(url);
    if (client) return postWith(client, url, body);
  }

  const controller = new AbortController();
  onTheirWay.add(controller);
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  // The timer itself does not keep a finished program open. The request does,
  // until it is answered or given up on here: ten seconds at most.
  (timer as { unref?: () => void }).unref?.();
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return {
      status: response.status,
      retryAfterSeconds: waitAsked(response.headers?.get?.("retry-after")),
    };
  } finally {
    clearTimeout(timer);
    onTheirWay.delete(controller);
  }
}

type HttpClient = typeof import("node:http");

/**
 * Node's http or https module, when it can be had without importing it (see
 * builtin.ts). Where it cannot, fetch is used and the case above stays
 * unsolved.
 */
function httpClient(url: string): HttpClient | undefined {
  return builtin<HttpClient>(url.startsWith("http:") ? "node:http" : "node:https");
}

function postWith(client: HttpClient, url: string, body: unknown): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const request = client.request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
        // A connection of its own, closed after the answer: an idle one kept
        // for reuse would hold a finished program open.
        agent: false,
        timeout: TIMEOUT_MS,
      },
      (response) => {
        response.resume(); // the body is not read
        resolve({
          status: response.statusCode ?? 0,
          retryAfterSeconds: waitAsked(response.headers["retry-after"]),
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("no answer in time")));
    request.on("error", reject);
    request.end(payload);
  });
}
