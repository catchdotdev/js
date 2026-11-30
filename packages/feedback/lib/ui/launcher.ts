import type { LogFn } from '../logger';
import { A11Y } from './accessibility';
import { attachToPage, h, injectStyles } from './dom';
import { LAUNCHER_ICON_PATH, LAUNCHER_STYLES } from './styles';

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

    // The CDN <script> may execute in <head>, before <body> exists. Wait for it, so
    // that the launcher comes after the page's content (last in the Tab order).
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
    button.appendChild(launcherIcon());
    button.addEventListener('click', () => this.opts.onActivate());
    shadow.appendChild(button);

    attachToPage(host);
    this.host = host;
    // Apply the current preference — covers the deferred path where setVisible() ran
    // before the host existed.
    this.applyVisibility();

    if (this.opts.shortcut) this.installShortcut(this.opts.shortcut);
  }

  /** Toggle whether the launcher is shown at all; shown, it is put back if the page took it away. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible && this.host && !this.host.isConnected) attachToPage(this.host);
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

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The speech-bubble icon, built as elements. Setting it as an HTML string
 * (`innerHTML`) is refused on pages whose Content-Security-Policy requires Trusted
 * Types, and the launcher never appeared there.
 */
function launcherIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs: Record<string, string> = {
    viewBox: '0 0 24 24',
    width: '20',
    height: '20',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  };
  for (const name of Object.keys(attrs)) svg.setAttribute(name, attrs[name]);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', LAUNCHER_ICON_PATH);
  svg.appendChild(path);
  return svg;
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
