import {
  DEFAULT_ENDPOINT,
  Err,
  isAllowedEndpoint,
  type Configuration,
  type FeedbackResult,
  type FeedbackUser,
} from './config';
import { loadUserAgentHints, userAgentHintsWithin } from './device-context';
import { buildReport, generateReportId } from './feedback-report';
import { sendReport, FeedbackCancelled, FeedbackError } from './feedback-client';
import { makeLogger, type LogFn } from './logger';
import * as trace from './trace';
import { Launcher } from './ui/launcher';
import { deepActiveElement } from './ui/dom';
import { Reporter, type SendResult } from './ui/reporter';
import { captureFrame, isCaptureSupported } from './ui/screenshot-capturer';

/** The longest a report waits for the browser to say which OS version it runs on. */
const HINTS_WAIT_MS = 500;

export interface StartOptions {
  /** Ingest endpoint. Defaults to https://api.catch.dev. */
  endpoint?: string;
  environment?: string;
  /** Your release version — there's no reliable web source, so supply it here. */
  appVersion?: string;
  appBuild?: string;
  user?: FeedbackUser;
  /** Show the floating launcher button. Default true. */
  launcher?: boolean;
  /**
   * Capture a picture of the page when the reporter opens. Default true. When false
   * the browser's screen-sharing prompt never appears and a report carries the note
   * only. Either way the user sees the picture before sending and can remove it.
   */
  screenshot?: boolean;
  /**
   * Show a Contact email field in the reporter. Default false: most apps name their user
   * with `user` / `setUser()` instead of asking again. An address typed there is sent in
   * place of the user's email; left empty, the user's email is sent.
   */
  contactField?: boolean;
  /** Open the reporter from a keyboard shortcut, e.g. 'ctrl+shift+f'. Default off. */
  shortcut?: string | false;
  debug?: boolean;
  onFeedbackSent?: (result: FeedbackResult) => void;
}

type StartOptionsWithKey = StartOptions & { apiKey: string };

/**
 * The catch.dev web feedback SDK. A singleton, mirroring the native Apple/Android
 * `CatchDev` facade. Import the shared instance:
 *
 * ```ts
 * import { CatchDev } from '@catch.dev/feedback';
 * CatchDev.start('ck_your_key');
 * ```
 */
class CatchDevFacade {
  private apiKey?: string;
  private endpoint = DEFAULT_ENDPOINT;
  private user?: FeedbackUser;
  private metadata: Record<string, string> = {};
  private environment?: string;
  private appVersion?: string;
  private appBuild?: string;
  private launcherEnabled = true;
  private screenshotEnabled = true;
  private contactFieldEnabled = false;
  private shortcut: string | false = false;
  private debugEnabled = false;
  private feedbackSent?: (result: FeedbackResult) => void;

  private installed = false;
  private presenting = false;
  private launcher?: Launcher;
  /** After a 429: no report is sent before this time (ms since the epoch), from any reporter. */
  private quietUntil = 0;

  private readonly log: LogFn = makeLogger(() => this.debugEnabled);

  // MARK: - Public API

  start(apiKey: string, options?: StartOptions): void;
  start(options: StartOptionsWithKey): void;
  start(
    apiKeyOrOptions: string | StartOptionsWithKey,
    options: StartOptions = {},
  ): void {
    const opts: StartOptionsWithKey =
      typeof apiKeyOrOptions === 'string'
        ? { apiKey: apiKeyOrOptions, ...options }
        : apiKeyOrOptions;

    this.apiKey = opts.apiKey;
    if (opts.endpoint) this.endpoint = opts.endpoint;
    if (opts.environment !== undefined) this.environment = opts.environment;
    if (opts.appVersion !== undefined) this.appVersion = opts.appVersion;
    if (opts.appBuild !== undefined) this.appBuild = opts.appBuild;
    if (opts.user) this.user = opts.user;
    if (opts.launcher !== undefined) this.launcherEnabled = opts.launcher;
    if (opts.screenshot !== undefined) this.screenshotEnabled = opts.screenshot;
    if (opts.contactField !== undefined) this.contactFieldEnabled = opts.contactField;
    if (opts.shortcut !== undefined) this.shortcut = opts.shortcut;
    if (opts.debug !== undefined) this.debugEnabled = opts.debug;
    if (opts.onFeedbackSent) this.feedbackSent = opts.onFeedbackSent;

    // SSR: record config but never touch the DOM. The launcher mounts on the client.
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // Said in the browser only, where reports are sent from. On a server a path
    // on the page's own site cannot be judged (there is no page), and the
    // warning was printed for the very setup the README gives.
    if (!isAllowedEndpoint(this.endpoint) && typeof console !== 'undefined') {
      // A mistake in the app's setup, said once and out loud: every send would fail.
      // eslint-disable-next-line no-console
      console.warn(
        '[CatchDev] The endpoint must use https (http is accepted for localhost only). Reports will not be sent.',
      );
    }
    // Asked for now, so that the answer is there by the time somebody sends.
    void loadUserAgentHints();
    this.installUi();
  }

