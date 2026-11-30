import type { CatchDevError, FeedbackResult } from '../config';
import type { LogFn } from '../logger';
import { A11Y } from './accessibility';
import { deepActiveElement, h, injectStyles, keepInBody } from './dom';
import { CHECK_ICON_PATH, REPORTER_STYLES } from './styles';
import { DrawingCanvas } from './drawing-canvas';
import { composeAndEncode } from './image';

/** What a send came to: the app's result and, after a 429, how long to wait for the next. */
export type SendResult = FeedbackResult & { retryAfterMs?: number };

/** How long "Report sent" stays up before the reporter closes by itself. */
export const SENT_MS = 2000;

/** What the user is told after a 429. Send waits until the server's pause is over. */
export const RATE_LIMITED =
  'Too many reports were sent just now. Please try again in a moment.';

export interface ReporterOptions {
  screenshot: HTMLCanvasElement | null;
  /**
   * The browser was asked for the screen. When it was not (the app turned screenshots
   * off, or a browser that cannot share its screen, as on phones), nothing is said to
   * be missing.
   */
  captureAttempted?: boolean;
  /** The app turned the Contact email field on. */
  contactField?: boolean;
  /**
   * What had focus when the reporter was asked for, to give it back on close. Taken
   * by the caller, at the click: by the time the reporter is built the launcher has
   * been hidden for the screenshot, and hiding a focused button drops its focus.
   */
  returnFocusTo?: HTMLElement | null;
  /**
   * `cancelled` is aborted when the user closes the reporter while it is sending.
   * `contactEmail` is what is in the Contact email field, as typed (undefined when the
   * field is not shown).
   */
  submit: (
    message: string,
    image?: Blob,
    filename?: string,
    cancelled?: AbortSignal,
    contactEmail?: string,
  ) => Promise<SendResult>;
  onClose: () => void;
  log: LogFn;
}

/**
 * The Shadow-DOM reporter modal: screenshot preview + freehand annotation + message +
 * Send/Cancel. Mirrors the native ReporterViewController / ReporterActivity.
 *
 * It is a `<dialog>` opened with `showModal()`, so it is in the top layer: above the
 * page's own modal dialogs (which would otherwise leave it on screen and unusable) and
 * clear of any transform on the page.
 */
export class Reporter {
  private readonly opts: ReporterOptions;
  private host?: HTMLElement;
  private dialog?: HTMLDialogElement;
  private stopKeeping?: () => void;
  private bodyEl?: HTMLElement;
  private footerEl?: HTMLElement;

  private screenshotEl?: HTMLCanvasElement;
  private drawingEl?: HTMLCanvasElement;
  private drawing: DrawingCanvas | null = null;
  private resizeObserver?: ResizeObserver;

  private previewWrap?: HTMLElement;
  private toolButtons: HTMLButtonElement[] = [];

  private textarea?: HTMLTextAreaElement;
  private contactInput?: HTMLInputElement;
  private sendBtn?: HTMLButtonElement;
  private errorEl?: HTMLElement;

  private previousFocus: HTMLElement | null = null;
  private busy = false;
  private dismissed = false;
  /** The report arrived, and "Report sent" is showing. */
  private sent = false;
  /** Set while a report is on its way, so closing the reporter can stop it. */
  private sending?: AbortController;
  /** Set while Send waits out a 429. */
  private holdTimer?: ReturnType<typeof setTimeout>;
  private closeTimer?: ReturnType<typeof setTimeout>;

  constructor(opts: ReporterOptions) {
    this.opts = opts;
  }

