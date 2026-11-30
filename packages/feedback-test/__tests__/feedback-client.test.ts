import { jest } from '@jest/globals';
import {
  sendReport,
  attemptTimeoutMs,
  retryAfterMs,
  FeedbackCancelled,
  FeedbackError,
  ATTEMPT_TIMEOUT_MS,
  DEFAULT_RETRY_AFTER_MS,
  MAX_RETRY_AFTER_MS,
} from '../../feedback/lib/feedback-client';
import { isAllowedEndpoint } from '../../feedback/lib/config';
import { buildReport } from '../../feedback/lib/feedback-report';
import type { Configuration } from '../../feedback/lib/config';

const config: Configuration = {
  apiKey: 'ck_test',
  endpoint: 'http://localhost:4000',
  metadata: {},
};

const report = () => buildReport(config, 'something broke');

// Minimal Response-like stubs (jsdom doesn't ship fetch/Response).
const ok = (id: string) => ({ ok: true, status: 200, json: async () => ({ id }) });
const fail = (status: number) => ({ ok: false, status, json: async () => ({}) });
const answer = (status: number, json: () => Promise<unknown>, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  json,
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('sendReport', () => {
  it('POSTs to /api/v1/feedback/report with the access token and returns the id', async () => {
    const fetchMock = jest.fn().mockResolvedValue(ok('fb_1'));
    global.fetch = fetchMock as unknown as typeof fetch;

    const outcome = await sendReport(report(), config);

    expect(outcome.id).toBe('fb_1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:4000/api/v1/feedback/report');
    expect(init.method).toBe('POST');
    expect(init.headers['x-access-token']).toBe('ck_test');
    expect(init.body).toBeInstanceOf(FormData);
  });

  it('surfaces the server-reported screenshot outcome', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 'fb_s', screenshot: 'rejected_too_large' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const outcome = await sendReport(report(), config);

    expect(outcome.id).toBe('fb_s');
    expect(outcome.screenshot).toBe('rejected_too_large');
  });

  it('retries once on a network error with the SAME reportId (idempotent replay)', async () => {
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(ok('fb_2'));
    global.fetch = fetchMock as unknown as typeof fetch;

    const outcome = await sendReport(report(), config);

    expect(outcome.id).toBe('fb_2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = fetchMock.mock.calls[0][1].body as FormData;
    const second = fetchMock.mock.calls[1][1].body as FormData;
    expect(first.get('reportId')).toBeTruthy();
    expect(second.get('reportId')).toBe(first.get('reportId'));
  });

  it('throws a transport error after two network failures', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('offline'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(sendReport(report(), config)).rejects.toBeInstanceOf(FeedbackError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces a 401 as a server error without retrying', async () => {
    const fetchMock = jest.fn().mockResolvedValue(fail(401));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(sendReport(report(), config)).rejects.toMatchObject({
      detail: { kind: 'Server', status: 401 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces a 429 as a server error, and does not send again by itself', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(answer(429, async () => ({}), { 'retry-after': '120' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(sendReport(report(), config)).rejects.toMatchObject({
      detail: { kind: 'Server', status: 429 },
      // How long the server asked to be left alone, for the reporter to wait out.
      retryAfterMs: 120_000,
    });
    // When to try again is the user's to decide: the reporter stays open.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A 429 that says nothing about when: the API's own minute.
    global.fetch = jest.fn().mockResolvedValue(fail(429)) as unknown as typeof fetch;
    await expect(sendReport(report(), config)).rejects.toMatchObject({
      retryAfterMs: DEFAULT_RETRY_AFTER_MS,
    });
  });

  it('reads how long to wait from retry-after: seconds or a date, from a second to an hour', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    expect(retryAfterMs('60', now)).toBe(60_000);
    expect(retryAfterMs(' 5 ', now)).toBe(5_000);
    expect(retryAfterMs('Mon, 30 Nov 2026 12:02:00 GMT', now)).toBe(120_000);
    // Never sooner than a second: a 0 or a date gone by would have it sent at once.
    expect(retryAfterMs('0', now)).toBe(1_000);
    expect(retryAfterMs('Mon, 30 Nov 2026 11:00:00 GMT', now)).toBe(1_000);
    // Never longer than an hour, whatever the server says.
    expect(retryAfterMs('86400', now)).toBe(MAX_RETRY_AFTER_MS);
    // Nothing usable: the API's own minute.
    expect(retryAfterMs(null, now)).toBe(DEFAULT_RETRY_AFTER_MS);
    expect(retryAfterMs('soon', now)).toBe(DEFAULT_RETRY_AFTER_MS);
    // Nor what Date.parse would take for a day in 2001.
    expect(retryAfterMs('-5', now)).toBe(DEFAULT_RETRY_AFTER_MS);
    expect(retryAfterMs('1.5', now)).toBe(DEFAULT_RETRY_AFTER_MS);
  });

  it('does not take an answer without the API\'s id for a report that arrived', async () => {
    // A proxy's page, an empty answer, and JSON that is not the API's: nothing says the
    // report was stored. Each used to close the reporter as if it had been.
    for (const [status, json] of [
      [200, async () => { throw new SyntaxError("Unexpected token '<'"); }],
      [204, async () => { throw new SyntaxError('Unexpected end of JSON input'); }],
      [200, async () => ({ ok: true })],
      [200, async () => ({ id: '' })],
      [201, async () => ({ id: 42 })],
    ] as [number, () => Promise<unknown>][]) {
      const fetchMock = jest.fn().mockResolvedValue(answer(status, json));
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(sendReport(report(), config)).rejects.toMatchObject({
        detail: { kind: 'Server', status },
      });
      // An answer came: not a reason to send again by itself.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('never tells the server the address of the page it was sent from', async () => {
    const fetchMock = jest.fn().mockResolvedValue(ok('fb_referrer'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await sendReport(report(), config);

    // Whatever the page's own policy: `unsafe-url` sent all of it, query and all.
    expect(fetchMock.mock.calls[0][1].referrerPolicy).toBe('no-referrer');
  });

  it('never follows a redirect and never sends the cookies of the page', async () => {
    const fetchMock = jest.fn().mockResolvedValue(ok('fb_3'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await sendReport(report(), config);

    const init = fetchMock.mock.calls[0][1];
    // A redirect followed would carry the access key and the screenshot with it.
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses to send over plain http, except to this machine', async () => {
    const fetchMock = jest.fn().mockResolvedValue(ok('fb_4'));
    global.fetch = fetchMock as unknown as typeof fetch;

    for (const endpoint of [
      'http://api.example.com',
      'http://192.168.1.20:4000',
      'ftp://api.example.com',
      'http://',
      // Not a path and not an address: a host without its scheme, a relative
      // folder, an address without a scheme, nothing at all.
      'api.example.com',
      'feedback-proxy',
      '//other.example/feedback',
      '',
    ]) {
      await expect(
        sendReport(report(), { ...config, endpoint }),
      ).rejects.toMatchObject({ detail: { kind: 'Transport' } });
    }
    expect(fetchMock).not.toHaveBeenCalled();

    expect(isAllowedEndpoint('https://api.catch.dev')).toBe(true);
    expect(isAllowedEndpoint('http://localhost:4000')).toBe(true);
    expect(isAllowedEndpoint('http://127.0.0.1:4000')).toBe(true);
    expect(isAllowedEndpoint('http://[::1]:4000')).toBe(true);
    expect(isAllowedEndpoint('http://app.localhost:4000')).toBe(true);
    // Names that only look local.
    expect(isAllowedEndpoint('http://localhost.example.com')).toBe(false);
    expect(isAllowedEndpoint('http://127.0.0.1.example.com')).toBe(false);
    // A path on the page's own site is judged as the address it resolves to
    // (this test page is http://localhost).
    expect(isAllowedEndpoint('/feedback-proxy')).toBe(true);
  });

  it('sends to a path on the page\'s own site, as the full address that was judged', async () => {
    const fetchMock = jest.fn().mockResolvedValue(ok('fb_proxy'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await sendReport(report(), { ...config, endpoint: '/feedback-proxy/' });

    // This test page is http://localhost. Not the path as it was given: fetch
    // resolves a path against the document's base address, see the next test.
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost/feedback-proxy/api/v1/feedback/report',
    );
  });

  it('is not moved to another site by a <base> element on the page', async () => {
    // The rule looked at the page's own address; fetch, given the bare path,
    // would have resolved it against this one. On an https page that sends the
    // access key and the screenshot to whatever host the element names.
    const base = document.createElement('base');
    base.href = 'https://files.example.test/assets/';
    document.head.appendChild(base);
    try {
      expect(new URL('/feedback-proxy', document.baseURI).origin).toBe(
        'https://files.example.test',
      );
      const fetchMock = jest.fn().mockResolvedValue(ok('fb_base'));
      global.fetch = fetchMock as unknown as typeof fetch;

      await sendReport(report(), { ...config, endpoint: '/feedback-proxy' });

      expect(fetchMock.mock.calls[0][0]).toBe(
        'http://localhost/feedback-proxy/api/v1/feedback/report',
      );
    } finally {
      base.remove();
    }
  });

  it('leaves the query and the fragment of an endpoint out of the address', async () => {
    const fetchMock = jest.fn().mockResolvedValue(ok('fb_query'));
    global.fetch = fetchMock as unknown as typeof fetch;

    await sendReport(report(), { ...config, endpoint: 'https://api.example.com/ingest/?a=1#b' });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.example.com/ingest/api/v1/feedback/report',
    );
  });

  it('allows a slow connection the time to upload a large screenshot', () => {
    const text = buildReport(config, 'no picture');
    expect(attemptTimeoutMs(text)).toBe(ATTEMPT_TIMEOUT_MS);

    // 4 MB at 16 kB a second is over four minutes. A flat minute made such a
    // report impossible to send.
    const picture = { size: 4 * 1024 * 1024 } as Blob;
    const withPicture = buildReport(config, 'with picture', picture, 'screenshot.png');
    expect(attemptTimeoutMs(withPicture)).toBe(ATTEMPT_TIMEOUT_MS + 256 * 1000);
  });

  it('keeps the id it is given, so a second Send is the same report', () => {
    const first = buildReport(config, 'first try', undefined, undefined, 'report-1');
    const second = buildReport(config, 'second try', undefined, undefined, 'report-1');
    expect(first.reportId).toBe('report-1');
    expect(second.reportId).toBe('report-1');
    expect(buildReport(config, 'another reporter').reportId).not.toBe('report-1');
  });

  // A fetch that never answers, and gives up only when its signal is aborted.
  const hangs = () =>
    jest.fn((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      });
    });

  it('stops when the user cancels, without retrying', async () => {
    const fetchMock = hangs();
    global.fetch = fetchMock as unknown as typeof fetch;
    const cancelled = new AbortController();

    const sending = sendReport(report(), config, cancelled.signal);
    cancelled.abort();

    await expect(sending).rejects.toBeInstanceOf(FeedbackCancelled);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits longer than a minute for an attempt that has a large screenshot to upload', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = hangs();
      global.fetch = fetchMock as unknown as typeof fetch;
      // 4 MB: 256 seconds of upload at the slowest speed that is waited for.
      const picture = new Blob([new Uint8Array(4 * 1024 * 1024)], { type: 'image/png' });
      const large = buildReport(config, 'with a large picture', picture, 'screenshot.png');

      const sending = sendReport(large, config);
      const outcome = expect(sending).rejects.toMatchObject({
        detail: { kind: 'Transport' },
      });
      // A flat minute gave up here, and such a report could never be sent.
      await jest.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS + 1000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // The first attempt ends at a minute plus the upload time...
      await jest.advanceTimersByTimeAsync(256 * 1000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // ...and so does the second.
      await jest.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS + 256 * 1000);
      await outcome;
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives up on an attempt that gets no answer, retries once, then fails', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = hangs();
      global.fetch = fetchMock as unknown as typeof fetch;

      const sending = sendReport(report(), config);
      const outcome = expect(sending).rejects.toMatchObject({
        detail: { kind: 'Transport' },
      });
      // It used to wait for as long as the network said nothing: for good.
      await jest.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS);
      await outcome;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