  setUser(id?: string, email?: string): void {
    this.user = { id, email };
  }

  setMetadata(metadata: Record<string, string>): void {
    this.metadata = { ...metadata };
  }

  putMetadata(key: string, value: string): void {
    this.metadata = { ...this.metadata, [key]: value };
  }

  setEnvironment(environment?: string): void {
    this.environment = environment;
  }

  /**
   * A `traceparent` header for a request the page is about to send, so that the
   * server that answers it can be linked to this page and to what is reported
   * from it. The trace is the page's, and a report carries it:
   *
   *     fetch('/api/orders', { headers: { traceparent: CatchDev.traceparent() } });
   */
  traceparent(options?: trace.TraceparentOptions): string {
    return trace.traceparent(options);
  }

  /** Open the reporter manually. Call from a click handler so screen capture is allowed. */
  presentReporter(): void {
    // Don't discard the promise: a rejection here would otherwise surface as a global
    // unhandledrejection (which can trip the host app's own error reporting). The latch
    // is also released defensively so a failure can't permanently lock the widget out.
    this.openReporter().catch((e) => {
      this.presenting = false;
      this.log('reporter pipeline error', e);
    });
  }

  get isLauncherEnabled(): boolean {
    return this.launcherEnabled;
  }
  set isLauncherEnabled(enabled: boolean) {
    this.launcherEnabled = enabled;
    this.launcher?.setVisible(enabled);
  }

  /**
   * Whether the reporter shows the Contact email field. Default false. Read when the
   * reporter opens. See {@link StartOptions.contactField}.
   */
  get isContactFieldEnabled(): boolean {
    return this.contactFieldEnabled;
  }
  set isContactFieldEnabled(enabled: boolean) {
    this.contactFieldEnabled = enabled;
  }

  get isDebugLoggingEnabled(): boolean {
    return this.debugEnabled;
  }
  set isDebugLoggingEnabled(on: boolean) {
    this.debugEnabled = on;
  }

  get onFeedbackSent(): ((result: FeedbackResult) => void) | undefined {
    return this.feedbackSent;
  }
  set onFeedbackSent(cb: ((result: FeedbackResult) => void) | undefined) {
    this.feedbackSent = cb;
  }

  // MARK: - Internal

  private installUi(): void {
    if (this.installed) {
      this.launcher?.setVisible(this.launcherEnabled);
      return;
    }
    this.installed = true;
    this.launcher = new Launcher({
      onActivate: () => this.presentReporter(),
      shortcut: this.shortcut,
      log: this.log,
    });
    this.launcher.mount();
    this.launcher.setVisible(this.launcherEnabled);
  }

