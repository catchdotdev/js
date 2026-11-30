// Default ingest endpoint; override via `start(apiKey, { endpoint })` for self-hosted
// or local backends (e.g. http://localhost:4000).
export const DEFAULT_ENDPOINT = 'https://api.catch.dev';

/**
 * The address reports go to for this endpoint, in full, or undefined when it
 * is not one they may go to.
 *
 * A report carries the access key and a picture of the user's screen, so it
 * goes over https. Plain http is accepted for this machine only (a backend
 * under development on localhost).
 *
 * The address that is judged here is the address that is fetched: the caller
 * sends to what this returns, never to the endpoint as it was given. A path
 * handed to `fetch` as it is resolves against the document's base address,
 * which a `<base>` element moves (the app's own, or markup somebody managed
 * to inject), to a site this rule never looked at.
 */
export function resolveEndpoint(endpoint: string): string | undefined {
  let url: URL;
  try {
    if (/^\/(?!\/)/.test(endpoint)) {
      // A path on the page's own site ("/feedback-proxy"). Only what starts
      // with one slash counts as a path: "api.example.com" is a host someone
      // left the scheme off, and taken as a path it would send reports to a
      // folder beside the page.
      if (typeof window === 'undefined' || !window.location) return undefined;
      url = new URL(endpoint, window.location.origin);
    } else {
      url = new URL(endpoint);
    }
  } catch {
    return undefined;
  }
  const host = url.hostname;
  const allowed =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' &&
      (host === 'localhost' ||
        host.endsWith('.localhost') ||
        host === '[::1]' ||
        /^127(\.\d{1,3}){3}$/.test(host)));
  if (!allowed) return undefined;
  return url.origin + url.pathname.replace(/\/+$/, '');
}

/** Whether reports may be sent to this endpoint. See {@link resolveEndpoint}. */
export function isAllowedEndpoint(endpoint: string): boolean {
  return resolveEndpoint(endpoint) !== undefined;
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

/**
 * Why a report was not sent.
 *
 * - `Server`: the server answered with this status. 429 when it asked for a pause, and
 *   a 2xx when the answer was not the API's (a proxy's page, an empty answer), so
 *   nothing says the report was stored.
 * - `RateLimited`: nothing was sent. The server asked for a pause (an earlier 429) and
 *   it is not over; `retryAfterMs` is what is left of it.
 * - `Transport`: no answer at all.
 * - `NotStarted`: `start()` was not called.
 */
export type CatchDevError =
  | { kind: 'NotStarted' }
  | { kind: 'Server'; status: number }
  | { kind: 'RateLimited'; retryAfterMs: number }
  | { kind: 'Transport'; cause: unknown };

export const Err = {
  notStarted: (): CatchDevError => ({ kind: 'NotStarted' }),
  server: (status: number): CatchDevError => ({ kind: 'Server', status }),
  rateLimited: (retryAfterMs: number): CatchDevError => ({ kind: 'RateLimited', retryAfterMs }),
  transport: (cause: unknown): CatchDevError => ({ kind: 'Transport', cause }),
};

export type FeedbackResult =
  | { ok: true; id: string }
  | { ok: false; error: CatchDevError };
