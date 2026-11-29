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
import {
  ArgumentsHost,
  INestApplication,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import fetchMock from 'fetch-mock';
import request from 'supertest';
import { CatchGlobalExceptionFilter, answerFor } from '@catch.dev/nest';
import bootstrap, { Platform, SECRET_ERROR_TEXT, middlewareLoads } from './app';

const INGEST = 'https://api.catch.dev/api/v1/event';
const require = createRequire(import.meta.url);
const major = (version: string) => version.replace(/^[^\d]*/, '').split('.')[0];

/** The events sent to catch.dev since the last reset. */
function reported(): any[] {
  return fetchMock.callHistory
    .calls()
    .map((call) => JSON.parse(String(call.options.body)));
}

/** The filter reports once the answer is known, a turn after the request. */
const settled = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
};

type Answered = {
  status: number;
  body: string;
  type: string | undefined;
  // Whether the length was announced, or the body sent in chunks.
  length: boolean;
};

/** One GET, however the app is served. */
async function ask(app: INestApplication, platform: Platform, url: string): Promise<Answered> {
  if (platform === 'fastify') {
    const response = await (app as any).inject({ method: 'GET', url });
    return {
      status: response.statusCode,
      body: response.payload,
      type: response.headers['content-type'],
      length: response.headers['content-length'] !== undefined,
    };
  }
  const response = await request(app.getHttpServer())
    .get(url)
    .buffer(true)
    .parse((incoming, done) => {
      let text = '';
      incoming.setEncoding('utf8');
      incoming.on('data', (chunk: string) => (text += chunk));
      incoming.on('end', () => done(null, text));
    });
  return {
    status: response.status,
    body: String(response.body ?? ''),
    type: response.headers['content-type'],
    length: response.headers['content-length'] !== undefined,
  };
}

// These files run against several NestJS versions: once from nest-test and
// once from each nest-test-v* package, which copies them (see jest.config.mjs).
describe('this run', () => {
  it('is against the NestJS version it names', () => {
    const { version } = require('@nestjs/common/package.json');
    expect(major(version)).toBe(String((globalThis as any).nestMajor));
  });

  it('has the Fastify and Express that this NestJS depends on', () => {
    // Under another major of either, a test would say nothing about an app.
    const fastify = require('@nestjs/platform-fastify/package.json').dependencies.fastify;
    expect(major(require('fastify/package.json').version)).toBe(major(fastify));
    const express = require('@nestjs/platform-express/package.json').dependencies.express;
    expect(major(require('express/package.json').version)).toBe(major(express));
  });
});

