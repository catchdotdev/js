import type { Configuration } from './config';
import { gatherDeviceContext } from './device-context';
import { SDK_NAME, SDK_VERSION } from './sdk-info';

// Backend cap on the serialized `meta` field.
const MAX_META_BYTES = 16 * 1024;

/**
 * The payload for one feedback submission. Mirrors the multipart fields of
 * `POST /api/v1/feedback/report` (see backend/src/modules/feedback/index.ts).
 */
export interface FeedbackReport {
  message: string;
  /**
   * Client-generated idempotency key, stable across retries of the same report —
   * the server dedupes on it, so a retry after the body was already delivered
   * can't create a duplicate.
   */
  reportId: string;
  email?: string;
  userId?: string;
  appVersion?: string;
  appBuild?: string;
  osVersion?: string;
  device?: string;
  platform: string;
  environment?: string;
  screenName?: string;
  locale?: string;
  sdk: string;
  sdkVersion: string;
  time: string;
  metadata: Record<string, string>;
  /** The page's trace when the reporter opened (W3C Trace Context): 32 hex characters. */
  traceId?: string;
  image?: Blob;
  imageFilename?: string;
}

/** JSON string for the `meta` field (sorted keys), or undefined when empty / too large. */
export function metadataJsonString(
  metadata: Record<string, string>,
): string | undefined {
  const keys = Object.keys(metadata);
  if (keys.length === 0) return undefined;
  const sorted: Record<string, string> = {};
  for (const key of keys.sort()) sorted[key] = metadata[key];
  const json = JSON.stringify(sorted);
  if (json.length > MAX_META_BYTES) return undefined;
  return json;
}

/** RFC 4122 v4 id; prefers crypto.randomUUID, falls back to Math.random. */
export function generateReportId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to the non-crypto fallback.
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Assemble a report from a config snapshot, the message, and an optional screenshot.
 *
 * `reportId` is the reporter's id for this report, the same for every Send click in one
 * reporter session. A send that timed out here may have arrived all the same; sent again
 * under a new id it became a second report.
 *
 * `contactEmail` is what the user typed into the reporter's Contact email field. When
 * there is anything in it, it is the report's email in place of the user's; empty, or
 * with the field not shown, the user's email is sent (as on iOS and Android).
 *
 * `traceId` is the page's trace when the reporter opened, which links the report to
 * the page's requests and errors.
 */
export function buildReport(
  config: Configuration,
  message: string,
  image?: Blob,
  imageFilename?: string,
  reportId: string = generateReportId(),
  contactEmail?: string,
  traceId?: string,
): FeedbackReport {
  const ctx = gatherDeviceContext();
  return {
    message,
    reportId,
    email: contactEmail?.trim() || config.user?.email,
    userId: config.user?.id,
    appVersion: config.appVersion,
    appBuild: config.appBuild,
    osVersion: ctx.osVersion,
    device: ctx.device,
    platform: ctx.platform,
    environment: config.environment,
    screenName: ctx.screenName,
    locale: ctx.locale,
    sdk: SDK_NAME,
    sdkVersion: SDK_VERSION,
    time: ctx.time,
    metadata: config.metadata,
    traceId,
    image,
    imageFilename,
  };
}

/**
 * Build the multipart body. In the browser, `FormData` + `fetch` set the multipart
 * boundary automatically — do NOT hand-roll multipart, and never set Content-Type.
 */
export function toFormData(report: FeedbackReport): FormData {
  const form = new FormData();
  form.append('message', report.message);
  appendIf(form, 'email', report.email);
  appendIf(form, 'userId', report.userId);
  appendIf(form, 'appVersion', report.appVersion);
  appendIf(form, 'appBuild', report.appBuild);
  appendIf(form, 'osVersion', report.osVersion);
  appendIf(form, 'device', report.device);
  form.append('platform', report.platform);
  appendIf(form, 'environment', report.environment);
  appendIf(form, 'screenName', report.screenName);
  appendIf(form, 'locale', report.locale);
  form.append('sdk', report.sdk);
  form.append('sdkVersion', report.sdkVersion);
  form.append('time', report.time);
  form.append('reportId', report.reportId);
  appendIf(form, 'traceId', report.traceId);

  const meta = metadataJsonString(report.metadata);
  if (meta) form.append('meta', meta);

  if (report.image) {
    form.append('screenshot', report.image, report.imageFilename || 'screenshot.png');
  }
  return form;
}

function appendIf(form: FormData, name: string, value: string | undefined): void {
  if (value != null && value !== '') form.append(name, value);
}
