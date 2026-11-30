import { jest } from '@jest/globals';
import {
  Reporter,
  RATE_LIMITED,
  SENT_MS,
  type ReporterOptions,
  type SendResult,
} from '../../feedback/lib/ui/reporter';

// The reporter on its own, with a stand-in for sending. jsdom has no showModal(), so
// here the dialog is shown in place; the browser tests see it in the top layer.

const HOST = '[data-catchdev-host="reporter"]';
const root = () => document.querySelector(HOST)?.shadowRoot ?? null;
const control = <T extends HTMLElement = HTMLElement>(id: string) =>
  root()?.querySelector<T>(`[data-catchdev="catchdev.reporter.${id}"]`) ?? null;
const isOpen = () => document.querySelector(HOST) !== null;

let open: Reporter[] = [];

/** Open a reporter whose sends are answered by `answer`, in order. */
function present(answers: Array<SendResult | Promise<SendResult>> = [], more: Partial<ReporterOptions> = {}) {
  const sends: { message: string; contactEmail?: string }[] = [];
  const reporter = new Reporter({
    screenshot: null,
    captureAttempted: false,
    submit: async (message, _image, _filename, _cancelled, contactEmail) => {
      sends.push({ message, contactEmail });
      return (await answers.shift()) ?? { ok: true, id: 'fb_ok' };
    },
    onClose: () => {},
    log: () => {},
    ...more,
  });
  reporter.present();
  open.push(reporter);
  return { reporter, sends };
}

/** Write a note and click Send, then let the send come back. */
async function send(note: string): Promise<void> {
  control<HTMLTextAreaElement>('message')!.value = note;
  control<HTMLButtonElement>('send')!.click();
  await jest.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  for (const reporter of open) reporter.dismiss();
  open = [];
  jest.useRealTimers();
});