describe.each<Platform>(['fastify', 'express'])(
  'CatchGlobalExceptionFilter in a Nest app (%s)',
  (platform) => {
    let app: INestApplication;
    // The same app without the filter: what Nest answers on its own.
    let plain: INestApplication;
    let logged: ReturnType<typeof jest.spyOn>;

    beforeAll(async () => {
      app = await bootstrap(true, platform);
      plain = await bootstrap(false, platform);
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

    afterEach(async () => {
      await settled();
      fetchMock.hardReset();
      logged.mockRestore();
    });

    // The promise the package makes: installing it changes no answer. Each
    // route is asked of the app with the filter and of the same app without
    // it, and nothing is said here about what the answer should be: that is
    // Nest's to decide, and it differs between its versions.
    it.each([
      '/boom',
      '/fake-error',
      '/missing',
      '/invalid',
      '/thrown-string',
      '/users/7',
      '/metrics',
      '/export.csv',
      '/not-modified',
      '/moved',
      '/reset-content',
      '/carries-a-status',
      '/carries-a-503',
      '/upstream-refused',
      '/file-missing',
      '/too-large',
      '/with-error-code',
      '/thrown-object-200',
      '/thrown-object-422',
      '/intrinsic',
      '/no-such-route',
    ])('answers %s as Nest does, logs as Nest does, and reports a server error', (url) =>
      sameAsNest(url),
    );

    // An error thrown before the route is reached. On Fastify the filter is
    // then handed the bare Node response, not Fastify's.
    (middlewareLoads(platform) ? it : it.skip)(
      'answers an error thrown in middleware as Nest does',
      () => sameAsNest('/behind-middleware'),
    );

    async function sameAsNest(url: string) {
      const expected = await ask(plain, platform, url);
      const expectedLog = logged.mock.calls.map((call: unknown[]) => call[0]);
      logged.mockClear();

      const actual = await ask(app, platform, url);
      await settled();

      expect(actual).toEqual(expected);
      expect(logged.mock.calls.map((call: unknown[]) => call[0])).toEqual(expectedLog);
      // Reported once when Nest's answer is a server error, and not otherwise.
      expect(reported()).toHaveLength(expected.status >= 500 ? 1 : 0);
    }

    it('never sends the text of an unexpected error to the client, and does report it', async () => {
      const response = await ask(app, platform, '/boom');
      await settled();

      expect(JSON.parse(response.body)).toEqual({
        statusCode: 500,
        message: 'Internal server error',
      });
      expect(response.body).not.toContain('hunter2');

      const events = reported();
      expect(events).toHaveLength(1);
      expect(events[0].message).toBe(SECRET_ERROR_TEXT);
      expect(events[0].stack).toContain('getBoom');
      expect(events[0].key).toBe('test-key');
    });

    it('sends no more of an error than Nest itself does', async () => {
      // NestJS 11 and 12 hide the message of an error marked as not for the
      // client, and 12 does not trust a bare `statusCode`. Applying NestJS
      // 10's rule on every version sent these messages out.
      for (const url of ['/upstream-refused', '/file-missing', '/carries-a-status', '/carries-a-503']) {
        const withFilter = await ask(app, platform, url);
        const without = await ask(plain, platform, url);
        expect(withFilter.body).toBe(without.body);
      }
    });

    it('ends a response that had already begun, and reports the failure', async () => {
      const response = await Promise.race([
        ask(app, platform, '/late'),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      await settled();

      // null: the client was still waiting after three seconds.
      expect(response).not.toBeNull();
      expect(response!.body).toBe('first half');
      expect(reported().map((event) => event.message)).toEqual(['failed half-way']);
    });

    it('reports the declared route, never the requested address', async () => {
      await ask(app, platform, '/users/12345?token=secret-token');
      await settled();

      const events = reported();
      expect(events).toHaveLength(1);
      expect(events[0].meta.method).toBe('GET');
      expect(events[0].meta.route).toBe('/users/:id');
      const sent = JSON.stringify(events[0]);
      expect(sent).not.toContain('12345');
      expect(sent).not.toContain('secret-token');
    });
  },
);

describe('CatchGlobalExceptionFilter on its own', () => {
  const filter = new CatchGlobalExceptionFilter('test-key');
  let logged: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    fetchMock.mockGlobal();
    fetchMock.post(INGEST, 200);
    logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    await settled();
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
    const response = {
      headersSent: false,
      statusCode: 200,
      status: jest.fn((status: number) => {
        response.statusCode = status;
        return response;
      }),
      json: jest.fn(() => {
        response.headersSent = true;
      }),
      end: jest.fn(),
      getHeader: (name: string) => headers[name],
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    };
    return { response, headers };
  }

  it('hands the exception back, for the versions of Nest that then answer it themselves', () => {
    // NestJS 11.2 and later answer a request with their built-in filter when a
    // filter returns an Error and has not answered.
    const failure = new Error('boom');
    expect(filter.catch(failure, httpHost({}, expressResponse().response))).toBe(failure);
    expect(
      filter.catch('a thrown string', httpHost({}, expressResponse().response)),
    ).toBeInstanceOf(Error);
  });

  it('answers a turn later when nobody else has, as NestJS 10 would', async () => {
    const { response } = expressResponse();
    const request = { method: 'POST', route: { path: '/orders/:id' } };

    filter.catch(new Error('boom'), httpHost(request, response));
    // Not at once: a Nest that answers for itself does so first.
    expect(response.status).not.toHaveBeenCalled();
    await settled();

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(reported()[0].meta.route).toBe('/orders/:id');
  });

  it('leaves alone a request that was answered in the meantime, and reports by that answer', async () => {
    const { response } = expressResponse();

    filter.catch(new Error('boom'), httpHost({}, response));
    // What a Nest that answers for itself does, before the next turn.
    response.statusCode = 502;
    response.headersSent = true;
    await settled();

    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
    expect(reported()).toHaveLength(1);

    // An answer below 500 is the app working: not reported, whatever was thrown.
    fetchMock.clearHistory();
    const second = expressResponse().response;
    filter.catch(new Error('turned down'), httpHost({}, second));
    second.statusCode = 403;
    second.headersSent = true;
    await settled();
    expect(reported()).toHaveLength(0);
  });

  it('labels the answer as JSON when the route had set another type (Express)', async () => {
    const { response, headers } = expressResponse({ 'Content-Type': 'text/csv' });

    filter.catch(new NotFoundException(), httpHost({}, response));
    await settled();

    expect(headers['Content-Type']).toBe('application/json');
    expect(response.json).toHaveBeenCalledWith({ statusCode: 404, message: 'Not Found' });
    expect(reported()).toHaveLength(0);
  });

  it('ends a response that has already begun, without writing to it', async () => {
    const { response } = expressResponse();
    response.headersSent = true;

    expect(filter.catch(new Error('late failure'), httpHost({}, response))).toBeUndefined();
    await settled();

    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
    // Left open, the client waited for good.
    expect(response.end).toHaveBeenCalledTimes(1);
    expect(reported()).toHaveLength(1);
  });

  it('reports once for a request that comes back to it a second time', async () => {
    // What happens when the first answer could not be sent.
    const { response } = expressResponse();
    filter.catch(new Error('first time'), httpHost({}, response));
    filter.catch(new Error('second time'), httpHost({}, response));
    await settled();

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

  it('falls back to 500 for a status that is not one', () => {
    expect(answerFor({ getStatus: () => 'teapot', getResponse: () => 'x' }).status).toBe(500);
    expect(answerFor({ getStatus: () => 600, getResponse: () => 'x' }).status).toBe(500);
  });
});
