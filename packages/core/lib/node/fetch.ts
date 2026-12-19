import { builtin } from "./builtin.js";
import { rejectionMode } from "./rejections.js";

/** What the server said: its status, and how long it asked us to wait, if it did. */
export type Answer = { status: number; retryAfterSeconds?: number };

const TIMEOUT_MS = 10 * 1000;

const bun = typeof process !== "undefined" && typeof process.versions?.bun === "string";

// What gives up each request that is on its way (see stopWaiting), and which
// of them were given up that way.
const onTheirWay = new Set<AbortController>();
const givenUp = new WeakSet<AbortController>();
// Whether the program has been told to end (see programEnds).
let ended = false;
// On Bun, what is done as each request starts (see whenSending).
let asSending: (() => void) | undefined;

/**
 * What a request fails with that this package gave up on (see stopWaiting).
 * It is not tried again (see log.ts): the server may have it already, and
 * would then have it twice.
 */
class GivenUp extends Error {
  readonly givenUp = true;
}

/**
 * Gives up on every request of this package's that is still on its way. For
 * when this package has stopped waiting for the report of a crash and the
 * program goes on (see init.ts): on Bun, an open request keeps going a program
 * that would otherwise end, for up to ten seconds. Each fails as given up on,
 * and is not tried again: the program is ending, and the server may have taken
 * it in already (a slow answer is not a request that never arrived).
 */
export function stopWaiting(): void {
  for (const controller of onTheirWay) {
    givenUp.add(controller);
    try {
      controller.abort();
    } catch {
      // Then it ends as it would have.
    }
  }
  onTheirWay.clear();
}

/**
 * For a worker thread on Bun that has been told to end (process.exit(), see
 * init.ts): every request of this package's that is on its way is given up on
 * (see stopWaiting), and none is started from then on. Bun 1.3 does not end
 * such a worker while a request is open where it was told to end once it had
 * run out of work, and runs none of its timers then (see signalFor for what
 * still ends a request). Once the request is answered, it tells the listeners
 * for 'beforeExit' again, and again for as long as they start work: one that
 * logged and then ended the worker was told 121 times, and its line sent 120
 * times; one that awaited a flush and then ended it, after a crash whose
 * report was on its way, was told again and again. So the report of a crash is
 * given up too. A request that has left by then still arrives.
 */
export function programEnds(): void {
  ended = true;
  stopWaiting();
}

/**
 * For a thread on Bun that was told to end and did not (see watchExit in
 * init.ts): what process.exit() handed on to threw, such as a handler of a
 * library's that runs as the thread ends, and the error goes on from there as
 * a crash of the app's. Requests are started again, its report included. What
 * was given up by then stays given up.
 */
export function programGoesOn(): void {
  ended = false;
}

/**
 * On Bun: `job` is done as each request starts. It puts this package's
 * process.reallyExit back in front (see watchExit in init.ts), so that a
 * thread that ends itself while a request is open gives the request up, also
 * where a library put a process.reallyExit of its own in front since.
 */
export function whenSending(job: () => void): void {
  asSending = job;
}

/**
 * What a request is sent with: on Bun, a signal that also ends it after ten
 * seconds by itself, in place of a timer of this package's (see post). Where
 * a worker thread's parent ends it with terminate() once it has run out of
 * work, or where it ends itself then (see programEnds), Bun 1.3 runs none of
 * the worker's timers from then on, and does not end it while a request is
 * open: a report that never got an answer kept such a worker, and its parent
 * waiting for it, going for good. Bun's own AbortSignal.timeout still ends a
 * request there.
 */
function signalFor(controller: AbortController): AbortSignal {
  if (!bun) return controller.signal;
  try {
    return AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]);
  } catch {
    return controller.signal;
  }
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

  if (ended) throw new GivenUp("the program is ending");
  try {
    asSending?.();
  } catch {
    // Then it is sent all the same.
  }

  const controller = new AbortController();
  onTheirWay.add(controller);
  const signal = signalFor(controller);
  // Given up after ten seconds without an answer: by Bun's own timer where
  // there is one (see signalFor), and otherwise by one of this package's. Not
  // both: Bun numbers the timers that a program makes in one sequence, and the
  // Node build tells from that whether the app started any (see init.ts).
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (signal === controller.signal) {
    timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    // The timer itself does not keep a finished program open. The request
    // does, until it is answered or given up on here: ten seconds at most.
    (timer as { unref?: () => void }).unref?.();
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    return {
      status: response.status,
      retryAfterSeconds: waitAsked(response.headers?.get?.("retry-after")),
    };
  } catch (error) {
    if (givenUp.has(controller)) throw new GivenUp("given up on");
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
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
