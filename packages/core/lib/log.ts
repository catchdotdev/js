import { post } from "@catch.dev/fetch";
import {
  getEnvironment,
  getKey,
  getVersion,
  getBaseUrl,
  getMeta,
  getTrackActivity,
} from "@catch.dev/globals";
import { getVisitorId, getUserId } from "@catch.dev/user";
import { pageTraceId, readTraceparent, type Trace } from "./trace.js";

// Sending events to the server.
//
// An event is sent once, right away. If that fails it waits in a small queue
// and is tried again later, on a timer: five tries in all. Nothing here waits
// by looping: an earlier version took a failed event back off the queue over
// and over until a minute had passed, which froze the page (or a Node server's
// event loop) for that minute, time after time.

type Pending = {
  url: string;
  body: unknown;
  attempts: number;
  notBefore: number;
};

/** How often one event is tried before it is given up on. */
export const MAX_ATTEMPTS = 5;
/** How many failed events wait at once. Beyond this the oldest is dropped. */
export const MAX_QUEUED = 30;
const FIRST_RETRY_MS = 60 * 1000;
const LONGEST_RETRY_MS = 30 * 60 * 1000;

const queue: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let timerDue = 0;

// `notBefore` is never more than the longest gap ahead of the clock it was set
// from. When it is, the clock has been set back since (by a day, by a month):
// the event counts as due, instead of waiting for the clock to catch up.
const isDue = (item: Pending, now: number): boolean =>
  item.notBefore <= now || item.notBefore - now > LONGEST_RETRY_MS;

/** One attempt at one event. Resolves when the attempt is over, however it went. */
async function deliver(item: Pending): Promise<void> {
  let serverAskedMs = 0;
  try {
    const answer = await post(item.url, item.body);
    if (answer.status >= 200 && answer.status < 300) return;
    // Refused for what it is (unknown key, malformed, too large): it would be
    // refused again, so it is dropped. A timeout, "too many requests" or a
    // server error is worth another try.
    const refused =
      answer.status >= 400 &&
      answer.status < 500 &&
      answer.status !== 408 &&
      answer.status !== 429;
    if (refused) return;
    serverAskedMs = (answer.retryAfterSeconds ?? 0) * 1000;
  } catch {
    // The request never got an answer. Try again later.
  }

  item.attempts += 1;
  if (item.attempts >= MAX_ATTEMPTS) return;
  const backoff = FIRST_RETRY_MS * 2 ** (item.attempts - 1);
  const wait = Math.min(Math.max(backoff, serverAskedMs), LONGEST_RETRY_MS);
  item.notBefore = Date.now() + wait;
  queue.push(item);
  if (queue.length > MAX_QUEUED) queue.shift();
  schedule();
}

function schedule(): void {
  if (queue.length === 0) return;
  const now = Date.now();
  const soonest = Math.min(
    ...queue.map((item) => (isDue(item, now) ? now : item.notBefore)),
  );
  if (timer !== undefined) {
    // Already waking early enough. Otherwise a new failure, due in a minute,
    // would wait behind a timer set for one due in eight.
    if (timerDue <= soonest) return;
    clearTimeout(timer);
  }
  timerDue = soonest;
  timer = setTimeout(retryDue, soonest - now);
  // In Node a pending timer keeps the process alive. A retry is not worth
  // holding a finished program open for.
  (timer as { unref?: () => void }).unref?.();
}

async function retryDue(): Promise<void> {
  timer = undefined;
  const now = Date.now();
  const due = queue.filter((item) => isDue(item, now));
  for (const item of due) queue.splice(queue.indexOf(item), 1);
  for (const item of due) await deliver(item);
  schedule();
}

// At most this many events a minute leave one page or process. An error
// thrown in a loop (an animation frame, a request retried without pause) would
// otherwise send one event per turn of the loop.
export const MAX_PER_MINUTE = 120;
let minuteStart = 0;
let sentThisMinute = 0;
function underLimit(): boolean {
  const now = Date.now();
  // A new minute, or a clock that was set back past the start of this one.
  if (now - minuteStart >= 60 * 1000 || now < minuteStart) {
    minuteStart = now;
    sentThisMinute = 0;
  }
  sentThisMinute += 1;
  return sentThisMinute <= MAX_PER_MINUTE;
}

/** Events waiting for another try. For tests. */
export function queuedCount(): number {
  return queue.length;
}

// The body the server expects: every field a string, `meta` a flat map of
// strings. Anything else is refused whole, so values are made to fit here.
function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  } catch {
    return "";
  }
}

function describe(message: unknown): string {
  if (typeof message === "string") return message;
  if (message === undefined || message === null) return "Error";
  if (typeof message !== "object") return String(message);
  const eventLike = message as { message?: unknown; type?: unknown };
  return asText(eventLike.message ?? eventLike.type ?? "Error");
}

/** An Error of this realm, or what has the two parts of one that are reported. */
function isError(value: unknown): value is Error {
  if (value instanceof Error) return true;
  if (typeof value !== "object" || value === null) return false;
  const like = value as { message?: unknown; stack?: unknown };
  return typeof like.message === "string" && typeof like.stack === "string";
}

