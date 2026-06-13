import type { CatchDevError, FeedbackResult } from '../config';
import type { LogFn } from '../logger';
import { A11Y } from './accessibility';
import { h, injectStyles } from './dom';
import { REPORTER_STYLES } from './styles';
import { DrawingCanvas } from './drawing-canvas';
import { composeAndEncode } from './image';

export interface ReporterOptions {
  screenshot: HTMLCanvasElement | null;
  submit: (
    message: string,
    image?: Blob,
    filename?: string,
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

  private textarea?: HTMLTextAreaElement;
  private sendBtn?: HTMLButtonElement;
  private cancelBtn?: HTMLButtonElement;
  private errorEl?: HTMLElement;

  private previousFocus: HTMLElement | null = null;
  private busy = false;
  private dismissed = false;

  constructor(opts: ReporterOptions) {
    this.opts = opts;
  }

  present(): void {
    if (typeof document === 'undefined' || this.host) return;
    this.previousFocus = document.activeElement as HTMLElement | null;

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
    } else {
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

    toolbar.appendChild(undo);
    toolbar.appendChild(clear);
    return toolbar;
  }

  private buildFooter(): HTMLElement {
    const footer = h('div', { class: 'cd-footer' });

    const cancel = h('button', {
      class: 'cd-btn cd-btn-secondary',
      type: 'button',
      'data-catchdev': A11Y.cancel,
    }) as HTMLButtonElement;
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
      if (!this.busy) this.dismiss();
    });
    this.cancelBtn = cancel;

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
    if (!message) {
      this.markInvalid();
      this.textarea?.focus();
      return;
    }

    this.setBusy(true);
    this.hideError();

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

    const result = await this.opts.submit(message, image, filename);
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
    if (this.cancelBtn) this.cancelBtn.disabled = busy;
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
    if (e.key === 'Escape' && !this.busy) {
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
        'button, textarea, [tabindex]:not([tabindex="-1"])',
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
