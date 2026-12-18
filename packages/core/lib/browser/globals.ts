// Settings for the script-tag build come from the tag itself:
//   <script src="…" data-key="…" data-url="…" data-activity="off">
//
// `document.currentScript` can be taken over by any element named
// "currentScript" (an <img name="currentScript"> injected into the page is
// enough), and its data-url would then send every event to someone else's
// server. So the property is read with the browser's own getter, which no
// element can stand in for, and only a real <script> element is accepted.
function currentScript(): HTMLScriptElement | null {
  if (typeof document === "undefined" || typeof Document === "undefined") {
    return null;
  }
  try {
    const getter = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "currentScript",
    )?.get;
    const current: unknown = getter ? getter.call(document) : null;
    return current instanceof HTMLScriptElement ? current : null;
  } catch {
    return null;
  }
}
const s = currentScript();
const attribute = (name: string) => (s && s.getAttribute(name)) || "";

const mainUrl = "https://api.catch.dev";
let baseUrl = attribute("data-url").replace(/\/+$/, "") || mainUrl;
let url = `${baseUrl}/api/v1/event`;
let key = attribute("data-key");
let version = attribute("data-version");
let environment = attribute("data-environment") || "unset";
let trackActivity = attribute("data-activity") !== "off";
let rememberVisitor = attribute("data-remember-visitor") !== "off";

export const setBaseUrl = (newUrl: string) => {
  baseUrl = newUrl.replace(/\/+$/, "");
  url = `${baseUrl}/api/v1/event`;
};
export const getBaseUrl = () => url;

export const setKey = (newKey: string) => {
  key = newKey;
};
export const getKey = () => key;

export const setVersion = (newVersion: string) => {
  version = newVersion;
};
export const getVersion = () => version;

export const setEnvironment = (newEnvironment: string) => {
  environment = newEnvironment;
};
export const getEnvironment = () => environment;

export const setTrackActivity = (on: boolean) => {
  trackActivity = on;
};
export const getTrackActivity = () => trackActivity;

export const setRememberVisitor = (on: boolean) => {
  rememberVisitor = on;
};
export const getRememberVisitor = () => rememberVisitor;

// Set by init(). Until then nothing is written to the browser's storage: the
// app has not yet said whether it wants anything remembered.
let started = false;
export const markStarted = () => {
  started = true;
};
export const hasStarted = () => started;

/**
 * The path of the page this runs in ("/orders/42"), or undefined where there is
 * no page: on a server, rendering the app's first HTML, and in a worker. A
 * worker has a `location` too, its own script's, and a service worker or a
 * shared one serves every page of the site at once, as a server serves many
 * people. So a page is judged as `init()` judges it: by its window and its
 * document. (`getMeta()` asks for a window and a navigator, so it finds no page
 * in a worker either.)
 */
export const pagePath = (): string | undefined => {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return undefined;
  }
  try {
    return typeof location === "undefined" ? undefined : String(location.pathname);
  } catch {
    return undefined;
  }
};

export const getMeta = () => {
  // No page: this build is running on a server, rendering the app's first HTML.
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { runtime: "server-render" };
  }
  return {
    userAgent: navigator.userAgent,
    language: navigator.language,
    runtime: "browser",
  };
};
