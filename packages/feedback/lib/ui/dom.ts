// Tiny DOM helpers shared by the UI layer. No framework, no dependencies.

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  children?: Array<Node | string>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key)) {
        node.setAttribute(key, attrs[key]);
      }
    }
  }
  if (children) {
    for (const child of children) node.append(child);
  }
  return node;
}

/**
 * The element that has focus, looked for inside shadow roots too: from outside, a
 * focused element in a shadow root shows only as its host, which cannot take focus
 * back.
 */
export function deepActiveElement(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active as HTMLElement | null;
}

/**
 * Put one of the widget's hosts at the end of the page's <body>, and keep it there: a
 * page that replaces its body (Turbo, pjax) or empties it took the host away with it.
 * `onReturn` runs once it is back, to redo what leaving the page undid (the top layer).
 * Returns what stops the watch.
 *
 * Not in <html> beside the body: React 18, hydrating a whole document (Remix, any
 * `hydrateRoot(document, …)`), found an element there it had not rendered, gave up
 * hydrating, and removed it. Nodes at the end of <body> it leaves alone.
 */
export function keepInBody(host: HTMLElement, onReturn?: () => void): () => void {
  document.body.appendChild(host);
  if (typeof MutationObserver === 'undefined') return () => {};
  let html = document.documentElement;
  let body = document.body;
  const observer = new MutationObserver(() => {
    // No body (the page is being torn down, or between two of its own steps): nothing
    // to go back to yet.
    const current = typeof document === 'undefined' ? null : document.body;
    if (!current) return;
    if (document.documentElement !== html) {
      html = document.documentElement;
      observer.observe(html, { childList: true });
    }
    if (current !== body) {
      body = current;
      observer.observe(body, { childList: true });
    }
    if (!host.isConnected) {
      current.appendChild(host);
      onReturn?.();
    }
  });
  // Their own children only, not every change on the page: a replaced <html> (React 18
  // rendering a whole document again when hydrating it failed) shows as a change to the
  // document's children, a replaced body as one to <html>'s, an emptied one to the body's.
  observer.observe(document, { childList: true });
  observer.observe(html, { childList: true });
  observer.observe(body, { childList: true });
  return () => observer.disconnect();
}

/** Inject scoped CSS into a shadow root (constructable stylesheet, with a <style> fallback). */
export function injectStyles(root: ShadowRoot, css: string): void {
  try {
    if (
      'adoptedStyleSheets' in root &&
      typeof CSSStyleSheet !== 'undefined' &&
      'replaceSync' in CSSStyleSheet.prototype
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      const target = root as ShadowRoot & { adoptedStyleSheets: CSSStyleSheet[] };
      target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
      return;
    }
  } catch {
    // Fall through to the <style> fallback.
  }
  const style = document.createElement('style');
  style.textContent = css;
  root.appendChild(style);
}
