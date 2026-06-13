// Default ingest endpoint; override via `start(apiKey, { endpoint })` for self-hosted
// or local backends (e.g. http://localhost:4000).
export const DEFAULT_ENDPOINT = 'https://api.catch.dev';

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
