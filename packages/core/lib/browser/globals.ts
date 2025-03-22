const s = typeof document !== 'undefined' ? document.currentScript : null;
const mainUrl = 'https://api.tinycatch.com';
let baseUrl = (s && s.getAttribute('data-url')) || mainUrl;
let url = `${baseUrl}/api/v1/event`;
let key = (s && s.getAttribute('data-key')) || '';
let version = (s && s.getAttribute('data-version')) || '';
let environment = (s && s.getAttribute('data-environment')) || 'unset';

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
  userAgent: navigator.userAgent,
  language: navigator.language,
  runtime: 'browser',
});
