// Entry point for the CDN <script> build. Exposes the singleton as window.CatchDev and
// auto-starts from `<script data-key="..." data-url="..." data-environment="...">`
// (plus `data-screenshot="off"` and `data-contact-field="on"`).
import { CatchDev } from './catchdev';

declare global {
  interface Window {
    CatchDev?: typeof CatchDev;
  }
}

/** Marks a page this file has run on. A symbol: no element on the page can stand in for it. */
const LOADED = Symbol.for('catch.dev/feedback');

// Loaded twice (a tag manager that fires twice, an app that adds the tag again), the
// second copy leaves the first in place: replacing it started a second widget, with a
// second launcher, and the app's settings were on the first.
if (typeof window !== 'undefined' && !alreadyOnPage()) {
  (window as unknown as Record<symbol, boolean>)[LOADED] = true;
  window.CatchDev = CatchDev;
  autoStartFromScript();
}

/**
 * Whether the widget already runs on this page. Not whatever `window.CatchDev` is: an
 * element with that id or name is found there too, and would have kept the widget off.
 */
function alreadyOnPage(): boolean {
  const page = window as unknown as Record<symbol, boolean> & {
    CatchDev?: { presentReporter?: unknown };
  };
  return page[LOADED] === true || typeof page.CatchDev?.presentReporter === 'function';
}

function autoStartFromScript(): void {
  try {
    const script = currentScript();
    if (!script) return;
    const key = script.getAttribute('data-key');
    if (!key) return;
    CatchDev.start(key, {
      endpoint: script.getAttribute('data-url') || undefined,
      environment: script.getAttribute('data-environment') || undefined,
      screenshot: script.getAttribute('data-screenshot') === 'off' ? false : undefined,
      contactField: script.getAttribute('data-contact-field') === 'on' ? true : undefined,
    });
  } catch {
    // Auto-start is best-effort; integrators can always call CatchDev.start() themselves.
  }
}

/**
 * The <script> element this file was loaded by, or null.
 *
 * `document.currentScript` can be taken over by any element named "currentScript" (an
 * `<img name="currentScript">` injected into the page is enough), and its `data-url`
 * would then send every report, screenshot included, to someone else's server. So the
 * property is read with the browser's own getter, which no element can stand in for,
 * and only a real <script> element is accepted.
 *
 * There is no fallback that searches the page for a script by its address: a script
 * element that never ran (one added as HTML) would be found just as well as the real
 * one. A page that loads this file in a way that leaves no current script (as a
 * module) calls `CatchDev.start()` itself.
 */
function currentScript(): HTMLScriptElement | null {
  const getter = Object.getOwnPropertyDescriptor(
    Document.prototype,
    'currentScript',
  )?.get;
  const current: unknown = getter ? getter.call(document) : null;
  return current instanceof HTMLScriptElement ? current : null;
}
