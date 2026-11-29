// Default ingest endpoint; override via `start(apiKey, { endpoint })` for self-hosted
// or local backends (e.g. http://localhost:4000).
export const DEFAULT_ENDPOINT = 'https://api.catch.dev';

/**
 * A report carries the access key and a picture of the user's screen, so it goes
 * over https. Plain http is accepted for this machine only (a backend under
 * development on localhost).
 */
export function isAllowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    if (/^\/(?!\/)/.test(endpoint)) {
      // A path on the page's own site ("/feedback-proxy"): judged as the address
      // it resolves to. Only what starts with one slash counts as a path:
      // "api.example.com" is a host someone left the scheme off, and taken as a
      // path it would send reports to a folder beside the page.
      if (typeof window === 'undefined' || !window.location) return false;
      url = new URL(endpoint, window.location.origin);
    } else {
      url = new URL(endpoint);
    }
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  const host = url.hostname;
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

export interface FeedbackUser {
  id?: string;
  email?: string;
}

/**
 * An immutable snapshot of SDK state taken at submit time, so a concurrent
 * `setMetadata`/`setUser` can't mutate an in-flight payload (the JS analog of the
 * native lock + snapshot pattern).
 */
export interface Configuration {
  apiKey: string;
  endpoint: string;
  user?: FeedbackUser;
  metadata: Record<string, string>;
  environment?: string;
  appVersion?: string;
  appBuild?: string;
}

export type CatchDevError =
  | { kind: 'NotStarted' }
  | { kind: 'Server'; status: number }
  | { kind: 'Transport'; cause: unknown };

export const Err = {
  notStarted: (): CatchDevError => ({ kind: 'NotStarted' }),
  server: (status: number): CatchDevError => ({ kind: 'Server', status }),
  transport: (cause: unknown): CatchDevError => ({ kind: 'Transport', cause }),
};

export type FeedbackResult =
  | { ok: true; id: string }
  | { ok: false; error: CatchDevError };
