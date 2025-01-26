import { fetch } from "@tinycatch/fetch";
import {
  getEnvironment,
  getKey,
  getVersion,
  getBaseUrl,
  getMeta,
} from "@tinycatch/globals";
import { getVisitorId, getUserId } from "@tinycatch/user";

type Request = {
  url: string;
  method: string;
  body: any;
  requestAttemptTime: number;
  requestAttemptCount: number;
};

const outgoingRequestQueue: Request[] = [];

function makeRequest(
  url: string,
  method: string,
  body: any,
  requestAttemptCount: number = 1
): Promise<void> {
  return fetch(url, method, body).catch(() => {
    // There was an error, so we'll try again later.
    const request = {
      url,
      method,
      body,
      requestAttemptTime: Date.now(),
      requestAttemptCount: requestAttemptCount + 1,
    };
    outgoingRequestQueue.push(request);
  });
}

async function triggerSync() {
  while (outgoingRequestQueue.length > 0) {
    const r = outgoingRequestQueue.shift();
    if (!r) {
      continue;
    }

    // If the max attemps are reached, we drop the request.
    const maxAttempts = 5;
    const maxAttemptsReached = r.requestAttemptCount > maxAttempts;
    if (maxAttemptsReached) {
      continue;
    }

    const minute = 60 * 1000;
    const currentTime = Date.now();
    const attemptTime = r.requestAttemptTime;
    const attemptedLessThanOneMinuteAgo = currentTime - attemptTime < minute;
    // Wait at least one minute before trying again.
    if (attemptedLessThanOneMinuteAgo) {
      outgoingRequestQueue.push(r);
      continue;
    }

    await makeRequest(r.url, r.method, r.body, r.requestAttemptCount);
  }
}

export async function manualSync() {
  await triggerSync();
}

// Request logic for sending events to the server.

export type LogFunction = (
  message: string | Event,
  source?: string,
  line?: number,
  column?: number,
  err?: Error,
  moreMeta?: Record<string, any>,
) => Promise<boolean>;

export const log: LogFunction = async (
  message: string | Event,
  source: string | undefined,
  line: number | undefined,
  column: number | undefined,
  err: Error | undefined,
  moreMeta: Record<string, any> = {}
): Promise<boolean> => {
  const key = getKey();
  const version = getVersion();
  const environment = getEnvironment();
  const url = getBaseUrl();
  console.log("processing: ", key, message, source, line, column);
  makeRequest(url, "POST", {
    message,
    source,
    line: `${line}`,
    column: `${line}`,
    stack: err?.stack,
    time: new Date().toISOString(),
    key,
    version,
    environment,
    meta: {
      visitorId: await getVisitorId(),
      userId: await getUserId(),
      ...getMeta(),
      ...moreMeta,
    },
  });
  return true;
};

// Activity Tracking for HAU, DAU, WAU, MAU, etc. Send a ping every 5 minutes.

export type LogActivityFunction = () => void;

let lastTime = 0;
const THRESHOLD = 5 * 60 * 1000; // 5mins in ms;
export const logActivity: LogActivityFunction = async () => {
  const now = Date.now();
  if (now - lastTime >= THRESHOLD) {
    lastTime = now;
    await log("ping", "", undefined, undefined, {
      name: "",
      stack: "",
      message: "",
    });
  }
};
