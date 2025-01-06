import { readFileSync, writeFileSync, existsSync } from "fs";
import { resolve } from "path";
import fetch from "node-fetch";

// Define types for requests and errors.
type Request = {
  url: string;
  method: string;
  body: any;
  requestAttemptTime: number;
  requestAttemptCount: number;
};

type ErrorDetails = {
  message?: string;
  source?: string;
  line?: string;
  column?: string;
  stack?: string;
};

const outgoingRequestQueue: Request[] = [];

async function makeRequest(
  url: string,
  method: string,
  body: any,
  requestAttemptCount: number = 1
): Promise<void> {
  try {
    await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    console.log("Logging error: ", error);
    const request: Request = {
      url,
      method,
      body,
      requestAttemptTime: Date.now(),
      requestAttemptCount: requestAttemptCount + 1,
    };
    outgoingRequestQueue.push(request);
  }
}

async function triggerSync(): Promise<void> {
  while (outgoingRequestQueue.length > 0) {
    const r = outgoingRequestQueue.shift();
    if (!r) continue;

    const maxAttempts = 5;
    const maxAttemptsReached = r.requestAttemptCount > maxAttempts;
    if (maxAttemptsReached) continue;

    const minute = 60 * 1000;
    const currentTime = Date.now();
    const attemptTime = r.requestAttemptTime;
    const attemptedLessThanOneMinuteAgo = currentTime - attemptTime < minute;

    if (attemptedLessThanOneMinuteAgo) {
      outgoingRequestQueue.push(r);
      continue;
    }

    await makeRequest(r.url, r.method, r.body, r.requestAttemptCount);
  }
}

export async function manualSync(): Promise<void> {
  await triggerSync();
}

// UUID generation for tracking visitors.
export const generateUUID = (): string => {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

// Persistent storage for visitor and user IDs.
const storageFilePath = resolve(__dirname, "storage.json");

const getStorage = (): Record<string, any> => {
  if (!existsSync(storageFilePath)) return {};
  return JSON.parse(readFileSync(storageFilePath, "utf-8"));
};

const setStorage = (key: string, value: any): void => {
  const storage = getStorage();
  storage[key] = value;
  writeFileSync(storageFilePath, JSON.stringify(storage, null, 2));
};

const getVID = (): string => {
  const key = "vid";
  const storage = getStorage();
  if (!storage[key]) {
    storage[key] = generateUUID();
    setStorage(key, storage[key]);
  }
  return storage[key];
};

export const visitorId = getVID();
export let userId: string | null = getStorage().userId || null;
export const identify = (u: string): void => {
  userId = u;
  setStorage("userId", u);
};

export let deploy: string | null = getStorage().deployId || null;
export const identifyDeploy = (d: string): void => {
  deploy = d;
  setStorage("deployId", d);
};

// Request logic for sending events to the server.
let baseUrl = process.env.BASE_URL || "https://api.tinycatch.com";
let url = `${baseUrl}/api/v1/event`;
let key = process.env.API_KEY || "";
let version = process.env.VERSION || "";
let environment = process.env.ENVIRONMENT || "unset";

export const processOnError = (
  message: string,
  source: string,
  line: string,
  column: string,
  err: ErrorDetails
): boolean => {
  console.log("processing: ", key, message, source, line, column, baseUrl, url);
  makeRequest(url, "POST", {
    vid: visitorId,
    message,
    source,
    line: `${line}`,
    column: `${column}`,
    stack: err?.stack,
    time: new Date().toISOString(),
    key,
    version,
    environment,
    meta: {
      visitorId,
      userId,
      userAgent: "NodeJS", // User agent for Node.js environment
      language: process.env.LANG || "en",
      metric1: 1,
      metric2: 2,
      metric3: 3,
    },
  });
  return true;
};

export const log = processOnError;

// Activity Tracking for periodic pings.
let lastTime = 0;
const THRESHOLD = 5 * 60 * 1000; // 5 minutes in ms

export const logActivity = (): void => {
  const now = Date.now();
  if (now - lastTime >= THRESHOLD) {
    lastTime = now;
    processOnError("ping", "", "", "", { stack: "" });
  }
};

export const install = (
  givenKey?: string,
  givenVersion?: string,
  givenEnvironment?: string,
  givenBaseUrl?: string
): void => {
  if (givenKey) {
    key = givenKey;
  }
  if (givenVersion) {
    version = givenVersion;
  }
  if (givenEnvironment) {
    environment = givenEnvironment;
  }
  if (givenBaseUrl) {
    baseUrl = givenBaseUrl;
    url = `${baseUrl}/api/v1/event`;
  }
  process.on("uncaughtException", (err: Error) => {
    processOnError(err.message, "", "", "", { stack: err.stack });
  });
  process.on("unhandledRejection", (reason: any) => {
    const { message, stack } = reason || {};
    processOnError(message || "Unhandled rejection", "", "", "", { stack });
  });
  setInterval(
    () => {
      manualSync()
        .then(() => {
          console.log("Manual sync completed ✅");
        })
        .catch((error) => {
          console.error("Manual sync error:", error);
        });
    },
    5 * 60 * 1000
  );
  console.log("TinyCatch initialized! ✅");
};
