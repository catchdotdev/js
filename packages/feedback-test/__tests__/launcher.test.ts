import { Launcher } from '../../feedback/lib/ui/launcher';

// The launcher on its own. jsdom has no popovers; where a test needs them, it gives
// HTMLElement a showPopover() of its own.

const hosts = () => [...document.querySelectorAll<HTMLElement>('[data-catchdev-host="launcher"]')];
let launcher: Launcher | undefined;

function mount(): Launcher {
  launcher = new Launcher({ onActivate: () => {}, log: () => {} });
  launcher.mount();
  return launcher;
}

afterEach(() => {
  launcher?.destroy();
  launcher = undefined;
});

describe('the launcher', () => {
  it('waits for the end of a page that is still being parsed, then goes at the end of <body>', () => {
    // A classic <script> in <head>, at the start of <body> or async runs while the page
    // is parsed. Added then, the launcher sat in the middle of the body, where React 18,
    // hydrating the whole document, found an element it had not rendered.
    Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true });
    try {
      mount();
      expect(hosts()).toHaveLength(0);
      // The rest of the page, parsed after the script.
      document.body.appendChild(document.createElement('main'));
      document.body.appendChild(document.createElement('footer'));
    } finally {
      delete (document as unknown as { readyState?: string }).readyState;
    }

    document.dispatchEvent(new Event('DOMContentLoaded'));
    expect(hosts()).toHaveLength(1);
    expect(document.body.lastElementChild).toBe(hosts()[0]);
  });

  it("puts the popover inside its shadow root, never on the host the page's CSS reaches", () => {
    const shown: Element[] = [];
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    proto.showPopover = function (this: HTMLElement) {
      shown.push(this);
    };
    try {
      mount();
      const host = hosts()[0];
      // The host: no popover (a page rule for every [popover] made it a box over the
      // page's own buttons, one for every ::backdrop dimmed the page), no size, and no
      // clicks, whatever the page's CSS makes of a <div>.
      expect(host.hasAttribute('popover')).toBe(false);
      expect(host.style.pointerEvents).toBe('none');
      // Shown whatever the page's CSS makes of an empty <div> (`div:empty { display:
      // none }`): to the page the host is one.
      expect(host.style.display).toBe('block');
      expect(host.style.width).toBe('0px');
      expect(host.style.height).toBe('0px');

      // The layer the button sits in is the popover, shown in the top layer.
      const layer = host.shadowRoot!.querySelector<HTMLElement>('.cd-layer')!;
      expect(layer.getAttribute('popover')).toBe('manual');
      expect(layer.querySelector('[data-catchdev="catchdev.launcher"]')).not.toBeNull();
      expect(shown).toEqual([layer]);
    } finally {
      delete proto.showPopover;
    }
  });

  it("hides and shows with a display of its own, never the page's", () => {
    const shown = mount();
    const host = hosts()[0];
    shown.setVisible(false);
    expect(host.style.display).toBe('none');
    // Not '': that gave the host back to the page's CSS, which may hide empty <div>s.
    shown.setVisible(true);
    expect(host.style.display).toBe('block');
  });

  it('stays in place where the browser has no popovers', () => {
    mount();
    const layer = hosts()[0].shadowRoot!.querySelector('.cd-layer')!;
    expect(layer.hasAttribute('popover')).toBe(false);
  });
});
