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
    // Sent: the reporter has closed.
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
});
