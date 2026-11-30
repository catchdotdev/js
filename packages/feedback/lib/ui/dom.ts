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
 * Put one of the widget's hosts on the page: in <html>, after <body>, not inside it.
 * A page that replaces its body (Turbo, pjax) took the launcher away with it, and a
 * transform on the body made `position: fixed` mean fixed to the body, which can end
 * far below the window.
 */
export function attachToPage(host: HTMLElement): void {
  (document.documentElement || document.body).appendChild(host);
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
