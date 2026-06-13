import { jest } from '@jest/globals';
import { sendReport, FeedbackError } from '../../feedback/lib/feedback-client';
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
});
