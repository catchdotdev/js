const mainUrl = "https://api.catch.dev";

// Each setting is what init() was given or, failing that, the environment as it
// is when the value is needed. Not as it was when this file was first loaded:
// an app that reads its .env file after its imports had its key ignored.
let baseUrl = "";
let key = "";
let version = "";
let environment = "";

const fromEnvironment = (name: string): string =>
  (typeof process !== "undefined" && process.env && process.env[name]) || "";

export const setBaseUrl = (newUrl: string) => {
  baseUrl = newUrl.replace(/\/+$/, "");
};
export const getBaseUrl = () =>
  `${baseUrl || fromEnvironment("CATCH_BASE_URL").replace(/\/+$/, "") || mainUrl}/api/v1/event`;

export const setKey = (newKey: string) => {
  key = newKey;
};
export const getKey = () => key || fromEnvironment("CATCH_API_KEY");

export const setVersion = (newVersion: string) => {
  version = newVersion;
};
export const getVersion = () => version || fromEnvironment("CATCH_VERSION");

export const setEnvironment = (newEnvironment: string) => {
  environment = newEnvironment;
};
export const getEnvironment = () =>
  environment || fromEnvironment("CATCH_ENVIRONMENT") || "unset";

// Activity pings and a remembered visitor are browser things. The switches
// exist here so both builds take the same options.
let trackActivity = true;
export const setTrackActivity = (on: boolean) => {
  trackActivity = on;
};
export const getTrackActivity = () => trackActivity;

let rememberVisitor = true;
export const setRememberVisitor = (on: boolean) => {
  rememberVisitor = on;
};
export const getRememberVisitor = () => rememberVisitor;

let started = false;
export const markStarted = () => {
  started = true;
};
export const hasStarted = () => started;

// Which runtime this build is running on. Bun runs it as Node does, and says it
// is Bun in `process.versions.bun`: an issue's page, and an agent reading it,
// then know what the program ran on.
const runtime =
  typeof process !== "undefined" && typeof process.versions?.bun === "string" ? "bun" : "node";

export const getMeta = () => ({
  runtime,
});
