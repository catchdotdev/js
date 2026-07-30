const mainUrl = "https://api.catch.dev";
let baseUrl = process.env.CATCH_BASE_URL || mainUrl;
let url = `${baseUrl}/api/v1/event`;
let key = process.env.CATCH_API_KEY || "";
let version = process.env.CATCH_VERSION || "";
let environment = process.env.CATCH_ENVIRONMENT || "unset";

export const setBaseUrl = (newUrl: string) => {
  baseUrl = newUrl;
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

export const getMeta = () => ({
  runtime: "node",
});
