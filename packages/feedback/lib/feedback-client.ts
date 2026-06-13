import { Err, type CatchDevError, type Configuration } from './config';
import { toFormData, type FeedbackReport } from './feedback-report';

const REPORT_PATH = '/api/v1/feedback/report';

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
 * transport (network) error; no retry on a non-2xx response (401 etc. surface as
 * `Server(status)`). The report's `reportId` makes the retry idempotent server-side.
 */
export async function sendReport(
  report: FeedbackReport,
  config: Configuration,
): Promise<SendOutcome> {
  const url = config.endpoint.replace(/\/+$/, '') + REPORT_PATH;
  const headers = { 'x-access-token': config.apiKey };
  // Rebuild the body per attempt — a consumed FormData stream can't be replayed.
  return perform(url, headers, () => toFormData(report), 1);
}

async function perform(
  url: string,
  headers: Record<string, string>,
  body: () => FormData,
  retriesRemaining: number,
): Promise<SendOutcome> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers, body: body() });
  } catch (cause) {
    if (retriesRemaining > 0) {
      return perform(url, headers, body, retriesRemaining - 1);
    }
    throw new FeedbackError(Err.transport(cause));
  }

  if (!response.ok) {
    throw new FeedbackError(Err.server(response.status));
  }

  return parseOutcome(await safeJson(response));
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
