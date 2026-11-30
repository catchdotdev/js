import { readFileSync } from 'node:fs';

// The script-tag build as a page runs it: the built file, in <script data-key> elements.
// Build the package first (the repo's CI does).
const IIFE = readFileSync(new URL('../../feedback/dist/feedback.iife.js', import.meta.url), 'utf8');

const launchers = () => document.querySelectorAll('[data-catchdev-host="launcher"]');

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

  it('puts the launcher beside the body, where a page that replaces its body leaves it alone', () => {
    const host = launchers()[0];
    // In <html>, after <body>: last in the Tab order, and clear of a transform on the body.
    expect(host.parentElement).toBe(document.documentElement);
    expect(host.previousElementSibling).toBe(document.body);

    // What Turbo, pjax and the like do on every navigation.
    const next = document.createElement('body');
    next.appendChild(document.createElement('h1')).textContent = 'The next page';
    document.documentElement.replaceChild(next, document.body);
    expect(launchers()).toHaveLength(1);
    document.body = document.createElement('body');
    expect(launchers()).toHaveLength(1);

    // Taken away by the page's own code: put back when the app starts the widget
    // again, or shows the launcher.
    const widget = (window as unknown as { CatchDev: { start(key: string): void; isLauncherEnabled: boolean } })
      .CatchDev;
    host.remove();
    widget.start('ck_first');
    expect(launchers()).toHaveLength(1);
    launchers()[0].remove();
    widget.isLauncherEnabled = true;
    expect(launchers()).toHaveLength(1);
  });
});