  /**
   * The full reporter pipeline. The first awaited call MUST be the screen capture so
   * `getDisplayMedia` runs inside the user gesture (transient activation).
   */
  private async openReporter(): Promise<void> {
    if (!this.apiKey) {
      this.log('presentReporter() called before start() — ignored.');
      this.notify({ ok: false, error: Err.notStarted() });
      return;
    }
    if (this.presenting) return;
    this.presenting = true;
    // Before anything is hidden for the screenshot: what to give focus back to.
    const opener = deepActiveElement();
    // The page's trace as the person found the problem, before anything moves on.
    const traceId = trace.pageTraceId();

    try {
      // Capture BEFORE the reporter exists (so it's never in the shot); hide the launcher.
      let screenshot: HTMLCanvasElement | null = null;
      // Phones and pages that are not secure contexts cannot share the screen: the
      // browser is not asked, and the reporter says nothing about a missing picture.
      const captureAttempted = this.screenshotEnabled && isCaptureSupported();
      if (this.screenshotEnabled) {
        try {
          this.launcher?.hideForCapture();
          screenshot = await captureFrame(this.log);
        } finally {
          this.launcher?.show();
        }
      }

      const config = this.snapshotConfig();
      // One id for this reporter session, however often Send is clicked: the server
      // keeps one report per id.
      const reportId = generateReportId();
      const reporter = new Reporter({
        screenshot,
        captureAttempted,
        contactField: this.contactFieldEnabled,
        returnFocusTo: opener,
        submit: (message, image, filename, cancelled, contactEmail) =>
          this.submit(
            config,
            message,
            image,
            filename,
            cancelled,
            reportId,
            contactEmail,
            traceId,
          ),
        onClose: () => {
          this.presenting = false;
        },
        log: this.log,
      });
      // Once present() succeeds the Reporter owns the latch (released in onClose).
      reporter.present();
    } catch (e) {
      // present()/construction failed before the Reporter took ownership of the latch —
      // release it so a one-off DOM error can't permanently lock out the widget.
      this.presenting = false;
      this.log('failed to open the reporter', e);
    }
  }

  private snapshotConfig(): Configuration {
    return Object.freeze({
      apiKey: this.apiKey as string,
      endpoint: this.endpoint,
      user: this.user ? { ...this.user } : undefined,
      metadata: { ...this.metadata },
      environment: this.environment,
      appVersion: this.appVersion,
      appBuild: this.appBuild,
    });
  }

  private async submit(
    config: Configuration,
    message: string,
    image?: Blob,
    imageFilename?: string,
    cancelled?: AbortSignal,
    reportId?: string,
    contactEmail?: string,
    traceId?: string,
  ): Promise<SendResult> {
    // The server asked for a pause (a 429) and it is not over: nothing is sent, from
    // this reporter or another, and the reporter waits out the rest of it. The app is
    // told so as it is: not a server's answer, as no request left.
    const waitMs = this.quietUntil - Date.now();
    if (waitMs > 0) {
      const result: FeedbackResult = { ok: false, error: Err.rateLimited(waitMs) };
      this.notify(result);
      return { ...result, retryAfterMs: waitMs };
    }
    // The OS version, where the browser gives it only on request (it was asked at start).
    await userAgentHintsWithin(HINTS_WAIT_MS);
    const report = buildReport(
      config,
      message,
      image,
      imageFilename,
      reportId,
      contactEmail,
      traceId,
    );
    try {
      const outcome = await sendReport(report, config, cancelled);
      if (outcome.screenshot && outcome.screenshot !== 'stored') {
        this.log(
          `screenshot was not stored (${outcome.screenshot}) — the message was saved`,
        );
      }
      // Taken: whatever pause the server asked for is over.
      this.quietUntil = 0;
      const result: FeedbackResult = { ok: true, id: outcome.id };
      this.notify(result);
      return result;
    } catch (e) {
      if (e instanceof FeedbackCancelled) {
        // The user closed the reporter. Neither a success nor a failure, so the
        // app's onFeedbackSent is not called.
        this.log('sending was cancelled by the user');
        return { ok: false, error: Err.transport(e) };
      }
      const error = e instanceof FeedbackError ? e.detail : Err.transport(e);
      const result: FeedbackResult = { ok: false, error };
      this.notify(result);
      if (e instanceof FeedbackError && e.retryAfterMs !== undefined) {
        this.quietUntil = Date.now() + e.retryAfterMs;
        return { ...result, retryAfterMs: e.retryAfterMs };
      }
      return result;
    }
  }

  private notify(result: FeedbackResult): void {
    try {
      this.feedbackSent?.(result);
    } catch (e) {
      this.log('onFeedbackSent handler threw', e);
    }
  }
}

export const CatchDev = new CatchDevFacade();
export type { CatchDevFacade };
export default CatchDev;
