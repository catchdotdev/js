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
