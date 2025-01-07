// This is the sdk. It's written in a unit testable way. It's mandatory to be 100% covered by tests.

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
  return makeXHRRequest(url, method, body).catch(() => {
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

function makeXHRRequest(url: string, method: string, body: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr: XMLHttpRequest = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response);
      } else {
        reject(new Error("Request failed with status " + xhr.status));
      }
    };
    xhr.onerror = () => {
      reject(new Error("Network error occurred"));
    };
    xhr.send(JSON.stringify(body));
  });
}

export async function manualSync() {
  await triggerSync();
}

// For generating and storing visitor ID. This is needed to track unique visitors.

export const generateUUID = () => {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0,
      v = c == "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export const getVID = () => {
  const key = "vid";
  let vid = localStorage.getItem(key);
  if (!vid) {
    vid = generateUUID();
    localStorage.setItem(key, vid);
  }
  return vid;
};

export const visitorId = getVID();

export let userId = localStorage.getItem("userId");
export const identify = (u: string) => {
  userId = u;
  localStorage.setItem("userId", u);
};
(window as any).identify = identify;

export let deploy = localStorage.getItem("userId");
export const identifyDeploy = (d: string) => {
  deploy = d;
  localStorage.setItem("deployId", d);
};
(window as any).identifyDeploy = deploy;

// Request logic for sending events to the server.

const s = document.currentScript;
const baseUrl =
  (s && s.getAttribute("data-url")) || "https://api.tinycatch.com";
const url = `${baseUrl}/api/v1/event`;
const key = (s && s.getAttribute("data-key")) || "";
const version = (s && s.getAttribute("data-version")) || "";
const environment = (s && s.getAttribute("data-environment")) || "unset";

export const inputs = { baseUrl, url, key, version };

export const processOnError = (
  message: string | Event,
  source: string | undefined,
  line: number | undefined,
  column: number | undefined,
  err: Error | undefined
): boolean => {
  console.log("processing: ", key, message, source, line, column);
  makeRequest(url, "POST", {
    vid: visitorId,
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
      visitorId,
      userId,
      userAgent: navigator.userAgent,
      language: navigator.language,
      metric1: 1,
      metric2: 2,
      metric3: 3,
    },
  });
  return true;
};

export const log = processOnError;

// Activity Tracking for HAU, DAU, WAU, MAU, etc. Send a ping every 5 minutes.

let lastTime = 0;
const THRESHOLD = 5 * 60 * 1000; // 5mins in ms;
export const logActivity = () => {
  const now = Date.now();
  if (now - lastTime >= THRESHOLD) {
    lastTime = now;
    processOnError("ping", "", undefined, undefined, {
      name: "",
      stack: "",
      message: "",
    });
  }
};

export const install = () => {
  // Register error handlers to send events to the server.
  window.onerror = processOnError;
  window.addEventListener("unhandledrejection", (event) => {
    const { message, stack } = event.reason;
    processOnError(message, "", undefined, undefined, {
      name: "",
      stack,
      message: "",
    });
  });

  // For DAU, HAU, WAU, MAU, etc. Send a ping every 5 minutes.
  document.addEventListener("click", logActivity);
  document.addEventListener("keydown", logActivity);
  document.addEventListener("touchstart", logActivity);

  // Periodically trigger sync (e.g., every 5 minutes), this'll be no-op if there are no requests to sync.
  setInterval(
    () => {
      manualSync()
        .then(() => console.log("Manual sync completed ✅"))
        .catch((error) => console.error("Manual sync error:", error));
    },
    5 * 60 * 1000
  );

  // Initialize TinyCatch and send djata to the server.
  console.log("TinyCatch initialized! ✅");
};