describe('the reporter', () => {
  it('says "Report sent" once the report has arrived, then closes by itself', async () => {
    const { sends } = present();
    await send('The picks page froze');

    const sent = control('success');
    expect(sent?.getAttribute('role')).toBe('status');
    expect(sent?.textContent).toContain('Report sent');
    expect(sent?.textContent).toContain('Thanks for helping make this better.');
    // Nothing is left to send it with again, and the keyboard is on Done.
    expect(control('send')).toBeNull();
    expect(control('message')).toBeNull();
    expect(root()!.activeElement).toBe(control('success.done'));

    await jest.advanceTimersByTimeAsync(SENT_MS - 1);
    expect(isOpen()).toBe(true);
    await jest.advanceTimersByTimeAsync(1);
    expect(isOpen()).toBe(false);
    expect(sends).toHaveLength(1);
  });

  it('closes at once with Done', async () => {
    present();
    await send('Thanks');
    control<HTMLButtonElement>('success.done')!.click();
    expect(isOpen()).toBe(false);
  });

  it('after a 429, tells the user to try again in a moment and keeps Send disabled until the pause is over', async () => {
    const { sends } = present([
      { ok: false, error: { kind: 'Server', status: 429 }, retryAfterMs: 30_000 },
    ]);
    await send('Busy server');

    expect(control('error')!.textContent).toBe(RATE_LIMITED);
    expect(control('error')!.classList.contains('cd-visible')).toBe(true);
    const sendButton = control<HTMLButtonElement>('send')!;
    expect(sendButton.disabled).toBe(true);
    expect(sendButton.textContent).toBe('Send');
    // The note can still be changed meanwhile.
    expect(control<HTMLTextAreaElement>('message')!.disabled).toBe(false);

    // Clicked again straight away (49 ms later, it used to go out): nothing is sent.
    sendButton.click();
    await jest.advanceTimersByTimeAsync(29_999);
    expect(sends).toHaveLength(1);
    expect(sendButton.disabled).toBe(true);

    await jest.advanceTimersByTimeAsync(1);
    expect(sendButton.disabled).toBe(false);
    expect(control('error')!.classList.contains('cd-visible')).toBe(false);
    // And nothing went out by itself.
    expect(sends).toHaveLength(1);

    sendButton.click();
    await jest.advanceTimersByTimeAsync(0);
    expect(sends).toHaveLength(2);
    expect(control('success')).not.toBeNull();
  });

  it('asks before the page is left while a report is on its way, and not otherwise', async () => {
    let arrive: (result: SendResult) => void = () => {};
    present([new Promise<SendResult>((resolve) => (arrive = resolve))]);
    const leaving = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(leaving()).toBe(false);
    await send('Sent from a train');
    expect(control<HTMLButtonElement>('send')!.textContent).toBe('Sending…');
    // Closing the tab now would lose it: the browser asks first.
    expect(leaving()).toBe(true);

    arrive({ ok: true, id: 'fb_train' });
    await jest.advanceTimersByTimeAsync(0);
    expect(leaving()).toBe(false);
  });

  it('stops asking when the user closes it while sending', async () => {
    present([new Promise<SendResult>(() => {})]);
    await send('Never mind');
    control<HTMLButtonElement>('cancel')!.click();

    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('a click beside the dialog does not throw away what the user wrote', async () => {
    const clickBeside = () =>
      root()!
        .querySelector('.cd-backdrop')!
        .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }));

    // Nothing written: a click beside it closes it.
    present();
    clickBeside();
    expect(isOpen()).toBe(false);

    // A note: it stays, note and all. Cancel is how it is thrown away.
    present();
    control<HTMLTextAreaElement>('message')!.value = 'a long, careful description of the bug';
    clickBeside();
    expect(isOpen()).toBe(true);
    expect(control<HTMLTextAreaElement>('message')!.value).toBe(
      'a long, careful description of the bug',
    );
    control<HTMLButtonElement>('cancel')!.click();
    expect(isOpen()).toBe(false);

    // An address alone counts too.
    present([], { contactField: true });
    control<HTMLInputElement>('contact')!.value = 'me@example.test';
    clickBeside();
    expect(isOpen()).toBe(true);
  });

  it('keeps Escape to itself: the page does not hear it', () => {
    const heard: string[] = [];
    const onWindow = (e: KeyboardEvent) => heard.push(`window ${e.key}`);
    const onDocument = (e: KeyboardEvent) => heard.push(`document ${e.key}`);
    window.addEventListener('keydown', onWindow);
    document.addEventListener('keydown', onDocument);
    try {
      present();
      control('message')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }),
      );
      expect(isOpen()).toBe(false);
      // A page that closes its own dialog or menu on Escape did so behind the reporter.
      expect(heard).toEqual([]);

      // Once the reporter has closed, Escape is the page's again.
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(heard).toEqual(['document Escape', 'window Escape']);
    } finally {
      window.removeEventListener('keydown', onWindow);
      document.removeEventListener('keydown', onDocument);
    }
  });

  it("keeps what is typed in it from the page's own keyboard shortcuts", () => {
    const heard: string[] = [];
    const shortcut = (e: Event) => heard.push(`${e.type} ${(e as KeyboardEvent).key}`);
    const types = ['keydown', 'keypress', 'keyup'];
    for (const type of types) {
      document.addEventListener(type, shortcut);
      window.addEventListener(type, shortcut);
    }
    try {
      present();
      // What a video player's shortcuts took: "f" for full screen, the space bar.
      const note = control<HTMLTextAreaElement>('message')!;
      for (const key of ['f', ' ', 'k']) {
        for (const type of types) {
          note.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, composed: true }));
        }
      }
      expect(heard).toEqual([]);

      // Its own keys still work: Tab from the last control comes round to the first...
      control<HTMLButtonElement>('send')!.focus();
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true });
      control('send')!.dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(true);
      expect(root()!.activeElement).toBe(note);
      // ...and Escape closes it.
      note.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
      expect(isOpen()).toBe(false);
      expect(heard).toEqual([]);
    } finally {
      for (const type of types) {
        document.removeEventListener(type, shortcut);
        window.removeEventListener(type, shortcut);
      }
    }
  });

  it('says nothing about a missing screenshot where the browser was not asked for one', () => {
    // A phone, or a page that is not a secure context: no screen to share.
    present([], { captureAttempted: false });
    expect(root()!.textContent).not.toContain("Couldn't capture a screenshot");
    open.pop()!.dismiss();

    // Asked, and refused or failed: the user is told the note still goes.
    present([], { captureAttempted: true });
    expect(root()!.textContent).toContain(
      "Couldn't capture a screenshot — your note will still be sent.",
    );
  });

  it("is shown with a display of its own, whatever the page's CSS makes of an empty <div>", () => {
    present();
    // A modal dialog in a host the page hid (`div:empty { display: none }`) was never
    // drawn, and the page behind it stopped answering.
    expect((document.querySelector(HOST) as HTMLElement).style.display).toBe('block');
  });

  it('opens as a modal dialog where the browser has them, and closes it again', () => {
    const shown: string[] = [];
    const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
    proto.showModal = function (this: HTMLDialogElement) {
      shown.push('showModal');
      this.setAttribute('open', '');
    };
    proto.close = function (this: HTMLDialogElement) {
      shown.push('close');
      this.removeAttribute('open');
    };
    try {
      const { reporter } = present();
      const dialog = root()!.querySelector('dialog')!;
      expect(dialog.getAttribute('aria-label')).toBe('Report a problem');
      expect(shown).toEqual(['showModal']);
      // And the keyboard is in the note, not on the first button of the dialog.
      expect(root()!.activeElement).toBe(control('message'));
      reporter.dismiss();
      expect(shown).toEqual(['showModal', 'close']);
    } finally {
      delete proto.showModal;
      delete proto.close;
    }
  });
});
