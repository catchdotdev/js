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
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import {
  ArgumentsHost,
  INestApplication,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import fetchMock from 'fetch-mock';
import request from 'supertest';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';
import bootstrap, {
  Platform,
  SECRET_ERROR_TEXT,
  Style,
  hookRuns,
  middlewareLoads,
} from './app';

const INGEST = 'https://api.catch.dev/api/v1/event';
const require = createRequire(import.meta.url);
const major = (version: string) => version.replace(/^[^\d]*/, '').split('.')[0];

// A filter that Nest creates itself is given no key: it comes from here, as it
// does in an app.
process.env.CATCH_API_KEY = 'test-key';

/** The events sent to catch.dev since the last reset. */
function reported(): any[] {
  return fetchMock.callHistory
    .calls()
    .map((call) => JSON.parse(String(call.options.body)));
}

/** The filter reports when the response has finished, just after the answer. */
const settled = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** The warnings a deprecated call makes Node print (and, on request, throw). */
const deprecations = (emitted: ReturnType<typeof jest.spyOn>): string[] =>
  emitted.mock.calls
    .map((call: unknown[]) => call.map(String).join(' '))
    .filter((text: string) => /Deprecat|FSTDEP/.test(text));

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

// The two ways the README gives for putting the filter into an app. In both
// the filter has the app's HTTP adapter, so the answer is Nest's own filter
// writing through Nest's own adapter, and nothing about it may differ.
const WITH_THE_ADAPTER: Array<[Platform, Style]> = [
  ['fastify', 'adapter'],
  ['fastify', 'provider'],
  ['express', 'adapter'],
  ['express', 'provider'],
];

const ROUTES = [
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
];

describe.each(WITH_THE_ADAPTER)(
  'CatchGlobalExceptionFilter in a Nest app (%s, registered as %s)',
  (platform, style) => {
    let app: INestApplication;
    // The same app without the filter: what Nest answers on its own.
    let plain: INestApplication;
    let logged: ReturnType<typeof jest.spyOn>;
    let warned: ReturnType<typeof jest.spyOn>;

    beforeAll(async () => {
      app = await bootstrap(style, platform);
      plain = await bootstrap('plain', platform);
    });

    afterAll(async () => {
      await app.close();
      await plain.close();
    });

    beforeEach(() => {
      fetchMock.mockGlobal();
      fetchMock.post(INGEST, 200);
      logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      warned = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});
    });

    afterEach(async () => {
      await settled();
      fetchMock.hardReset();
      logged.mockRestore();
      warned.mockRestore();
    });

    // The promise the package makes: installing it changes no answer. Each
    // route is asked of the app with the filter and of the same app without
    // it, and nothing is said here about what the answer should be: that is
    // Nest's to decide, and it differs between its versions.
    it.each(ROUTES)(
      'answers %s as Nest does, logs as Nest does, and reports a server error',
      (url) => sameAsNest(url),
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
      warned.mockClear();

      const actual = await ask(app, platform, url);
      await settled();

      expect(actual).toEqual(expected);
      expect(logged.mock.calls.map((call: unknown[]) => call[0])).toEqual(expectedLog);
      // Reported once when Nest's answer is a server error, and not otherwise.
      expect(reported()).toHaveLength(expected.status >= 500 ? 1 : 0);
      // Nothing deprecated was touched on the way: Node prints a warning for
      // that, and ends a process started with --throw-deprecation.
      expect(deprecations(warned)).toEqual([]);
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

    // A response that had begun before the error. NestJS 12 ends it. Before
    // that, on Fastify, Nest takes it for one that has not begun, fails to
    // answer it and leaves the client waiting; with the filter that is as it
    // is without, and there is no answer to compare.
    const nestEndsIt =
      platform === 'express' || Number((globalThis as any).nestMajor) >= 12;
    (nestEndsIt ? it : it.skip)(
      'ends a response that had already begun, as Nest does, and reports the failure',
      async () => {
        const expected = await ask(plain, platform, '/late');
        logged.mockClear();

        const actual = await ask(app, platform, '/late');
        await settled();

        expect(actual).toEqual(expected);
        expect(actual.body).toBe('first half');
        expect(reported().map((event) => event.message)).toEqual(['failed half-way']);
      },
    );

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

// A Fastify reply is still on its way a turn of the event loop after it was
// sent, when a hook takes its time (a session store, compression). A filter
// that looked then to see whether Nest had answered, found that it had not,
// and answered again: one 404 was enough to end the server.
describe.each<Style>(['adapter', 'provider', 'bare'])(
  'beside a Fastify hook that takes its time (registered as %s)',
  (style) => {
    let app: INestApplication;
    let plain: INestApplication;
    let logged: ReturnType<typeof jest.spyOn>;

    beforeAll(async () => {
      app = await bootstrap(style, 'fastify', { slowHook: true });
      plain = await bootstrap('plain', 'fastify', { slowHook: true });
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

    it.each(['/missing', '/boom', '/carries-a-status', '/users/7'])(
      'answers %s once, as Nest does',
      async (url) => {
        const expected = await ask(plain, 'fastify', url);
        const before = hookRuns.get(app)!.count;

        const actual = await ask(app, 'fastify', url);
        // A second answer, had there been one, would be on its way by now.
        await new Promise((resolve) => setTimeout(resolve, 80));

        expect({ status: actual.status, body: actual.body }).toEqual({
          status: expected.status,
          body: expected.body,
        });
        expect(hookRuns.get(app)!.count - before).toBe(1);
        expect(reported()).toHaveLength(expected.status >= 500 ? 1 : 0);
        expect(JSON.stringify(reported())).not.toContain('Cannot write headers');
      },
    );
  },
);

// `new CatchGlobalExceptionFilter(key)`, as this package's first versions had
// it: the filter has no adapter. What to answer is still decided by Nest's own
// filter, so nothing more is shown than Nest shows. How the answer is written
// is this package's doing, and is only held to the status and the body.
describe.each<Platform>(['fastify', 'express'])(
  'CatchGlobalExceptionFilter without the adapter (%s)',
  (platform) => {
    let app: INestApplication;
    let plain: INestApplication;
    let logged: ReturnType<typeof jest.spyOn>;

    beforeAll(async () => {
      app = await bootstrap('bare', platform);
      plain = await bootstrap('plain', platform);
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

    it.each(ROUTES)('answers %s with the status and the body Nest gives it', async (url) => {
      const expected = await ask(plain, platform, url);
      const expectedLog = logged.mock.calls.map((call: unknown[]) => call[0]);
      logged.mockClear();

      const actual = await ask(app, platform, url);
      await settled();

      expect(actual.status).toBe(expected.status);
      // An exception with a status below 400 is unusual, and how the adapters
      // write one (with a body or without) differs between Nest's versions.
      if (expected.status >= 400) expect(actual.body).toBe(expected.body);
      expect(logged.mock.calls.map((call: unknown[]) => call[0])).toEqual(expectedLog);
      expect(reported()).toHaveLength(expected.status >= 500 ? 1 : 0);
    });

    it('sends no more of an error than Nest itself does', async () => {
      // NestJS 11 and 12 hide the message of an error marked as not for the
      // client, and 12 does not trust a bare `statusCode`. A filter with rules
      // of its own sent these messages out.
      for (const url of ['/upstream-refused', '/file-missing', '/carries-a-status', '/carries-a-503']) {
        const withFilter = await ask(app, platform, url);
        const without = await ask(plain, platform, url);
        expect(withFilter.body).toBe(without.body);
        expect(withFilter.status).toBe(without.status);
      }
    });

    it('ends a response that had already begun, and reports the failure', async () => {
      // Left open, the client waits for good (and this test for its time limit).
      const response = await ask(app, platform, '/late');
      await settled();

      expect(response.body).toBe('first half');
      expect(reported().map((event) => event.message)).toEqual(['failed half-way']);
    });
  },
);

describe('CatchGlobalExceptionFilter on its own', () => {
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
      getArgByIndex: (index: number) => [request, response, undefined][index],
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
        getNext: () => undefined,
      }),
    } as unknown as ArgumentsHost;
  }

  /** As much of an HTTP adapter as Nest's own filter uses. */
  function adapter({ answers = true } = {}) {
    return {
      isHeadersSent: jest.fn((response: any) => response.headersSent === true),
      reply: jest.fn((response: any, _body: unknown, status: number) => {
        if (!answers) return;
        response.statusCode = status;
        response.headersSent = true;
      }),
      end: jest.fn(),
    };
  }

  /** As much of Node's response as the filter watches. */
  function nodeResponse() {
    return Object.assign(new EventEmitter(), { headersSent: false, statusCode: 200 });
  }

  const withAdapter = (http: ReturnType<typeof adapter>) =>
    new CatchGlobalExceptionFilter(http as never, { key: 'test-key' });

  it("lets Nest's own filter answer, through the adapter it was given", () => {
    const http = adapter();
    const response = nodeResponse();

    // Nothing is returned: to the versions of Nest that would answer for a
    // filter that returns an Error, this one has answered.
    expect(withAdapter(http).catch(new Error('boom'), httpHost({}, response))).toBeUndefined();

    expect(http.reply).toHaveBeenCalledTimes(1);
    expect(http.reply).toHaveBeenCalledWith(
      response,
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
  });

  it('reports when the response has finished, by the status it ended with', async () => {
    const response = nodeResponse();
    const request = { method: 'POST', route: { path: '/orders/:id' } };

    withAdapter(adapter()).catch(new Error('boom'), httpHost(request, response));
    // Not before: until then the status is not the client's yet.
    expect(reported()).toHaveLength(0);
    response.emit('finish');
    response.emit('close');

    expect(reported()).toHaveLength(1);
    expect(reported()[0].meta).toMatchObject({ method: 'POST', route: '/orders/:id' });

    // An answer below 500 is the app working: not reported, whatever was thrown.
    fetchMock.clearHistory();
    const turnedDown = nodeResponse();
    withAdapter(adapter()).catch(new NotFoundException(), httpHost({}, turnedDown));
    turnedDown.emit('finish');
    expect(reported()).toHaveLength(0);
  });

  it('goes by the status that was sent, not by what was thrown', () => {
    // Something else answered (a hook, an error handler of the platform's).
    const response = nodeResponse();
    withAdapter(adapter({ answers: false })).catch(new Error('boom'), httpHost({}, response));
    response.statusCode = 403;
    response.headersSent = true;
    response.emit('finish');
    expect(reported()).toHaveLength(0);

    const failed = nodeResponse();
    withAdapter(adapter({ answers: false })).catch(new NotFoundException(), httpHost({}, failed));
    failed.statusCode = 502;
    failed.headersSent = true;
    failed.emit('finish');
    expect(reported()).toHaveLength(1);
  });

  it('goes by the exception for a request that was dropped before any answer', () => {
    const dropped = nodeResponse();
    withAdapter(adapter({ answers: false })).catch(new Error('boom'), httpHost({}, dropped));
    dropped.emit('close');
    expect(reported().map((event) => event.message)).toEqual(['boom']);

    fetchMock.clearHistory();
    const turnedDown = nodeResponse();
    withAdapter(adapter({ answers: false })).catch(
      new NotFoundException(),
      httpHost({}, turnedDown),
    );
    turnedDown.emit('close');
    expect(reported()).toHaveLength(0);
  });

  it('ends a response that has already begun, without writing to it, and reports', () => {
    const http = adapter();
    const response = nodeResponse();
    response.headersSent = true;

    withAdapter(http).catch(new Error('late failure'), httpHost({}, response));

    expect(http.reply).not.toHaveBeenCalled();
    // Left open, the client waited for good.
    expect(http.end).toHaveBeenCalledTimes(1);
    expect(reported()).toHaveLength(1);
  });

  it('reports once for a request that comes back to it a second time', () => {
    // What happens when the first answer could not be sent.
    const filter = withAdapter(adapter({ answers: false }));
    const response = nodeResponse();
    filter.catch(new Error('first time'), httpHost({}, response));
    filter.catch(new Error('second time'), httpHost({}, response));
    response.statusCode = 500;
    response.headersSent = true;
    response.emit('finish');

    expect(reported().map((event) => event.message)).toEqual(['first time']);
  });

  it("reads the route under Fastify's current name for it, and not the deprecated one", () => {
    // Fastify warns when `routerPath` is read where `routeOptions` exists, and
    // for a request that matched no route the newer name is empty: every 404
    // printed a deprecation warning, and ended a process started with
    // --throw-deprecation.
    let readTheOldName = false;
    const unmatched = {
      method: 'GET',
      routeOptions: { url: undefined },
      get routerPath() {
        readTheOldName = true;
        return '/from-the-old-name';
      },
    };
    const response = nodeResponse();
    withAdapter(adapter({ answers: false })).catch(new Error('boom'), httpHost(unmatched, response));
    response.emit('close');

    expect(readTheOldName).toBe(false);
    expect(reported()[0].meta).toEqual(expect.not.objectContaining({ route: expect.anything() }));

    // A Fastify from before the newer name.
    fetchMock.clearHistory();
    const older = nodeResponse();
    withAdapter(adapter({ answers: false })).catch(
      new Error('boom'),
      httpHost({ method: 'GET', routerPath: '/users/:id' }, older),
    );
    older.emit('close');
    expect(reported()[0].meta.route).toBe('/users/:id');
  });

  it('leaves the answer to Nest when the context is not HTTP', () => {
    // A GraphQL resolver or a microservice handler: a filter that returns
    // nothing gets Nest's own handling for that transport, logging included.
    const filter = withAdapter(adapter());
    const failure = new Error('resolver failed');
    const graphqlHost = { getType: () => 'graphql' } as unknown as ArgumentsHost;

    expect(filter.catch(failure, graphqlHost)).toBeUndefined();
    expect(reported().map((event) => event.message)).toEqual(['resolver failed']);
    expect(logged).not.toHaveBeenCalled();

    filter.catch(new NotFoundException(), graphqlHost);
    expect(reported()).toHaveLength(1);
  });

  it('tells a client error from a server error without `instanceof`', () => {
    // Same methods, different class: what `instanceof` sees when an app has
    // two copies of @nestjs/common installed. Every 404 counted as a failure.
    const filter = withAdapter(adapter());
    const graphqlHost = { getType: () => 'graphql' } as unknown as ArgumentsHost;

    filter.catch({ getStatus: () => 404, getResponse: () => 'Not Found' }, graphqlHost);
    // An error with a status of its own, as body parsers throw.
    filter.catch(Object.assign(new Error('request entity too large'), { statusCode: 413 }), graphqlHost);
    expect(reported()).toHaveLength(0);

    // A status that is not one says nothing.
    filter.catch({ getStatus: () => 'teapot', getResponse: () => 'x' }, graphqlHost);
    filter.catch({ getStatus: () => 600, getResponse: () => 'x' }, graphqlHost);
    filter.catch({ getStatus: () => 503, getResponse: () => 'x' }, graphqlHost);
    expect(reported()).toHaveLength(3);
  });

  it('without an adapter, writes the answer Nest decided on, and says so once', () => {
    const noted = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      const filter = new CatchGlobalExceptionFilter('test-key');
      const express = () => {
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
          getHeader: () => undefined,
          setHeader: () => {},
        };
        return response;
      };

      const first = express();
      filter.catch(new Error('boom'), httpHost({}, first));
      filter.catch(new NotFoundException(), httpHost({}, express()));

      expect(first.status).toHaveBeenCalledWith(500);
      expect(first.json).toHaveBeenCalledWith({
        statusCode: 500,
        message: 'Internal server error',
      });
      expect(noted).toHaveBeenCalledTimes(1);
      expect(String(noted.mock.calls[0][0])).toContain('app.getHttpAdapter()');
    } finally {
      noted.mockRestore();
    }
  });
});