  present(): void {
    if (typeof document === 'undefined' || this.host) return;
    this.previousFocus = this.opts.returnFocusTo ?? deepActiveElement();

    const host = document.createElement('div');
    host.setAttribute('data-catchdev-host', 'reporter');
    // Shown whatever the page's CSS makes of an empty <div> (to the page the host is one:
    // its only content is a shadow root). Hidden by a rule like `div:empty { display:
    // none }`, the modal dialog was never drawn, and the page behind it no longer
    // answered: on a phone, with no Escape key, it looked frozen.
    host.style.display = 'block';
    // What covers the page where the dialog cannot go to the top layer.
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483647';
    const shadow = host.attachShadow({ mode: 'open' });
    injectStyles(shadow, REPORTER_STYLES);
    const dialog = this.buildTree();
    shadow.appendChild(dialog);
    this.host = host;
    this.dialog = dialog;
    // Back on the page after the page replaced its body: leaving it took the dialog out
    // of the top layer (it is still open, and so cannot be shown as a modal as it is).
    this.stopKeeping = keepInBody(host, () => {
      dialog.removeAttribute('open');
      showModal(dialog);
      this.textarea?.focus();
    });
    showModal(dialog);

    this.setupDrawing();
    this.textarea?.focus();
    window.addEventListener('keydown', this.onKeydown, true);
  }

  dismiss(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    this.sending?.abort();
    this.sending = undefined;
    window.removeEventListener('beforeunload', this.onBeforeUnload);
    window.removeEventListener('keydown', this.onKeydown, true);
    this.stopKeeping?.();
    clearTimeout(this.holdTimer);
    clearTimeout(this.closeTimer);
    this.resizeObserver?.disconnect();
    this.drawing?.destroy();
    if (this.dialog) closeModal(this.dialog);
    this.host?.remove();
    this.host = undefined;
    try {
      this.previousFocus?.focus?.();
    } catch {
      // The previously-focused element may be gone; ignore.
    }
    this.opts.onClose();
  }

