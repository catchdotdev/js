import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { createRequire } from 'node:module';
import { ArgumentsHost, Logger, NotFoundException } from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import fetchMock from 'fetch-mock';
import { CatchGlobalExceptionFilter, answerFor } from '@catch.dev/nest';
import bootstrap, { SECRET_ERROR_TEXT } from './app';

const INGEST = 'https://api.catch.dev/api/v1/event';

/** The events sent to catch.dev since the last reset. */
function reported(): any[] {
  return fetchMock.callHistory
    .calls()
    .map((call) => JSON.parse(String(call.options.body)));
}

// These files run against several NestJS versions: once from this package and
// once from each nest-test-v* package beside it (see jest.config.mjs).
it('runs against the NestJS version this run names', () => {
  const { version } = createRequire(import.meta.url)('@nestjs/common/package.json');
  expect(version.split('.')[0]).toBe(String((globalThis as any).nestMajor));
});

describe('CatchGlobalExceptionFilter in a Nest app (Fastify)', () => {
  let app: NestFastifyApplication;
  // The same app without the filter: what Nest answers on its own.
  let plain: NestFastifyApplication;
  let logged: ReturnType<typeof jest.spyOn>;

  beforeAll(async () => {
    app = await bootstrap();
    plain = await bootstrap(false);
  });

  afterAll(async () => {
    await app.close();
    await plain.close();
  });

  beforeEach(() => {
    fetchMock.mockGlobal();
    fetchMock.post(INGEST, 200);
    logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    fetchMock.hardReset();
    logged.mockRestore();
  });

  // The promise the package makes: installing it changes no answer. Each route
  // is asked of the app with the filter and of the same app without it.
  it.each([
    ['/boom', 500, true],
    ['/fake-error', 500, true],
    ['/missing', 404, false],
    ['/invalid', 400, false],
    ['/thrown-string', 500, true],
    ['/users/7', 500, true],
    ['/metrics', 403, false],
    ['/export.csv', 500, true],
    ['/not-modified', 304, false],
    ['/moved', 302, false],
    ['/no-such-route', 404, false],
  ])('answers %s as Nest does (%i)', async (url, status, isReported) => {
    const expected = await plain.inject({ method: 'GET', url });
    logged.mockClear();
    const actual = await app.inject({ method: 'GET', url });

    expect(expected.statusCode).toBe(status);
    expect(actual.statusCode).toBe(expected.statusCode);
    expect(actual.payload).toBe(expected.payload);
    expect(actual.headers['content-type']).toBe(expected.headers['content-type']);
    // Reported once, or not at all: never twice.
    expect(reported()).toHaveLength(isReported ? 1 : 0);
  });

  it('never sends the text of an unexpected error to the client, and does report it', async () => {
    const response = await app.inject({ method: 'GET', url: '/boom' });

    expect(response.json()).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(response.payload).not.toContain('hunter2');
    expect(response.payload).not.toContain('ECONNREFUSED');

    // The app's own log still gets the error, as it would without the filter.
    expect(logged).toHaveBeenCalledWith(SECRET_ERROR_TEXT, expect.any(String));

    const events = reported();
    expect(events).toHaveLength(1);
    expect(events[0].message).toBe(SECRET_ERROR_TEXT);
    expect(events[0].stack).toContain('getBoom');
    expect(events[0].key).toBe('test-key');
  });

  it('answers a route that set another Content-Type with the status the app chose', async () => {
    // On Fastify an object cannot be sent under a text type: the filter threw,
    // was called again, and a 403 came out as a 500 with a report of its own.
    const forbidden = await app.inject({ method: 'GET', url: '/metrics' });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({
      statusCode: 403,
      message: 'scrapers only',
      error: 'Forbidden',
    });
    expect(reported()).toHaveLength(0);

    const failed = await app.inject({ method: 'GET', url: '/export.csv' });
    expect(failed.statusCode).toBe(500);
    expect(failed.headers['content-type']).toContain('application/json');
    expect(reported()).toHaveLength(1);
  });

  it('passes on a status below 400 thrown as an exception', async () => {
    expect((await app.inject({ method: 'GET', url: '/not-modified' })).statusCode).toBe(304);
    const moved = await app.inject({ method: 'GET', url: '/moved' });
    expect(moved.statusCode).toBe(302);
    expect(moved.json()).toEqual({ url: '/login' });
    expect(reported()).toHaveLength(0);
    expect(logged).not.toHaveBeenCalled();
  });

  it('logs what Nest logs: the unexpected, and not what the app threw on purpose', async () => {
    await app.inject({ method: 'GET', url: '/fake-error' });
    await app.inject({ method: 'GET', url: '/missing' });
    expect(logged).not.toHaveBeenCalled();

    await app.inject({ method: 'GET', url: '/thrown-string' });
    expect(logged).toHaveBeenCalledWith('not an error object');
  });

  it('ends a response that had already begun, and reports the failure', async () => {
    const response = await Promise.race([
      app.inject({ method: 'GET', url: '/late' }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);

    // null: the client was still waiting after three seconds.
    expect(response).not.toBeNull();
    expect(response!.payload).toBe('first half');
    expect(reported().map((event) => event.message)).toEqual(['failed half-way']);
  });

  it('reports the declared route, never the requested address', async () => {
    await app.inject({
      method: 'GET',
      url: '/users/12345?token=secret-token',
    });

    const events = reported();
    expect(events).toHaveLength(1);
    expect(events[0].meta.method).toBe('GET');
    expect(events[0].meta.route).toBe('/users/:id');
    const sent = JSON.stringify(events[0]);
    expect(sent).not.toContain('12345');
    expect(sent).not.toContain('secret-token');
  });
});

describe('CatchGlobalExceptionFilter on its own', () => {
  const filter = new CatchGlobalExceptionFilter('test-key');
  let logged: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    fetchMock.mockGlobal();
    fetchMock.post(INGEST, 200);
    logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    fetchMock.hardReset();
    logged.mockRestore();
  });

  function httpHost(request: unknown, response: unknown): ArgumentsHost {
    return {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
        getNext: () => undefined,
      }),
    } as unknown as ArgumentsHost;
  }

  /** As much of an Express response as the filter uses. */
  function expressResponse(headers: Record<string, string> = {}) {
    const json = jest.fn();
    const response = {
      headersSent: false,
      status: jest.fn(() => response),
      json,
      end: jest.fn(),
      getHeader: (name: string) => headers[name],
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    };
    return { response, json, headers };
  }

  it('answers through an Express response', () => {
    const { response, json } = expressResponse();
    const request = { method: 'POST', route: { path: '/orders/:id' } };

    filter.catch(new Error('boom'), httpHost(request, response));

    expect(response.status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(reported()[0].meta.route).toBe('/orders/:id');
  });

  it('labels the answer as JSON when the route had set another type (Express)', () => {
    const { response, json, headers } = expressResponse({ 'Content-Type': 'text/csv' });

    filter.catch(new NotFoundException(), httpHost({}, response));

    expect(headers['Content-Type']).toBe('application/json');
    expect(json).toHaveBeenCalledWith({ statusCode: 404, message: 'Not Found' });
  });

  it('ends a response that has already begun, without writing to it', () => {
    const { response, json } = expressResponse();
    response.headersSent = true;

    filter.catch(new Error('late failure'), httpHost({}, response));

    expect(response.status).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
    // Left open, the client waited for good.
    expect(response.end).toHaveBeenCalledTimes(1);
    expect(reported()).toHaveLength(1);
  });

  it('leaves the answer to Nest when the context is not HTTP', () => {
    // A GraphQL resolver or a microservice handler: a filter that returns
    // nothing gets Nest's own handling for that transport, logging included.
    const failure = new Error('resolver failed');
    const graphqlHost = { getType: () => 'graphql' } as unknown as ArgumentsHost;

    expect(filter.catch(failure, graphqlHost)).toBeUndefined();
    expect(reported().map((event) => event.message)).toEqual(['resolver failed']);
    expect(logged).not.toHaveBeenCalled();

    filter.catch(new NotFoundException(), graphqlHost);
    expect(reported()).toHaveLength(1);
  });

  it('recognises an HttpException from another copy of @nestjs/common', () => {
    // Same methods, different class: what `instanceof` sees when an app has
    // two copies of the package installed.
    const foreign = {
      getStatus: () => 404,
      getResponse: () => ({ statusCode: 404, message: 'Not Found' }),
    };
    expect(answerFor(foreign)).toEqual({
      status: 404,
      body: { statusCode: 404, message: 'Not Found' },
    });
    expect(answerFor(new NotFoundException()).status).toBe(404);
  });

  it("gives an error that carries its own status that status, as Nest does", () => {
    // What the body parsers throw (through the `http-errors` package).
    const tooLarge = Object.assign(new Error('request entity too large'), {
      statusCode: 413,
    });
    expect(answerFor(tooLarge)).toEqual({
      status: 413,
      body: { statusCode: 413, message: 'request entity too large' },
    });

    const { response } = expressResponse();
    filter.catch(tooLarge, httpHost({}, response));
    expect(response.status).toHaveBeenCalledWith(413);
    // Not the app's doing, so Nest logs it; not a server error, so no report.
    expect(logged).toHaveBeenCalledWith('request entity too large', expect.any(String));
    expect(reported()).toHaveLength(0);

    const upstream = Object.assign(new Error('bad gateway'), { statusCode: 502 });
    filter.catch(upstream, httpHost({}, expressResponse().response));
    expect(reported().map((event) => event.message)).toEqual(['bad gateway']);
  });

  it('falls back to 500 for a status that is not one', () => {
    const odd = { getStatus: () => 'teapot', getResponse: () => 'x' };
    expect(answerFor(odd).status).toBe(500);
  });
});
