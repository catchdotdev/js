import {
  Err,
  isAllowedEndpoint,
  type CatchDevError,
  type Configuration,
} from './config';
import { toFormData, type FeedbackReport } from './feedback-report';

const REPORT_PATH = '/api/v1/feedback/report';

/** How long one attempt may take before it is given up on, the upload aside. */
export const ATTEMPT_TIMEOUT_MS = 60 * 1000;

/**
 * The slowest upload that is still waited for: 16 kB a second. A screenshot can be
 * several megabytes, and on a phone's uplink that is minutes; a fixed limit would
 * make such a report impossible to send.
 */
const SLOWEST_UPLOAD_BYTES_PER_SECOND = 16 * 1024;

/** The limit for one attempt at this report: a minute, plus time to upload its picture. */
export function attemptTimeoutMs(report: FeedbackReport): number {
  const bytes = report.image?.size ?? 0;
  return ATTEMPT_TIMEOUT_MS + Math.ceil((bytes / SLOWEST_UPLOAD_BYTES_PER_SECOND) * 1000);
}

/** The user closed the reporter while the report was being sent. Not a failure. */
export class FeedbackCancelled extends Error {
  constructor() {
    super('Sending was cancelled');
    this.name = 'FeedbackCancelled';
  }
}

/** Carries a structured {@link CatchDevError} so the reporter can branch on the cause. */
export class FeedbackError extends Error {
  readonly detail: CatchDevError;

  constructor(detail: CatchDevError) {
    super(describe(detail));
    this.name = 'FeedbackError';
    this.detail = detail;
  }
}

function describe(error: CatchDevError): string {
  switch (error.kind) {
    case 'NotStarted':
      return 'CatchDev.start() was not called';
    case 'Server':
      return `Server returned ${error.status}`;
    case 'Transport': {
      const cause = error.cause as { message?: string } | undefined;
      return `Network error: ${cause?.message ?? String(error.cause)}`;
    }
  }
}

export interface SendOutcome {
  id: string;
  /**
   * Server-reported screenshot outcome ('stored', 'rejected_too_large',
   * 'rejected_type', 'upload_failed'); absent when no screenshot was sent or the
   * server predates the field.
   */
  screenshot?: string;
}

/**
 * POST the report to `<endpoint>/api/v1/feedback/report`. One automatic retry on a
 * transport error (unreachable, or no answer within {@link attemptTimeoutMs}); no
 * retry on a non-2xx response (401 etc. surface as `Server(status)`). The report's
 * `reportId` makes the retry idempotent server-side.
 *
 * `cancelled` is the reporter's "the user gave up" signal: aborting it stops the
 * request and rejects with {@link FeedbackCancelled}.
 */
export async function sendReport(
  report: FeedbackReport,
  config: Configuration,
  cancelled?: AbortSignal,
): Promise<SendOutcome> {
  if (!isAllowedEndpoint(config.endpoint)) {
    throw new FeedbackError(
      Err.transport(
        new Error('The endpoint must use https (http is accepted for localhost only)'),
      ),
    );
  }
  const url = config.endpoint.replace(/\/+$/, '') + REPORT_PATH;
  const headers = { 'x-access-token': config.apiKey };
  // Rebuild the body per attempt — a consumed FormData stream can't be replayed.
  return perform(url, headers, () => toFormData(report), 1, attemptTimeoutMs(report), cancelled);
}

async function perform(
  url: string,
  headers: Record<string, string>,
  body: () => FormData,
  retriesRemaining: number,
  timeoutMs: number,
  cancelled?: AbortSignal,
): Promise<SendOutcome> {
  if (cancelled?.aborted) throw new FeedbackCancelled();

  // One signal for this attempt, aborted when the user gives up or when it has
  // taken too long. fetch has no time limit of its own: without this a request
  // the network swallowed left the reporter on "Sending…" for good.
  const attempt = new AbortController();
  const giveUp = (): void => attempt.abort();
  cancelled?.addEventListener('abort', giveUp, { once: true });
  const timer = setTimeout(giveUp, timeoutMs);

  let response: Response;
  let json: unknown;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: body(),
      signal: attempt.signal,
      // The ingest API never redirects. Following one would hand the access key
      // and the screenshot to wherever it points.
      redirect: 'error',
      // The access key is the only identity; the page's cookies stay home.
      credentials: 'omit',
    });
    json = response.ok ? await safeJson(response) : undefined;
  } catch (cause) {
    if (cancelled?.aborted) throw new FeedbackCancelled();
    if (retriesRemaining > 0) {
      return perform(url, headers, body, retriesRemaining - 1, timeoutMs, cancelled);
    }
    throw new FeedbackError(Err.transport(cause));
  } finally {
    clearTimeout(timer);
    cancelled?.removeEventListener('abort', giveUp);
  }

  if (!response.ok) {
    throw new FeedbackError(Err.server(response.status));
  }

  return parseOutcome(json);
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function parseOutcome(json: unknown): SendOutcome {
  const outcome: SendOutcome = { id: '' };
  if (json && typeof json === 'object') {
    const { id, screenshot } = json as { id?: unknown; screenshot?: unknown };
    if (typeof id === 'string') outcome.id = id;
    if (typeof screenshot === 'string') outcome.screenshot = screenshot;
  }
  return outcome;
}