function flatMeta(meta: Record<string, unknown>): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [name, value] of Object.entries(meta)) {
    if (value === undefined || value === null || value === "") continue;
    flat[name] = asText(value);
  }
  return flat;
}

export type LogFunction = (
  message: string | Event,
  source?: string,
  line?: number,
  column?: number,
  err?: Error,
  moreMeta?: Record<string, any>,
) => Promise<boolean>;

/**
 * Report one event. Resolves true once it has been handed to the network (not
 * once it has arrived), and never throws: reporting an error must not become
 * one.
 *
 * `moreMeta.traceparent` names the trace the event belongs to: pass the
 * `traceparent` header of the request being handled. It is sent as the
 * event's trace id and span id, and never as meta, valid or not. A value that
 * is not one valid header is left out. Without one, an event in a browser
 * carries the page's trace id (see `traceparent()`).
 */
export const log: LogFunction = async (
  message,
  source,
  line,
  column,
  err,
  moreMeta = {},
): Promise<boolean> => {
  try {
    // Without a key the server has no app to file the event under.
    if (!getKey()) return false;
    if (!underLimit()) return false;
    const { traceparent, ...meta } = moreMeta ?? {};
    const body = {
      ...buildBody(message, source, line, column, err, meta),
      ...traceOf(traceparent),
    };
    void deliver({ url: getBaseUrl(), body, attempts: 0, notBefore: 0 });
    return true;
  } catch {
    return false;
  }
};

/** The trace an event belongs to: the one its caller named, or else the page's. */
function traceOf(header: unknown): Partial<Trace> {
  const named = readTraceparent(header);
  if (named) return named;
  const traceId = pageTraceId();
  return traceId ? { traceId } : {};
}

/**
 * Report one thrown value and wait for the attempt to finish. Used by the
 * process hooks, where a fire-and-forget send could be cut off.
 *
 * `last` says the process is ending because of this one: it is sent even when
 * the minute's allowance is spent. Otherwise the allowance applies, as it does
 * to every other event: a timer that throws on each tick, in a process that
 * something else keeps alive, sent one event per tick.
 *
 * `seen` is shared by every copy of this package in the process, for one
 * error: a copy set up with a key and an address that another copy has already
 * reported to does not send it again.
 */
export async function logAndWait(
  thrown: unknown,
  last = false,
  seen?: Set<string>,
): Promise<void> {
  try {
    if (!getKey()) return;
    const destination = `${getKey()}\n${getBaseUrl()}`;
    if (seen?.has(destination)) return;
    seen?.add(destination);
    if (!last && !underLimit()) return;
    // Anything can be thrown, not only an Error. And an Error can come from
    // another realm (a `vm` context), where `instanceof` does not know it.
    const err = isError(thrown) ? thrown : undefined;
    const message = err ? asText(err.message) : describe(thrown);
    const body = buildBody(message, "", undefined, undefined, err, {});
    await deliver({ url: getBaseUrl(), body, attempts: 0, notBefore: 0 });
  } catch {
    // Nothing more can be done from here.
  }
}

function buildBody(
  message: string | Event | undefined,
  source: string | undefined,
  line: number | undefined,
  column: number | undefined,
  err: Error | undefined,
  moreMeta: Record<string, unknown>,
) {
  return {
    message: describe(message),
    source: asText(source),
    line: asText(line),
    column: asText(column),
    stack: asText(err?.stack),
    time: new Date().toISOString(),
    key: getKey(),
    version: getVersion(),
    environment: getEnvironment(),
    meta: flatMeta({
      visitorId: getVisitorId(),
      userId: getUserId(),
      ...getMeta(),
      ...moreMeta,
    }),
  };
}

// Activity: at most one signal per five minutes says that the app is in use. It
// goes where errors go, and its `type` tells the server that it is not one: an
// app's own log("ping") has none, and is filed like any other event. The server
// stores only when the key last sent one, so nothing about the visitor goes with
// it, and no id is made for a visitor who has met no error.

export type LogActivityFunction = () => void;

let lastPing = 0;
const PING_EVERY_MS = 5 * 60 * 1000;
export const logActivity: LogActivityFunction = () => {
  if (!getTrackActivity()) return;
  // This runs on every click and key press: the cheap check comes first.
  const now = Date.now();
  if (now - lastPing < PING_EVERY_MS && now >= lastPing) return;
  // It says that a visitor is there. A server has none.
  if (getMeta().runtime !== "browser") return;
  // Before init() there is no key to send it with. Counting it as sent would
  // hold back the first real one for five minutes.
  if (!getKey()) return;
  lastPing = now;
  const body = {
    type: "activity",
    message: "ping",
    source: "",
    line: "",
    column: "",
    stack: "",
    time: new Date().toISOString(),
    key: getKey(),
    version: getVersion(),
    environment: getEnvironment(),
    meta: {},
  };
  void deliver({ url: getBaseUrl(), body, attempts: 0, notBefore: 0 });
};
