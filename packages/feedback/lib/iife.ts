// Entry point for the CDN <script> build. Exposes the singleton as window.CatchDev and
// auto-starts from `<script data-key="..." data-url="..." data-environment="...">`.
import { CatchDev } from './catchdev';

declare global {
  interface Window {
    CatchDev?: typeof CatchDev;
  }
}

if (typeof window !== 'undefined') {
  window.CatchDev = CatchDev;
  autoStartFromScript();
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
    });
  } catch {
    // Auto-start is best-effort; integrators can always call CatchDev.start() themselves.
  }
}

function currentScript(): HTMLScriptElement | null {
  const current = document.currentScript as HTMLScriptElement | null;
  if (current) return current;
  // Fallback when currentScript is unavailable (e.g. async/module loading).
  const scripts = Array.from(document.getElementsByTagName('script'));
  return (
    scripts.find((s) => /feedback\.iife\.js|catchdev-feedback/.test(s.src)) ?? null
  );
}
