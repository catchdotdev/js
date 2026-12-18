import { jest } from '@jest/globals';
import { CatchDev } from '../../feedback/lib/catchdev';

// The object an app talks to. It is one object for the page, so these tests
// run in the order an app would call it: nothing, then start().

const REPORTER = '[data-catchdev-host="reporter"]';
const LAUNCHER = '[data-catchdev-host="launcher"]';

/** Let what was started finish: the reporter opens, and a report is sent, a few turns later. */
const settled = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('CatchDev', () => {
  it('asked for the reporter before start(), opens nothing and tells the app why', async () => {
    const heard: unknown[] = [];
    CatchDev.onFeedbackSent = (result) => heard.push(result);

    CatchDev.presentReporter();
    await settled();

    expect(heard).toEqual([{ ok: false, error: { kind: 'NotStarted' } }]);
    expect(document.querySelector(REPORTER)).toBeNull();
    expect(document.querySelector(LAUNCHER)).toBeNull();
  });

  it('says once, out loud, that an endpoint over plain http will not be sent to', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    CatchDev.start('ck_test', { endpoint: 'http://api.example.com', launcher: false });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('must use https');
    // The key is not part of what is printed.
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ck_test');

    // Nothing is said about the endpoints reports can go to.
    warn.mockClear();
    for (const endpoint of ['https://api.example.com', 'http://localhost:4000', '/feedback-proxy']) {
      CatchDev.start('ck_test', { endpoint });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes everything in one object, key included, and sends with it', async () => {
    const heard: unknown[] = [];
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'fb_object' }) } as Response);
    global.fetch = fetchMock as unknown as typeof fetch;

    CatchDev.start({
      apiKey: 'ck_object',
      endpoint: 'http://localhost:4000',
      environment: 'staging',
      launcher: false,
      onFeedbackSent: (result) => heard.push(result),
    });
    // `launcher: false`: mounted, and not shown.
    expect(CatchDev.isLauncherEnabled).toBe(false);
    expect((document.querySelector(LAUNCHER) as HTMLElement).style.display).toBe('none');

    CatchDev.presentReporter();
    await settled();
    const reporter = document.querySelector(REPORTER)!.shadowRoot!;
    reporter.querySelector('textarea')!.value = 'sent by an app that started with one object';
    reporter
      .querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.send"]')!
      .click();
    await settled();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [address, options] = fetchMock.mock.calls[0];
    expect(address).toBe('http://localhost:4000/api/v1/feedback/report');
    expect((options!.headers as Record<string, string>)['x-access-token']).toBe('ck_object');
    expect((options!.body as FormData).get('environment')).toBe('staging');
    expect(heard).toEqual([{ ok: true, id: 'fb_object' }]);
    // Sent: the reporter says so, and closes (at once with Done).
    const sent = reporter.querySelector('[data-catchdev="catchdev.reporter.success"]');
    expect(sent?.textContent).toContain('Report sent');
    reporter
      .querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.success.done"]')!
      .click();
    expect(document.querySelector(REPORTER)).toBeNull();
  });

  it('explains itself in the console with debug logging on, and says nothing with it off', async () => {
    const print = jest.spyOn(console, 'log').mockImplementation(() => {});

    // This test page cannot share its screen (it is not a secure context).
    CatchDev.presentReporter();
    await settled();
    expect(print).not.toHaveBeenCalled();
    document
      .querySelector(REPORTER)!
      .shadowRoot!.querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.cancel"]')!
      .click();

    CatchDev.isDebugLoggingEnabled = true;
    expect(CatchDev.isDebugLoggingEnabled).toBe(true);
    CatchDev.presentReporter();
    await settled();
    expect(print).toHaveBeenCalledTimes(1);
    expect(print.mock.calls[0][0]).toBe('[CatchDev]');
    expect(String(print.mock.calls[0][1])).toContain('screenshot capture unavailable');
    CatchDev.isDebugLoggingEnabled = false;
  });

  it('on a page that cannot share its screen, says nothing about a missing screenshot', async () => {
    // This test page is not a secure context, as a phone's browser has no screen
    // sharing: the browser is never asked, so nothing is missing.
    CatchDev.presentReporter();
    await settled();
    const reporter = document.querySelector(REPORTER)!.shadowRoot!;
    expect(reporter.querySelector('[data-catchdev="catchdev.reporter.message"]')).not.toBeNull();
    expect(reporter.textContent).not.toContain("Couldn't capture a screenshot");
    reporter.querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.cancel"]')!.click();
  });

  it("sends the page's trace from when the reporter opened, the one the app's requests carry", async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'fb_traced' }) } as Response);
    global.fetch = fetchMock as unknown as typeof fetch;
    history.pushState({}, '', '/orders/42');
    // What the app sent its own requests with on that page.
    const [, traceId] = CatchDev.traceparent().split('-');
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);

    CatchDev.presentReporter();
    await settled();
    // The app moves on before the person sends: the report keeps the page it was opened on.
    history.pushState({}, '', '/checkout');
    const reporter = document.querySelector(REPORTER)!.shadowRoot!;
    reporter.querySelector('textarea')!.value = 'the total on the order page is wrong';
    reporter.querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.send"]')!.click();
    await settled();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1]!.body as FormData).get('traceId')).toBe(traceId);
    expect(CatchDev.traceparent().split('-')[1]).not.toBe(traceId);
    reporter
      .querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.success.done"]')!
      .click();
    history.pushState({}, '', '/');
  });

  it('opens the reporter at once on a new path from a crypto that fills nothing', async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'fb_zeros' }) } as Response);
    global.fetch = fetchMock as unknown as typeof fetch;
    history.pushState({}, '', '/orders/43');
    // A test's stand-in for crypto that fills nothing, as a bare jest.fn() does. It
    // gives up after a thousand calls, so that a version that draws until it gets
    // something else fails here, and doesn't hang.
    let calls = 0;
    const getRandomValues = (array: Uint8Array) => {
      if (++calls > 1000) throw new Error('asked too often');
      return array;
    };
    const own = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues }, configurable: true });
    try {
      CatchDev.presentReporter();
    } finally {
      if (own) Object.defineProperty(globalThis, 'crypto', own);
      else delete (globalThis as { crypto?: unknown }).crypto;
    }
    expect(calls).toBeLessThanOrEqual(3);

    await settled();
    const reporter = document.querySelector(REPORTER)!.shadowRoot!;
    reporter.querySelector('textarea')!.value = 'the order page is blank';
    reporter.querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.send"]')!.click();
    await settled();
    const sent = (fetchMock.mock.calls[0][1]!.body as FormData).get('traceId');
    expect(sent).toMatch(/^[0-9a-f]{32}$/);
    expect(sent).not.toMatch(/^0+$/);
    reporter
      .querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.success.done"]')!
      .click();
    history.pushState({}, '', '/');
  });

  // Last: it moves the clock on.
  it('waits out a 429 in the next reporter too, without asking the server again', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          headers: { get: (name: string) => (name === 'retry-after' ? '60' : null) },
          json: async () => ({}),
        } as Response)
        .mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'fb_later' }) } as Response);
      global.fetch = fetchMock as unknown as typeof fetch;
      const heard: unknown[] = [];
      CatchDev.onFeedbackSent = (result) => heard.push(result);
      const reporter = () => document.querySelector(REPORTER)!.shadowRoot!;
      const sendFromANewReporter = async (note: string) => {
        CatchDev.presentReporter();
        await jest.advanceTimersByTimeAsync(0);
        reporter().querySelector('textarea')!.value = note;
        reporter().querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.send"]')!.click();
        await jest.advanceTimersByTimeAsync(0);
      };
      const error = () => reporter().querySelector('[data-catchdev="catchdev.reporter.error"]')!.textContent;

      await sendFromANewReporter('First try');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(error()).toBe('Too many reports were sent just now. Please try again in a moment.');
      reporter().querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.cancel"]')!.click();

      // Closed and opened again within the minute: refused here, not at the server.
      await jest.advanceTimersByTimeAsync(20_000);
      await sendFromANewReporter('Second try');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(error()).toBe('Too many reports were sent just now. Please try again in a moment.');
      const sendButton = reporter().querySelector<HTMLButtonElement>(
        '[data-catchdev="catchdev.reporter.send"]',
      )!;
      // For what is left of the minute.
      expect(sendButton.disabled).toBe(true);
      await jest.advanceTimersByTimeAsync(40_000);
      expect(sendButton.disabled).toBe(false);

      sendButton.click();
      await jest.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(heard).toEqual([
        { ok: false, error: { kind: 'Server', status: 429 } },
        // Not the server's answer: no request left. What is left of the pause.
        { ok: false, error: { kind: 'RateLimited', retryAfterMs: 40_000 } },
        { ok: true, id: 'fb_later' },
      ]);
      reporter()
        .querySelector<HTMLButtonElement>('[data-catchdev="catchdev.reporter.success.done"]')!
        .click();
    } finally {
      jest.useRealTimers();
    }
  });
});
