import type { LogFn } from '../logger';
import { A11Y } from './accessibility';
import { h, injectStyles, keepInBody } from './dom';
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
 *
 * The host sits at the end of <body>. Inside its shadow root the button is in a layer
 * that, where the browser has popovers, goes in the top layer, as the reporter's dialog
 * does: a transform on the page's body otherwise makes `position: fixed` mean fixed to
 * the body, which on a long page is far below the window. The popover is that inner
 * layer, never the host: the page's CSS reaches the host (a rule for every [popover]
 * made it a box over the page's own buttons, one for every ::backdrop dimmed the page),
 * and does not reach into the shadow root.
 */
export class Launcher {
  private readonly opts: LauncherOptions;
  private host?: HTMLElement;
  private layer?: HTMLElement;
  private visible = true;
  private stopKeeping?: () => void;

  constructor(opts: LauncherOptions) {
    this.opts = opts;
  }

  mount(): void {
    if (this.host || typeof document === 'undefined') return;

    // A <script> that runs while the page is still being parsed (in <head>, at the start
    // of <body>, async) waits for the end of it: added then, the launcher would sit in
    // the middle of the body, where React 18, hydrating the whole document, finds an
    // element it did not render, renders the page again, and drops it. At the end of the
    // body it is also last in the Tab order.
    if (document.readyState === 'loading' || !document.body) {
      document.addEventListener('DOMContentLoaded', () => this.mount(), { once: true });
      return;
    }

    const host = document.createElement('div');
    host.setAttribute('data-catchdev-host', 'launcher');
    // Out of the page's flow and never in its way, whatever the page's CSS makes of a
    // <div> (a size, a margin): only the button inside takes clicks. Its display is set
    // too, in applyVisibility().
    host.style.position = 'fixed';
    host.style.inset = 'auto 0 0 auto';
    host.style.width = '0';
    host.style.height = '0';
    host.style.margin = '0';
    host.style.padding = '0';
    host.style.border = '0';
    host.style.zIndex = '2147483646';
    host.style.pointerEvents = 'none';
    const shadow = host.attachShadow({ mode: 'open' });
    injectStyles(shadow, LAUNCHER_STYLES);
    const layer = h('div', { class: 'cd-layer' });
    if (typeof (layer as PopoverElement).showPopover === 'function') {
      layer.setAttribute('popover', 'manual');
    }

    const button = h('button', {
      class: 'cd-launcher',
      type: 'button',
      'data-catchdev': A11Y.launcher,
      'aria-label': 'Send feedback',
    });
    button.appendChild(launcherIcon());
    button.addEventListener('click', () => this.opts.onActivate());
    layer.appendChild(button);
    shadow.appendChild(layer);

    this.host = host;
    this.layer = layer;
    // Apply the current preference — covers the deferred path where setVisible() ran
    // before the host existed. Before it is on the page, so it is never drawn without.
    this.applyVisibility();
    this.stopKeeping = keepInBody(host, () => this.raise());
    this.raise();

    if (this.opts.shortcut) this.installShortcut(this.opts.shortcut);
  }

  /** Toggle whether the launcher is shown at all. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.applyVisibility();
  }

  /** Into the top layer, where the browser has popovers; elsewhere it stays in place. */
  private raise(): void {
    const layer = this.layer as PopoverElement | undefined;
    if (!layer || typeof layer.showPopover !== 'function' || !layer.isConnected) return;
    if (isPopoverOpen(layer)) return;
    try {
      layer.showPopover();
    } catch {
      // Not shown as a popover: in place it is, as a popover that is not open it would
      // be hidden.
      layer.removeAttribute('popover');
    }
  }

  private applyVisibility(): void {
    // 'block', never '': the host's only content is a shadow root, so to the page it is
    // an empty <div>, and a rule like `div:empty { display: none }` hid it (not drawn,
    // skipped by Tab, impossible to open). An inline display beats the page's rules.
    if (this.host) this.host.style.display = this.visible ? 'block' : 'none';
  }

  /** Temporarily hide during screen capture (without changing the visible preference). */
  hideForCapture(): void {
    if (this.host) this.host.style.visibility = 'hidden';
  }

  show(): void {
    if (this.host) this.host.style.visibility = 'visible';
  }

  destroy(): void {
    this.stopKeeping?.();
    this.host?.remove();
    this.host = undefined;
    this.layer = undefined;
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

type PopoverElement = HTMLElement & { showPopover?: () => void };

function isPopoverOpen(element: Element): boolean {
  try {
    return element.matches(':popover-open');
  } catch {
    // A browser that does not know the selector has no popovers open.
    return false;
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