  private buildTree(): HTMLDialogElement {
    const dialog = h('dialog', {
      class: 'cd-modal',
      'aria-modal': 'true',
      'aria-label': 'Report a problem',
    });
    // The browser's own ways of closing a modal dialog (the Android back gesture).
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.dismiss();
    });
    // Closed some other way; not when it is open again (put back after the page
    // replaced its body).
    dialog.addEventListener('close', () => {
      if (!dialog.hasAttribute('open')) this.dismiss();
    });
    // Keys typed here are the reporter's. From outside the shadow root they come from a
    // <div>, not a text field, so a page's own shortcuts (a video player's "f", its
    // space bar) took what the user typed in the note. Escape and Tab are handled on
    // their way in, before they get here.
    for (const type of ['keydown', 'keypress', 'keyup']) {
      dialog.addEventListener(type, (e) => e.stopPropagation());
    }

    const backdrop = h('div', { class: 'cd-backdrop' });
    backdrop.addEventListener('pointerdown', (e) => {
      if (e.target !== backdrop || this.busy) return;
      // A click beside the dialog closes it only while there is nothing to lose: once
      // the user has written or drawn something, Cancel and Escape are how it is
      // thrown away.
      if (!this.sent && this.hasWork()) return;
      this.dismiss();
    });

    const panel = h('div', { class: 'cd-dialog' });
    panel.appendChild(h('div', { class: 'cd-header' }, ['Report a problem']));

    const body = h('div', { class: 'cd-body' });
    this.bodyEl = body;
    if (this.opts.screenshot) {
      body.appendChild(this.buildPreview(this.opts.screenshot));
    } else if (this.opts.captureAttempted) {
      body.appendChild(
        h('div', { class: 'cd-hint' }, [
          "Couldn't capture a screenshot — your note will still be sent.",
        ]),
      );
    }

    const textarea = h('textarea', {
      class: 'cd-textarea',
      'data-catchdev': A11Y.message,
      'aria-label': 'What happened?',
      placeholder: 'Tell us what happened…',
      maxlength: '5000',
    }) as HTMLTextAreaElement;
    textarea.addEventListener('input', () => this.clearInvalid());
    this.textarea = textarea;
    body.appendChild(textarea);

    if (this.opts.contactField) body.appendChild(this.buildContact());

    const error = h('div', {
      class: 'cd-error',
      role: 'alert',
      'data-catchdev': A11Y.error,
    });
    this.errorEl = error;
    body.appendChild(error);

    panel.appendChild(body);
    panel.appendChild(this.buildFooter());

    backdrop.appendChild(panel);
    dialog.appendChild(backdrop);
    return dialog;
  }

  /**
   * Where the user can leave an address to be answered at, when the app asks for one.
   * Optional and not checked, as on iOS and Android. A text field with the email
   * keyboard, not `type="email"`: Chrome hands that one's value back with a domain
   * typed in its own script (`münchen.de`) rewritten as punycode.
   */
  private buildContact(): HTMLElement {
    const input = h('input', {
      id: 'cd-contact',
      class: 'cd-input',
      type: 'text',
      inputmode: 'email',
      autocomplete: 'email',
      autocapitalize: 'none',
      autocorrect: 'off',
      spellcheck: 'false',
      placeholder: 'you@email.com',
      // What the server keeps of it.
      maxlength: '320',
      'data-catchdev': A11Y.contact,
    }) as HTMLInputElement;
    this.contactInput = input;

    const label = h('div', { class: 'cd-label-row' }, [
      h('label', { class: 'cd-label', for: 'cd-contact' }, ['Contact email']),
      h('span', { class: 'cd-optional' }, ['optional']),
    ]);
    return h('div', { class: 'cd-field' }, [label, input]);
  }

  private buildPreview(screenshot: HTMLCanvasElement): HTMLElement {
    const preview = h('div', { class: 'cd-preview' });

    screenshot.classList.add('cd-shot');
    screenshot.setAttribute('data-catchdev', A11Y.screenshot);
    this.screenshotEl = screenshot;
    preview.appendChild(screenshot);

    const draw = h('canvas', { class: 'cd-draw' }) as HTMLCanvasElement;
    this.drawingEl = draw;
    preview.appendChild(draw);

    const wrap = h('div');
    wrap.appendChild(preview);
    wrap.appendChild(this.buildToolbar());
    this.previewWrap = wrap;
    return wrap;
  }

  private buildToolbar(): HTMLElement {
    const toolbar = h('div', { class: 'cd-toolbar' });

    const undo = h('button', {
      class: 'cd-tool',
      type: 'button',
      'data-catchdev': A11Y.undo,
      'aria-label': 'Undo last annotation',
    }) as HTMLButtonElement;
    undo.textContent = 'Undo';
    undo.addEventListener('click', () => this.drawing?.undo());

    const clear = h('button', {
      class: 'cd-tool',
      type: 'button',
      'data-catchdev': A11Y.clear,
      'aria-label': 'Clear annotations',
    }) as HTMLButtonElement;
    clear.textContent = 'Clear';
    clear.addEventListener('click', () => this.drawing?.clear());

    const remove = h('button', {
      class: 'cd-tool cd-tool-end',
      type: 'button',
      'data-catchdev': A11Y.removeScreenshot,
      'aria-label': 'Remove the screenshot from this report',
    }) as HTMLButtonElement;
    remove.textContent = 'Remove screenshot';
    remove.addEventListener('click', () => this.removeScreenshot());

    toolbar.appendChild(undo);
    toolbar.appendChild(clear);
    toolbar.appendChild(remove);
    this.toolButtons = [undo, clear, remove];
    return toolbar;
  }

  /** The user's choice: send the note without the picture of their screen. */
  private removeScreenshot(): void {
    if (this.busy || !this.previewWrap) return;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.drawing?.destroy();
    this.drawing = null;
    this.drawingEl = undefined;
    this.screenshotEl = undefined;
    this.toolButtons = [];
    this.previewWrap.replaceWith(
      h('div', { class: 'cd-hint' }, [
        'Screenshot removed. Only your note will be sent.',
      ]),
    );
    this.previewWrap = undefined;
    this.textarea?.focus();
  }

  private buildFooter(): HTMLElement {
    const footer = h('div', { class: 'cd-footer' });
    this.footerEl = footer;

    const cancel = h('button', {
      class: 'cd-btn cd-btn-secondary',
      type: 'button',
      'data-catchdev': A11Y.cancel,
    }) as HTMLButtonElement;
    cancel.textContent = 'Cancel';
    // Works while sending too: it stops the send. It used to be disabled along
    // with everything else, and Escape was ignored as well, so a send that never
    // finished left a dialog over the page that could not be closed.
    cancel.addEventListener('click', () => this.dismiss());

    const send = h('button', {
      class: 'cd-btn cd-btn-primary',
      type: 'button',
      'data-catchdev': A11Y.send,
    }) as HTMLButtonElement;
    send.textContent = 'Send';
    send.addEventListener('click', () => void this.onSend());
    this.sendBtn = send;

    footer.appendChild(cancel);
    footer.appendChild(send);
    return footer;
  }

  private setupDrawing(): void {
    if (!this.screenshotEl || !this.drawingEl) return;
    try {
      this.drawing = new DrawingCanvas(this.drawingEl);
    } catch (e) {
      // No 2d context (per-page canvas limits, anti-fingerprinting). Keep the modal
      // fully usable — the message + screenshot still send, just without annotation.
      this.opts.log('annotation unavailable (no 2d context) — continuing without it', e);
      this.drawingEl.remove();
      this.drawingEl = undefined;
      this.drawing = null;
      return;
    }

    const sync = (): void => {
      const w = this.screenshotEl!.clientWidth;
      const ht = this.screenshotEl!.clientHeight;
      if (!w || !ht) return;
      this.drawingEl!.style.width = `${w}px`;
      this.drawingEl!.style.height = `${ht}px`;
      this.drawing?.resize();
    };

    sync();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(sync);
      this.resizeObserver.observe(this.screenshotEl);
    }
  }

  /** Whether closing now would throw away something the user wrote or drew. */
  private hasWork(): boolean {
    return Boolean(
      this.textarea?.value.trim() ||
        this.contactInput?.value.trim() ||
        this.drawing?.hasStrokes(),
    );
  }

  private async onSend(): Promise<void> {
    if (this.busy || this.sent || this.holdTimer !== undefined) return;
    const message = (this.textarea?.value ?? '').trim();
    const contactEmail = this.contactInput?.value;
    if (!message) {
      this.markInvalid();
      this.textarea?.focus();
      return;
    }

    this.setBusy(true);
    this.hideError();
    const sending = new AbortController();
    this.sending = sending;
    // Closing the tab now would lose the report: the browser asks first.
    window.addEventListener('beforeunload', this.onBeforeUnload);

    let image: Blob | undefined;
    let filename: string | undefined;
    if (this.screenshotEl) {
      try {
        const encoded = await composeAndEncode(
          this.screenshotEl,
          this.drawing,
          this.screenshotEl.clientWidth,
        );
        if (encoded) {
          image = encoded.blob;
          filename = encoded.filename;
        }
      } catch (e) {
        this.opts.log('failed to compose screenshot — sending text only', e);
      }
    }

    // Closed while the image was being prepared: nothing is sent.
    if (this.dismissed) return;
    const result = await this.opts.submit(
      message,
      image,
      filename,
      sending.signal,
      contactEmail,
    );
    // Closed while it was on its way: the outcome has nowhere to be shown.
    if (this.dismissed) return;
    this.sending = undefined;
    window.removeEventListener('beforeunload', this.onBeforeUnload);
    if (result.ok) {
      this.showSent();
      return;
    }
    this.showError(result.error);
    this.setBusy(false);
    if (result.retryAfterMs !== undefined) this.holdSend(result.retryAfterMs);
  }

  /**
   * The report arrived: say so, then close by itself, sooner with Done, Escape or a
   * click beside the dialog. Closing at once looked like nothing had happened, and
   * people sent the same report again.
   */
  private showSent(): void {
    this.sent = true;
    this.busy = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.drawing?.destroy();
    this.drawing = null;
    this.textarea = undefined;
    this.contactInput = undefined;
    this.sendBtn = undefined;
    this.errorEl = undefined;
    this.toolButtons = [];

    this.bodyEl?.replaceChildren(
      h('div', { class: 'cd-sent', role: 'status', 'data-catchdev': A11Y.success }, [
        checkIcon(),
        h('div', { class: 'cd-sent-title' }, ['Report sent']),
        h('div', { class: 'cd-sent-text' }, ['Thanks for helping make this better.']),
      ]),
    );
    const done = h('button', {
      class: 'cd-btn cd-btn-primary',
      type: 'button',
      'data-catchdev': A11Y.successDone,
    }) as HTMLButtonElement;
    done.textContent = 'Done';
    done.addEventListener('click', () => this.dismiss());
    this.footerEl?.replaceChildren(done);
    done.focus();
    this.closeTimer = setTimeout(() => this.dismiss(), SENT_MS);
  }

  /**
   * After a 429: Send stays disabled until the server's pause is over (the user is
   * told why), and nothing is sent again by itself.
   */
  private holdSend(ms: number): void {
    clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => {
      this.holdTimer = undefined;
      if (this.dismissed || this.sent) return;
      this.hideError();
      this.setBusy(this.busy);
    }, ms);
    this.setBusy(this.busy);
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    if (this.textarea) this.textarea.disabled = busy;
    if (this.contactInput) this.contactInput.disabled = busy;
    for (const tool of this.toolButtons) tool.disabled = busy;
    if (this.sendBtn) {
      this.sendBtn.disabled = busy || this.holdTimer !== undefined;
      this.sendBtn.textContent = busy ? 'Sending…' : 'Send';
    }
  }

  private markInvalid(): void {
    this.textarea?.classList.add('cd-invalid');
    this.textarea?.setAttribute('aria-invalid', 'true');
  }

  private clearInvalid(): void {
    this.textarea?.classList.remove('cd-invalid');
    this.textarea?.removeAttribute('aria-invalid');
  }

  private showError(error: CatchDevError): void {
    if (!this.errorEl) return;
    this.errorEl.textContent = messageFor(error);
    this.errorEl.classList.add('cd-visible');
  }

  private hideError(): void {
    this.errorEl?.classList.remove('cd-visible');
  }

  private onBeforeUnload = (e: BeforeUnloadEvent): void => {
    e.preventDefault();
    // What browsers from before preventDefault() did here look for.
    e.returnValue = true;
  };

  private onKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && !e.isComposing) {
      // The reporter's, and not the page's as well: a page that closes its own
      // dialogs and menus on Escape did so behind the reporter.
      e.preventDefault();
      e.stopImmediatePropagation();
      this.dismiss();
      return;
    }
    if (e.key === 'Tab') this.trapFocus(e);
  };

  private trapFocus(e: KeyboardEvent): void {
    const root = this.host?.shadowRoot;
    if (!root) return;
    const focusable = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button, textarea, input, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => !el.hasAttribute('disabled'));
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeEl = root.activeElement as HTMLElement | null;
    if (e.shiftKey && activeEl === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && activeEl === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

/**
 * Open the dialog in the top layer, above everything on the page. Where the browser
 * cannot, it is shown in place, and its host covers the page instead.
 */
function showModal(dialog: HTMLDialogElement): void {
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
      return;
    } catch {
      // Shown in place instead.
    }
  }
  dialog.setAttribute('open', '');
}

function closeModal(dialog: HTMLDialogElement): void {
  try {
    if (typeof dialog.close === 'function') dialog.close();
  } catch {
    // Already gone.
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A check mark, built as elements (pages that require Trusted Types refuse innerHTML). */
function checkIcon(): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs: Record<string, string> = {
    viewBox: '0 0 24 24',
    width: '24',
    height: '24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2.5',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  };
  for (const name of Object.keys(attrs)) svg.setAttribute(name, attrs[name]);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', CHECK_ICON_PATH);
  svg.appendChild(path);
  const wrap = h('div', { class: 'cd-sent-check' });
  wrap.appendChild(svg);
  return wrap;
}

function messageFor(error: CatchDevError): string {
  switch (error.kind) {
    case 'Server':
      if (error.status === 401 || error.status === 403) {
        return "Feedback isn't set up correctly for this app. Please contact the developer.";
      }
      if (error.status === 429) return RATE_LIMITED;
      return 'Something went wrong. Please try again.';
    case 'RateLimited':
      return RATE_LIMITED;
    case 'Transport':
      return "Couldn't reach the server. Check your connection and try again.";
    case 'NotStarted':
      return 'Feedback is not configured. Please try again later.';
  }
}
