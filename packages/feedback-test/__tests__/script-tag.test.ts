import { readFileSync } from 'node:fs';

// The script-tag build as a page runs it: the built file, in <script data-key> elements.
// Build the package first (the repo's CI does).
const IIFE = readFileSync(new URL('../../feedback/dist/feedback.iife.js', import.meta.url), 'utf8');

const launchers = () => [...document.querySelectorAll('[data-catchdev-host="launcher"]')];
/** Let the page's mutation observers and timers run. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

function addScriptTag(key: string): void {
  const script = document.createElement('script');
  script.setAttribute('data-key', key);
  script.setAttribute('data-screenshot', 'off');
  script.textContent = IIFE;
  document.body.appendChild(script);
}

describe('the script tag', () => {
  it('loaded twice, leaves the first widget in place: one launcher', () => {
    // An element of the page's own with the widget's name is found at window.CatchDev
    // too. It is not a copy of the widget, and must not keep it off.
    const namesake = document.createElement('div');
    namesake.id = 'CatchDev';
    document.body.appendChild(namesake);
    expect((window as unknown as { CatchDev?: unknown }).CatchDev).toBe(namesake);

    addScriptTag('ck_first');
    const first = (window as unknown as { CatchDev?: { presentReporter?: unknown } }).CatchDev;
    expect(typeof first?.presentReporter).toBe('function');
    expect(launchers()).toHaveLength(1);

    // A tag manager that fires twice, an app that adds the tag again.
    addScriptTag('ck_second');
    expect((window as unknown as { CatchDev?: unknown }).CatchDev).toBe(first);
    expect(launchers()).toHaveLength(1);
  });

  it('puts the launcher at the end of <body>, and back there when the page replaces or empties its body', async () => {
    const host = launchers()[0];
    // Nothing of the widget's beside <head> and <body>: React 18, hydrating the whole
    // document, gave up on an element it found there and removed it.
    expect([...document.documentElement.children].map((el) => el.tagName)).toEqual(['HEAD', 'BODY']);
    expect(host.parentElement).toBe(document.body);

    // What Turbo, pjax and the like do on every navigation.
    const next = document.createElement('body');
    next.appendChild(document.createElement('h1')).textContent = 'The next page';
    document.documentElement.replaceChild(next, document.body);
    await settled();
    expect(launchers()).toEqual([host]);
    expect(host.parentElement).toBe(next);

    // A page that empties its body.
    document.body.replaceChildren(document.createElement('main'));
    await settled();
    expect(launchers()).toEqual([host]);
    expect(host.parentElement).toBe(document.body);
  });

  it('keeps an open reporter, note and all, when the page replaces its body', async () => {
    const widget = (window as unknown as { CatchDev: { presentReporter(): void } }).CatchDev;
    widget.presentReporter();
    await settled();
    const reporter = () => document.querySelector('[data-catchdev-host="reporter"]');
    const opened = reporter()!;
    expect(opened.parentElement).toBe(document.body);
    opened.shadowRoot!.querySelector('textarea')!.value = 'half a sentence';

    document.documentElement.replaceChild(document.createElement('body'), document.body);
    await settled();
    expect(reporter()).toBe(opened);
    expect(opened.parentElement).toBe(document.body);
    expect(opened.shadowRoot!.querySelector('dialog')!.hasAttribute('open')).toBe(true);
    expect(opened.shadowRoot!.querySelector('textarea')!.value).toBe('half a sentence');

    // Closed, it stays closed: nothing puts it back.
    opened.shadowRoot!.querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.cancel"]')!.click();
    document.body.appendChild(document.createElement('p'));
    await settled();
    expect(reporter()).toBeNull();
  });

  it('puts the launcher back when the page renders a whole new <html>', async () => {
    const host = launchers()[0];
    // What React 18 does when hydrating a whole document fails: it renders the page
    // again, <html> and all, and the old body goes with the old <html>.
    const html = document.createElement('html');
    html.appendChild(document.createElement('head'));
    html.appendChild(document.createElement('body')).appendChild(document.createElement('main'));
    document.replaceChild(html, document.documentElement);
    await settled();
    expect(launchers()).toEqual([host]);
    expect(host.parentElement).toBe(document.body);
    expect(document.body.parentElement).toBe(html);

    // And keeps watching the new one.
    document.body.replaceChildren(document.createElement('main'));
    await settled();
    expect(host.parentElement).toBe(document.body);
  });

  it("gives the page traceparent() on window.CatchDev, in the page's trace", () => {
    type Widget = { traceparent(options?: { sampled?: boolean }): string };
    const widget = (window as unknown as { CatchDev: Widget }).CatchDev;
    const header = widget.traceparent();
    expect(header).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    const [, traceId] = header.split('-');
    expect(widget.traceparent({ sampled: false })).toMatch(
      new RegExp(`^00-${traceId}-[0-9a-f]{16}-00$`),
    );
    expect(
      (window as unknown as Record<symbol, unknown>)[Symbol.for('catch.dev/trace')],
    ).toEqual({ traceId, path: location.pathname });
  });
});
