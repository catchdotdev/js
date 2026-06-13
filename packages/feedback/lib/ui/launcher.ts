import type { LogFn } from '../logger';
import { A11Y } from './accessibility';
import { h, injectStyles } from './dom';
import { LAUNCHER_ICON, LAUNCHER_STYLES } from './styles';

export interface LauncherOptions {
  /** Called from a user gesture (click or shortcut) — kicks off the reporter pipeline. */
  onActivate: () => void;
  shortcut?: string | false;
  log: LogFn;
}

/**
 * The floating bottom-right launcher button. Lives in its own top-level shadow host so
 * it can be hidden during capture and is never accidentally part of the screenshot.
 */
export class Launcher {
  private readonly opts: LauncherOptions;
  private host?: HTMLElement;
  private visible = true;

  constructor(opts: LauncherOptions) {
    this.opts = opts;
  }

  mount(): void {
    if (this.host || typeof document === 'undefined') return;

    // The CDN <script> may execute in <head>, before <body> exists. Defer until the
    // document is ready instead of throwing on a null document.body (which, in the
    // auto-start path, would be swallowed and leave the widget permanently absent).
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => this.mount(), { once: true });
      return;
    }

    const host = document.createElement('div');
    host.setAttribute('data-catchdev-host', 'launcher');
    host.style.position = 'fixed';
    host.style.zIndex = '2147483646';
    host.style.bottom = '0';
    host.style.right = '0';
    const shadow = host.attachShadow({ mode: 'open' });
    injectStyles(shadow, LAUNCHER_STYLES);

    const button = h('button', {
      class: 'cd-launcher',
      type: 'button',
      'data-catchdev': A11Y.launcher,
      'aria-label': 'Send feedback',
    });
    button.innerHTML = LAUNCHER_ICON;
    button.addEventListener('click', () => this.opts.onActivate());
    shadow.appendChild(button);

    document.body.appendChild(host);
    this.host = host;
    // Apply the current preference — covers the deferred path where setVisible() ran
    // before the host existed.
    this.applyVisibility();

    if (this.opts.shortcut) this.installShortcut(this.opts.shortcut);
  }

  /** Toggle whether the launcher is shown at all. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.applyVisibility();
  }

  private applyVisibility(): void {
    if (this.host) this.host.style.display = this.visible ? '' : 'none';
  }

  /** Temporarily hide during screen capture (without changing the visible preference). */
  hideForCapture(): void {
    if (this.host) this.host.style.visibility = 'hidden';
  }

  show(): void {
    if (this.host) this.host.style.visibility = 'visible';
  }

  destroy(): void {
    this.host?.remove();
    this.host = undefined;
  }

  private installShortcut(shortcut: string): void {
    const combo = parseShortcut(shortcut);
    if (!combo) {
      this.opts.log('ignoring unparseable shortcut', shortcut);
      return;
    }
    window.addEventListener('keydown', (e) => {
      if (matchesCombo(e, combo)) {
        e.preventDefault();
        this.opts.onActivate();
      }
    });
  }
}

interface Combo {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
}

function parseShortcut(shortcut: string): Combo | null {
  const parts = shortcut
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const combo: Combo = { ctrl: false, shift: false, alt: false, meta: false, key: '' };
  for (const part of parts) {
    if (part === 'ctrl' || part === 'control') combo.ctrl = true;
    else if (part === 'shift') combo.shift = true;
    else if (part === 'alt' || part === 'option') combo.alt = true;
    else if (part === 'meta' || part === 'cmd' || part === 'command') combo.meta = true;
    else combo.key = part;
  }
  return combo.key ? combo : null;
}

function matchesCombo(e: KeyboardEvent, combo: Combo): boolean {
  return (
    e.ctrlKey === combo.ctrl &&
    e.shiftKey === combo.shift &&
    e.altKey === combo.alt &&
    e.metaKey === combo.meta &&
    e.key.toLowerCase() === combo.key
  );
}
