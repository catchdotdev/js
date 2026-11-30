import type { CatchDevError, FeedbackResult } from '../config';
import type { LogFn } from '../logger';
import { A11Y } from './accessibility';
import { deepActiveElement, h, injectStyles } from './dom';
import { REPORTER_STYLES } from './styles';
import { DrawingCanvas } from './drawing-canvas';
import { composeAndEncode } from './image';

export interface ReporterOptions {
  screenshot: HTMLCanvasElement | null;
  /** The app turned screenshots off: none was attempted, so none is missing. */
  screenshotOff?: boolean;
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
  ) => Promise<FeedbackResult>;
  onClose: () => void;
  log: LogFn;
}

/**
 * The Shadow-DOM reporter modal: screenshot preview + freehand annotation + message +
 * Send/Cancel. Mirrors the native ReporterViewController / ReporterActivity.
 */
export class Reporter {
  private readonly opts: ReporterOptions;
  private host?: HTMLElement;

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
  /** Set while a report is on its way, so closing the reporter can stop it. */
  private sending?: AbortController;

  constructor(opts: ReporterOptions) {
    this.opts = opts;
  }

  present(): void {
    if (typeof document === 'undefined' || this.host) return;
    this.previousFocus = this.opts.returnFocusTo ?? deepActiveElement();

    const host = document.createElement('div');
    host.setAttribute('data-catchdev-host', 'reporter');
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483647';
    const shadow = host.attachShadow({ mode: 'open' });
    injectStyles(shadow, REPORTER_STYLES);
    shadow.appendChild(this.buildTree());
    document.body.appendChild(host);
    this.host = host;

    this.setupDrawing();
    this.textarea?.focus();
    document.addEventListener('keydown', this.onKeydown, true);
  }

  dismiss(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    this.sending?.abort();
    this.sending = undefined;
    document.removeEventListener('keydown', this.onKeydown, true);
    this.resizeObserver?.disconnect();
    this.drawing?.destroy();
    this.host?.remove();
    this.host = undefined;
    try {
      this.previousFocus?.focus?.();
    } catch {
      // The previously-focused element may be gone; ignore.
    }
    this.opts.onClose();
  }

  private buildTree(): HTMLElement {
    const backdrop = h('div', { class: 'cd-backdrop' });
    backdrop.addEventListener('pointerdown', (e) => {
      if (e.target === backdrop && !this.busy) this.dismiss();
    });

    const dialog = h('div', {
      class: 'cd-dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Report a problem',
    });
    dialog.appendChild(h('div', { class: 'cd-header' }, ['Report a problem']));

    const body = h('div', { class: 'cd-body' });
    if (this.opts.screenshot) {
      body.appendChild(this.buildPreview(this.opts.screenshot));
    } else if (!this.opts.screenshotOff) {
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

    dialog.appendChild(body);
    dialog.appendChild(this.buildFooter());

    backdrop.appendChild(dialog);
    return backdrop;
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

  private async onSend(): Promise<void> {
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
    if (result.ok) {
      this.dismiss();
    } else {
      this.showError(result.error);
      this.setBusy(false);
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    if (this.textarea) this.textarea.disabled = busy;
    if (this.contactInput) this.contactInput.disabled = busy;
    for (const tool of this.toolButtons) tool.disabled = busy;
    if (this.sendBtn) {
      this.sendBtn.disabled = busy;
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

  private onKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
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

function messageFor(error: CatchDevError): string {
  switch (error.kind) {
    case 'Server':
      if (error.status === 401 || error.status === 403) {
        return "Feedback isn't set up correctly for this app. Please contact the developer.";
      }
      return 'Something went wrong. Please try again.';
    case 'Transport':
      return "Couldn't reach the server. Check your connection and try again.";
    case 'NotStarted':
      return 'Feedback is not configured. Please try again later.';
  }
}
