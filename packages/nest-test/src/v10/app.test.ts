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
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import {
  ArgumentsHost,
  Catch,
  INestApplication,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import fetchMock from 'fetch-mock';
import request from 'supertest';
import { CatchGlobalExceptionFilter, reportException } from '@catch.dev/nest';
import bootstrap, {
  Answer,
  Own,
  PATTERNS,
  Platform,
  RpcSetUp,
  SECRET_ERROR_TEXT,
  Style,
  bootstrapRpc,
  hookRuns,
  middlewareLoads,
} from './app';

const INGEST = 'https://api.catch.dev/api/v1/event';
const require = createRequire(import.meta.url);
const major = (version: string) => version.replace(/^[^\d]*/, '').split('.')[0];

// A filter that Nest creates itself is given no key: it comes from here, as it
// does in an app.
process.env.CATCH_API_KEY = 'test-key';

// The tracker sends at most 120 events a minute, and these tests report more
// than that between them: past the limit, a test that expects a report gets
// none. So each test runs in a minute of its own, as the tracker's clock has it.
const clock = Date.now.bind(Date);
let minute = 0;
beforeEach(() => {
  minute += 1;
  const ahead = minute * 61 * 1000;
  jest.spyOn(Date, 'now').mockImplementation(() => clock() + ahead);
});
afterEach(() => {
  (Date.now as unknown as { mockRestore?: () => void }).mockRestore?.();
});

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
async function ask(
  app: INestApplication,
  platform: Platform,
  url: string,
  headers: Record<string, string> = {},
): Promise<Answered> {
  if (platform === 'fastify') {
    const response = await (app as any).inject({ method: 'GET', url, headers });
    return {
      status: response.statusCode,
      body: response.payload,
      type: response.headers['content-type'],
      length: response.headers['content-length'] !== undefined,
    };
  }
  // Listening on this machine's own address, and not left to supertest, which
  // takes a port on every address for each request: where some other program
  // holds that port on 127.0.0.1, the request goes to it instead.
  const server = app.getHttpServer();
  if (!server.listening) {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }
  const response = await request(server)
    .get(url)
    .set(headers)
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
  ['fastify', 'app'],
  ['fastify', 'provider'],
  ['express', 'app'],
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

    it("says nothing in the app's log when the app starts", async () => {
      // NestJS 12 warns about a class it creates whose constructor declares
      // parameters it has no way to fill. This filter's did: a warning in
      // every app's log, at every start.
      const noted = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      try {
        const started = await bootstrap(style, platform);
        await started.close();
        expect(noted.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual([]);
        expect(logged).not.toHaveBeenCalled();
        expect(CatchGlobalExceptionFilter.length).toBe(0);
      } finally {
        noted.mockRestore();
      }
    });

    it("answers through the app's own HTTP adapter", async () => {
      // And not through this package's stand-in for one, which writes most
      // answers the same way: nothing else here would tell the two apart.
      const replied = jest.spyOn(app.getHttpAdapter(), 'reply');
      try {
        await ask(app, platform, '/boom');
        await ask(app, platform, '/missing');
        expect(replied).toHaveBeenCalledTimes(2);
      } finally {
        replied.mockRestore();
      }
    });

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

    const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
    const SPAN = '00f067aa0ba902b7';

    it("reports the error as part of the caller's trace when the request names one", async () => {
      await ask(app, platform, '/boom', { traceparent: `00-${TRACE}-${SPAN}-01` });
      await settled();

      const events = reported();
      expect(events).toHaveLength(1);
      expect(events[0].traceId).toBe(TRACE);
      expect(events[0].spanId).toBe(SPAN);
      // As the event's own fields, never as meta.
      expect(events[0].meta.traceparent).toBeUndefined();
    });

    it('reports the error with no trace when the request names none, or not one valid one', async () => {
      await ask(app, platform, '/boom');
      await ask(app, platform, '/boom', { traceparent: `00-${TRACE}-${'0'.repeat(16)}-01` });
      await settled();

      const events = reported();
      expect(events).toHaveLength(2);
      for (const event of events) {
        expect('traceId' in event).toBe(false);
        expect('spanId' in event).toBe(false);
        expect(JSON.stringify(event)).not.toContain(TRACE);
      }
    });
  },
);

// A Fastify reply is still on its way a turn of the event loop after it was
// sent, when a hook takes its time (a session store, compression). A filter
// that looked then to see whether Nest had answered, found that it had not,
// and answered again: one 404 was enough to end the server.
describe.each<Style>(['app', 'adapter', 'provider', 'bare'])(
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

// Nest gives an exception to one filter: of the global ones, the last
// registered that catches it. A filter that catches everything and is
// registered after the app's own is that one every time. The app's filters
// never ran: the 402 it answers for a declined payment became Nest's 500.
//
// Each arrangement is an app with filters of its own, with this package's
// filter and without it. Nothing about the answers may differ.
const ARRANGEMENTS: Array<[string, Style, Own]> = [];
for (const filters of ['for-one-kind', 'for-all'] as const) {
  ARRANGEMENTS.push(
    [`theirs (${filters}) as providers, ours after them with new`, 'app', { filters, as: 'provider', ours: 'last' }],
    [`theirs (${filters}) as providers, ours the last provider`, 'provider', { filters, as: 'provider', ours: 'last' }],
    [`theirs (${filters}) as providers, ours the first provider`, 'provider', { filters, as: 'provider', ours: 'first' }],
    [`theirs (${filters}) with new, ours after them`, 'app', { filters, as: 'global', ours: 'last' }],
    [`theirs (${filters}) with new, ours before them`, 'app', { filters, as: 'global', ours: 'first' }],
    [`theirs (${filters}) with new, ours a provider`, 'provider', { filters, as: 'global', ours: 'first' }],
  );
}

describe.each<Platform>(['fastify', 'express'])(
  "beside the app's own exception filters (%s)",
  (platform) => {
    let logged: ReturnType<typeof jest.spyOn>;
    let noted: ReturnType<typeof jest.spyOn>;

    beforeEach(() => {
      fetchMock.mockGlobal();
      fetchMock.post(INGEST, 200);
      logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      noted = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    });

    afterEach(async () => {
      await settled();
      fetchMock.hardReset();
      logged.mockRestore();
      noted.mockRestore();
    });

    it.each(ARRANGEMENTS)('%s: every answer is the one the app gives without it', async (_name, style, own) => {
      const app = await bootstrap(style, platform, { own });
      const plain = await bootstrap('plain', platform, { own });
      try {
        const answeredByTheApp: number[] = [];
        for (const url of ['/pay', '/boom', '/missing', '/users/7', '/fake-error', '/no-such-route', '/maintenance']) {
          const expected = await ask(plain, platform, url);
          const expectedLog = logged.mock.calls.map((call: unknown[]) => call[0]);
          logged.mockClear();
          fetchMock.clearHistory();

          const actual = await ask(app, platform, url);
          await settled();

          expect({ url, ...actual }).toEqual({ url, ...expected });
          expect(logged.mock.calls.map((call: unknown[]) => call[0])).toEqual(expectedLog);
          logged.mockClear();
          answeredByTheApp.push(expected.status);

          // What is reported depends on who is asked first. Registered after
          // the app's filters, this one sees every exception that reaches the
          // global filters, and reports the ones that end as server errors,
          // whoever answered. Registered before them, it sees what they leave.
          const routeFilterAnswers = url === '/maintenance';
          const theirsTakeEverything = own.filters === 'for-all';
          const seen = !routeFilterAnswers && (own.ours === 'last' || !theirsTakeEverything);
          expect(reported()).toHaveLength(seen && expected.status >= 500 ? 1 : 0);
        }
        // The app's own answers, to be sure of what was compared.
        expect(answeredByTheApp[0]).toBe(402);
        expect(answeredByTheApp[6]).toBe(503);
      } finally {
        await app.close();
        await plain.close();
      }
    });

    it('says so, once, when a filter of the app catches everything in front of it', async () => {
      // Then this filter is never called and reports nothing, and nothing else
      // would show that.
      const app = await bootstrap('provider', platform, {
        own: { filters: 'for-all', as: 'global', ours: 'first' },
      });
      try {
        const said = noted.mock.calls.map((call: unknown[]) => String(call[0]));
        expect(said).toHaveLength(1);
        expect(said[0]).toContain('EnvelopeFilter was registered after this filter');
        expect(said[0]).toContain('reportException(exception, host)');
      } finally {
        await app.close();
      }

      // Nothing to say where the app's filters leave it the rest, or where it
      // is asked first.
      noted.mockClear();
      for (const own of [
        { filters: 'for-one-kind', as: 'global', ours: 'first' },
        { filters: 'for-all', as: 'provider', ours: 'last' },
      ] as Own[]) {
        const quiet = await bootstrap('provider', platform, { own });
        await quiet.close();
      }
      expect(noted).not.toHaveBeenCalled();
    });

    it('says so for a filter made with new, too, and once', async () => {
      // Nest tells a filter it created that the app is ready. This one looks
      // for itself: when the code setting the app up has had its turn (an app
      // behind a serverless handler never listens), and when the server
      // starts to listen.
      const app = await bootstrap('app', platform, {
        own: { filters: 'for-all', as: 'global', ours: 'first' },
      });
      try {
        await settled();
        const said = () => noted.mock.calls.map((call: unknown[]) => String(call[0]));
        expect(said()).toHaveLength(1);
        expect(said()[0]).toContain('EnvelopeFilter was registered after this filter');

        await app.listen(0, '127.0.0.1');
        expect(said()).toHaveLength(1);
      } finally {
        await app.close();
      }

      // An app that registers its own filter turns later (there are awaits in
      // its `main`) had nothing in front at the first look. It is told when
      // the server starts to listen.
      noted.mockClear();
      const listening = await bootstrap('app', platform, {
        own: { filters: 'for-all', as: 'global', ours: 'first' },
        acrossTurns: true,
      });
      try {
        await settled();
        expect(noted).not.toHaveBeenCalled();
        await listening.listen(0, '127.0.0.1');
        await settled();
        expect(noted).toHaveBeenCalledTimes(1);
        expect(String(noted.mock.calls[0][0])).toContain(
          'EnvelopeFilter was registered after this filter',
        );
      } finally {
        await listening.close();
      }
    });

    it("reports what a route's own filter answers, when that filter says so", async () => {
      const app = await bootstrap('app', platform);
      try {
        // A filter bound to a route is asked before any global one.
        expect((await ask(app, platform, '/maintenance')).status).toBe(503);
        await settled();
        expect(reported()).toHaveLength(0);

        // With `reportException(exception, host)` in its `catch`.
        const response = await ask(app, platform, '/maintenance-reported/billing?token=secret-token');
        await settled();
        expect(response.status).toBe(503);
        const events = reported();
        expect(events.map((event) => event.message)).toEqual(['the upgrade is still running']);
        expect(events[0].meta).toMatchObject({ method: 'GET', route: '/maintenance-reported/:part' });
        expect(JSON.stringify(events[0])).not.toContain('secret-token');
      } finally {
        await app.close();
      }
    });

    it('reports work that failed after the client had gone', async () => {
      // The response is closed by then, and says so only once: a filter that
      // waited to hear how the request ended waited for good.
      const app = await bootstrap('app', platform);
      await app.listen(0, '127.0.0.1');
      const { port } = app.getHttpServer().address() as AddressInfo;
      /** Ask, and stop waiting before the answer. */
      const abandon = (path: string) =>
        new Promise<void>((resolve) => {
          const going = http.get({ host: '127.0.0.1', port, path, agent: false });
          going.on('error', () => {});
          setTimeout(() => {
            going.destroy();
            resolve();
          }, 50);
        });
      try {
        await abandon('/slow-failure');
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(reported().map((event) => event.message)).toEqual(['the database timed out']);

        // What would have been a 404 is not a failure, client or no client.
        fetchMock.clearHistory();
        await abandon('/slow-missing');
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(reported()).toHaveLength(0);
      } finally {
        await app.close();
      }
    });
  },
);

// A microservice (over TCP), by itself and beside an HTTP app. Nest asks the
// global filters of the settings a microservice runs with, and those are the
// HTTP app's only when it was connected with `inheritAppConfig`.
describe('in a microservice', () => {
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

  /**
   * Send to every handler of the microservice, with this package's filter and
   * without it. Every answer and every line in the log must be the same. Says
   * what was reported for each handler.
   */
  async function compare(setUp: RpcSetUp): Promise<Record<string, string[]>> {
    const app = await bootstrapRpc(setUp);
    const plain = await bootstrapRpc({ ...setUp, ours: 'none' });
    const reportedFor: Record<string, string[]> = {};
    const answers: Record<string, Answer> = {};
    try {
      for (const pattern of PATTERNS) {
        const expected = await plain.send(pattern);
        await settled();
        const expectedLog = logged.mock.calls.map((call: unknown[]) => call[0]);
        logged.mockClear();
        fetchMock.clearHistory();

        const actual = await app.send(pattern);
        await settled();

        expect({ pattern, answer: actual }).toEqual({ pattern, answer: expected });
        expect(logged.mock.calls.map((call: unknown[]) => call[0])).toEqual(expectedLog);
        logged.mockClear();
        reportedFor[pattern] = reported().map((event) => event.message);
        answers[pattern] = expected;
      }
    } finally {
      await app.close();
      await plain.close();
    }
    // To be sure of what was compared: a handler that works, and one that fails.
    expect(answers.fine).toEqual({ ok: 'fine' });
    expect(answers.boom).not.toEqual('no answer');
    expect(answers.boom).not.toHaveProperty('ok');
    return reportedFor;
  }

  /** What a handler's failure is reported as, where nothing of the app's answers it. */
  const failures = {
    fine: [],
    boom: ['the handler failed'],
    // Thrown to answer the client: the app working.
    declined: [],
    pay: ['card expired'],
    // An error that carries a 404 from somewhere else is still this handler failing.
    upstream: ['Request failed with status code 404'],
    text: ['the handler failed, in words'],
  };

  it('by itself: answers as Nest does, and reports what its handlers fail with', async () => {
    expect(await compare({ beside: 'nothing', ours: 'global' })).toEqual(failures);
  });

  it('by itself: reports a stored error each time it is thrown', async () => {
    const app = await bootstrapRpc({ beside: 'nothing', ours: 'global' });
    try {
      for (let message = 0; message < 3; message++) {
        expect(await app.send('stored')).toHaveProperty('error');
        await settled();
      }
      expect(reported().map((event) => event.message)).toEqual([
        'could not connect',
        'could not connect',
        'could not connect',
      ]);
    } finally {
      await app.close();
    }
  });

  it("by itself, after its own filters: they answer, and what one for everything answers is reported", async () => {
    // What the app answers with a filter of its own for that kind of
    // exception is the app answering, as a 4xx is.
    expect(await compare({ beside: 'nothing', ours: 'global', own: 'for-one-kind' })).toEqual({
      ...failures,
      pay: [],
    });

    // A filter for everything says nothing about any one exception. This is
    // the order the README asks for, and nothing was reported in it.
    expect(await compare({ beside: 'nothing', ours: 'global', own: 'for-all' })).toEqual({
      ...failures,
      pay: [],
    });
  });

  it('by itself, after its own filter for everything that reports too: once for each message', async () => {
    // The app's filter is asked right after this one, about the same message,
    // and reports what it answers, as the README asks. Remembered for two
    // turns of the event loop, a report made after an await came too late to
    // be known, and every failure was reported twice; remembered by the
    // exception, so was a string.
    for (const own of ['for-all, reporting', 'for-all, reporting later'] as const) {
      expect({ own, reported: await compare({ beside: 'nothing', ours: 'global', own }) }).toEqual(
        { own, reported: failures },
      );
    }
  });

  it('by itself: reports the failure of each handler of an event', async () => {
    // Nest calls each handler of an event with the same arguments, and so the
    // same context of the message. Remembered by the message alone, the
    // second handler's failure was taken for the first's, and not reported.
    const both = ['the first handler of the event failed', 'the second handler of the event failed'];
    for (const own of [undefined, 'for-all, reporting', 'for-all, reporting later'] as const) {
      const app = await bootstrapRpc({ beside: 'nothing', ours: 'global', own });
      try {
        fetchMock.clearHistory();
        await app.emit('order_placed');
        for (let wait = 0; wait < 100 && reported().length < both.length; wait++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        // Long enough for a report that is one too many.
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect({ own, reported: reported().map((event) => event.message).sort() }).toEqual({
          own,
          reported: both,
        });
      } finally {
        await app.close();
      }
    }
  });

  it("by itself, bound to the controller: hands on to the microservice's own filters", async () => {
    expect(await compare({ beside: 'nothing', ours: 'bound', own: 'for-one-kind' })).toEqual({
      ...failures,
      pay: [],
    });
  });

  it('beside an HTTP app, bound to its controller: the HTTP filters are not asked', async () => {
    // Bound with @UseFilters() it is not one of the global filters it knows
    // of, which here are the HTTP app's. The microservice has its own (none),
    // so Nest goes on to ask nobody. Handed on to the app's filter for HTTP,
    // every exception failed in there (`response.status is not a function`):
    // the client got no answer, and with NestJS 10 the process ended.
    expect(await compare({ beside: 'http', ours: 'bound' })).toEqual(failures);
  });

  it("beside an HTTP app, as a global filter of the app's: the microservice does not ask it", async () => {
    // As Nest has it, and as the README says: nothing is reported.
    expect(await compare({ beside: 'http', ours: 'global' })).toEqual({
      fine: [],
      boom: [],
      declined: [],
      pay: [],
      upstream: [],
      text: [],
    });
  });

  it("beside an HTTP app whose filters it shares: asked, hands on, and reports", async () => {
    expect(await compare({ beside: 'http, sharing its filters', ours: 'global' })).toEqual(
      failures,
    );
    expect(
      await compare({ beside: 'http, sharing its filters', ours: 'global', own: 'for-all' }),
    ).toEqual({ ...failures, pay: [] });
  });
});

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
    // Nothing is left on the response.
    expect(response.listenerCount('finish') + response.listenerCount('close')).toBe(0);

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

    // An error that carries a status of its own, as body parsers throw, would
    // have been answered by it. Nest goes by `statusCode` alone: an error with
    // a bare `status` (what an HTTP client throws for another service's 404)
    // would have been a 500.
    for (const error of [
      Object.assign(new Error('request entity too large'), { statusCode: 413, status: 413 }),
      Object.assign(new Error('Request failed with status code 404'), { status: 404 }),
    ]) {
      const response = nodeResponse();
      withAdapter(adapter({ answers: false })).catch(error, httpHost({}, response));
      response.emit('close');
    }
    expect(reported().map((event) => event.message)).toEqual([
      'Request failed with status code 404',
    ]);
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

  it('reports a request that comes back to it once, for the exception it ended with', () => {
    // What happens when the first answer could not be sent: a hook failed on
    // the way out, and that failure is what the client got a 500 for. The
    // report used to name the first exception, a 404 here.
    const filter = withAdapter(adapter({ answers: false }));
    const response = nodeResponse();
    filter.catch(new NotFoundException('first time'), httpHost({}, response));
    filter.catch(new Error('the hook failed'), httpHost({}, response));
    response.statusCode = 500;
    response.headersSent = true;
    response.emit('finish');

    expect(reported().map((event) => event.message)).toEqual(['the hook failed']);
  });

  it('reports at once for a response that is closed already', () => {
    const gone = Object.assign(nodeResponse(), { destroyed: true });
    withAdapter(adapter({ answers: false })).catch(new Error('too late'), httpHost({}, gone));
    expect(reported().map((event) => event.message)).toEqual(['too late']);

    fetchMock.clearHistory();
    const turnedDown = Object.assign(nodeResponse(), { destroyed: true });
    withAdapter(adapter({ answers: false })).catch(new NotFoundException(), httpHost({}, turnedDown));
    expect(reported()).toHaveLength(0);
  });

  it("answers an HttpException of another copy of NestJS as what it is", () => {
    // What an app with two copies of @nestjs/common throws, to the copy this
    // package loaded: the same class by name and by its methods, and not an
    // `instanceof`. Nest's filter answered every one of them with 500.
    class HttpException extends Error {
      getStatus() {
        return 404;
      }
      getResponse() {
        return { statusCode: 404, message: 'No such thing', error: 'Not Found' };
      }
    }
    class NotFound extends HttpException {}
    const http = adapter();
    const response = nodeResponse();
    withAdapter(http).catch(new NotFound('No such thing'), httpHost({}, response));

    expect(http.reply).toHaveBeenCalledWith(
      response,
      { statusCode: 404, message: 'No such thing', error: 'Not Found' },
      404,
    );
    response.emit('finish');
    expect(reported()).toHaveLength(0);

    // Anything else that happens to have those two methods is to Nest an
    // unknown error, with this package or without.
    const other = adapter();
    const lookalike = { getStatus: () => 404, getResponse: () => 'Not Found' };
    withAdapter(other).catch(lookalike, httpHost({}, nodeResponse()));
    expect(other.reply).toHaveBeenCalledWith(
      expect.anything(),
      { statusCode: 500, message: 'Internal server error' },
      500,
    );
  });

  it('reports for a filter of the app, once for a request however many ask', async () => {
    const response = nodeResponse();
    const host = httpHost({ method: 'GET', route: { path: '/orders/:id' } }, response);
    const failure = new Error('answered by the app');
    reportException(failure, host);
    reportException(failure, host);
    withAdapter(adapter()).catch(failure, host);
    response.emit('finish');

    expect(reported().map((event) => event.message)).toEqual(['answered by the app']);
    expect(reported()[0].meta).toMatchObject({ method: 'GET', route: '/orders/:id' });

    // Outside HTTP, once for one message: what Nest makes anew for each (for
    // a GraphQL resolver, the `info` of that field), however many filters ask
    // and whenever they do (a filter of the app's may report after an await).
    fetchMock.clearHistory();
    const resolverCall = (): ArgumentsHost => {
      const args = [undefined, {}, {}, { fieldName: 'orders' }];
      return { getType: () => 'graphql', getArgs: () => args } as unknown as ArgumentsHost;
    };
    const graphqlHost = resolverCall();
    const resolver = new Error('resolver failed');
    reportException(resolver, graphqlHost);
    withAdapter(adapter()).catch(resolver, graphqlHost);
    await settled();
    reportException(resolver, graphqlHost);
    reportException(new NotFoundException(), graphqlHost);
    expect(reported().map((event) => event.message)).toEqual(['resolver failed']);

    // Not by the exception alone: a string is once for its message too, and
    // an error object that the app keeps and throws for every call is
    // reported for each. (Remembered for good, a stored error was reported
    // once per process.)
    fetchMock.clearHistory();
    const stored = new Error('could not connect');
    for (const call of [resolverCall(), resolverCall()]) {
      reportException(stored, call);
      reportException(stored, call);
    }
    const another = resolverCall();
    reportException('a string', another);
    reportException('a string', another);
    expect(reported().map((event) => event.message)).toEqual([
      'could not connect',
      'could not connect',
      'a string',
    ]);

    // For a microservice, the message is its context (a TcpContext, say),
    // which an interceptor is given too, in a list of arguments of its own.
    fetchMock.clearHistory();
    const context = { getPattern: () => 'orders' };
    const rpcArgs = (args: unknown[]) =>
      ({ getType: () => 'rpc', getArgs: () => args }) as unknown as ArgumentsHost;
    const handlerFailed = new Error('handler failed');
    reportException(handlerFailed, rpcArgs([{}, context]));
    reportException(handlerFailed, rpcArgs([{}, context]));
    reportException(handlerFailed, rpcArgs([{}, { getPattern: () => 'orders' }]));
    expect(reported().map((event) => event.message)).toEqual([
      'handler failed',
      'handler failed',
    ]);

    // Not by the message alone: the handlers of one event share its context,
    // and two of them failing are two failures.
    fetchMock.clearHistory();
    const eventContext = { getPattern: () => 'order_placed' };
    reportException(new Error('the first handler failed'), rpcArgs([{}, eventContext]));
    reportException(new Error('the second handler failed'), rpcArgs([{}, eventContext]));
    expect(reported().map((event) => event.message)).toEqual([
      'the first handler failed',
      'the second handler failed',
    ]);

    // Whatever it is handed, it does not throw into the app's filter.
    expect(() => reportException(new Error('x'), {} as ArgumentsHost)).not.toThrow();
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

  /** As much of an app or a microservice as the filter reads its settings from. */
  const withFilters = (filters: unknown[]) => ({
    container: { applicationConfig: { getGlobalFilters: () => filters } },
  });

  it("hands on to the app's own filter outside HTTP, and reports what no filter was written for", () => {
    // Given a microservice (which has no HTTP adapter), the filter did not
    // look for the app's filters at all: registered after them, it answered a
    // declined payment with "Internal server error".
    class Declined extends Error {}
    @Catch(Declined)
    class ForOneKind {
      catch = jest.fn(() => 'their answer');
    }
    @Catch()
    class ForAll {
      catch = jest.fn(() => 'their envelope');
    }
    const forOneKind = new ForOneKind();
    const forAll = new ForAll();
    const filters: unknown[] = [forAll, forOneKind];
    const filter = new CatchGlobalExceptionFilter(withFilters(filters) as never, { key: 'test-key' });
    filters.push(filter);
    const rpcHost = { getType: () => 'rpc' } as unknown as ArgumentsHost;
    const declined = new Declined('card expired');

    expect(filter.catch(declined, rpcHost)).toBe('their answer');
    expect(forOneKind.catch).toHaveBeenCalledWith(declined, rpcHost);
    // No status to go by out here. A filter the app wrote for this kind of
    // exception is the app answering.
    expect(reported()).toHaveLength(0);

    // One for everything says nothing about this exception: reported for what
    // it is, unless it was thrown to answer the client.
    expect(filter.catch(new Error('handler failed'), rpcHost)).toBe('their envelope');
    expect(filter.catch({ getError: () => 'declined', message: 'declined' }, rpcHost)).toBe(
      'their envelope',
    );
    expect(reported().map((event) => event.message)).toEqual(['handler failed']);

    // With no filter of the app's, it is Nest's to answer, and reported.
    fetchMock.clearHistory();
    filters.splice(0, 2);
    expect(filter.catch(new Error('nobody answers this'), rpcHost)).toBeUndefined();
    expect(reported().map((event) => event.message)).toEqual(['nobody answers this']);
  });

  it('reads the settings a microservice runs with, before those of the app it is connected to', () => {
    // A microservice connected to an HTTP app has settings of its own, and
    // the container it shares with the app has the app's.
    const itsOwn = { catch: jest.fn(() => 'the microservice answers') };
    const ofTheApp = { catch: jest.fn(() => 'the app answers') };
    const own: unknown[] = [itsOwn];
    const microservice = {
      applicationConfig: { getGlobalFilters: () => own },
      container: { applicationConfig: { getGlobalFilters: () => [ofTheApp] } },
    };
    const filter = new CatchGlobalExceptionFilter(microservice as never, { key: 'test-key' });
    own.push(filter);
    const rpcHost = { getType: () => 'rpc' } as unknown as ArgumentsHost;

    expect(filter.catch(new Error('handler failed'), rpcHost)).toBe('the microservice answers');
    expect(ofTheApp.catch).not.toHaveBeenCalled();
  });

  it('hands on to no global filter where Nest would not have asked one', () => {
    // Bound with @UseFilters() it is not among the global filters it knows of.
    // Those are the ones Nest goes on to ask for an HTTP request. A gateway is
    // given none at all, and a microservice beside an HTTP app has its own.
    const theirs = { catch: jest.fn(() => 'answered for HTTP') };
    const settings = withFilters([theirs]);
    const besideHttp = new CatchGlobalExceptionFilter(
      { ...settings, getHttpAdapter: () => adapter(), get: () => undefined } as never,
      { key: 'test-key' },
    );
    const failure = () => new Error('handler failed');
    const host = (type: string) => ({ getType: () => type }) as unknown as ArgumentsHost;

    expect(besideHttp.catch(failure(), host('ws'))).toBeUndefined();
    expect(besideHttp.catch(failure(), host('rpc'))).toBeUndefined();
    expect(theirs.catch).not.toHaveBeenCalled();
    // Reported all the same.
    expect(reported()).toHaveLength(2);

    // A GraphQL resolver is the HTTP app's, and so are its global filters.
    expect(besideHttp.catch(failure(), host('graphql'))).toBe('answered for HTTP');

    // A microservice by itself: the filters known are its own.
    const byItself = new CatchGlobalExceptionFilter(settings as never, { key: 'test-key' });
    expect(byItself.catch(failure(), host('rpc'))).toBe('answered for HTTP');
    expect(byItself.catch(failure(), host('ws'))).toBeUndefined();
  });

  it('does not report what a microservice or a gateway throws on purpose', () => {
    const filter = withAdapter(adapter());
    const rpcHost = { getType: () => 'rpc' } as unknown as ArgumentsHost;
    // The shape of RpcException and WsException.
    filter.catch({ getError: () => ({ code: 'PAYMENT_DECLINED' }), message: 'declined' }, rpcHost);
    expect(reported()).toHaveLength(0);
  });

  it("hands on to the app's global filters when it is bound to a route itself", () => {
    // Bound with @UseFilters(), Nest asks it before every global filter, and
    // it catches everything: all of them were displaced.
    const theirs = { catch: jest.fn() };
    const filter = new CatchGlobalExceptionFilter(withFilters([theirs]) as never, { key: 'test-key' });
    const response = nodeResponse();
    const host = httpHost({}, response);

    filter.catch(new Error('declined'), host);
    expect(theirs.catch).toHaveBeenCalledTimes(1);

    // The same instance registered twice: what stands between the two is asked.
    const between = { catch: jest.fn() };
    const twice: unknown[] = [];
    const registeredTwice = new CatchGlobalExceptionFilter(withFilters(twice) as never, { key: 'test-key' });
    twice.push(registeredTwice, between, registeredTwice);
    registeredTwice.catch(new Error('declined'), httpHost({}, nodeResponse()));
    expect(between.catch).toHaveBeenCalledTimes(1);

    // And with nothing between the two, it does not hand on to itself.
    twice.splice(1, 1);
    const noted = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      expect(() =>
        registeredTwice.catch(new Error('declined'), httpHost({}, nodeResponse())),
      ).not.toThrow();
    } finally {
      noted.mockRestore();
    }
  });

  it('says nothing about a filter in front when a later one of its own sees everything', () => {
    const noted = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      const catchAll = { catch: () => {} };
      const filters: unknown[] = [];
      const first = new CatchGlobalExceptionFilter(withFilters(filters) as never, { key: 'test-key' });
      const second = new CatchGlobalExceptionFilter(withFilters(filters) as never, { key: 'test-key' });
      filters.push(first, catchAll, second);
      first.onApplicationBootstrap();
      second.onApplicationBootstrap();
      expect(noted).not.toHaveBeenCalled();

      // Without the later one, it is said, once, and says what can be done.
      filters.pop();
      first.onApplicationBootstrap();
      first.onApplicationBootstrap();
      expect(noted).toHaveBeenCalledTimes(1);
      expect(String(noted.mock.calls[0][0])).toContain('nothing is reported unless');
    } finally {
      noted.mockRestore();
    }
  });

  it('tells a client error from a server error without `instanceof`', () => {
    // Same methods, different class: what `instanceof` sees when an app has
    // two copies of @nestjs/common installed. Every 404 counted as a failure.
    const filter = withAdapter(adapter());
    const graphqlHost = { getType: () => 'graphql' } as unknown as ArgumentsHost;

    filter.catch({ getStatus: () => 404, getResponse: () => 'Not Found' }, graphqlHost);
    expect(reported()).toHaveLength(0);

    // A status that is not one says nothing.
    filter.catch({ getStatus: () => 'teapot', getResponse: () => 'x' }, graphqlHost);
    filter.catch({ getStatus: () => 600, getResponse: () => 'x' }, graphqlHost);
    filter.catch({ getStatus: () => 503, getResponse: () => 'x' }, graphqlHost);
    expect(reported()).toHaveLength(3);

    // Nor does a status that an error merely carries, outside HTTP: a handler
    // that fails with another service's 404 has failed, and Nest says so
    // ("Internal server error").
    filter.catch(
      Object.assign(new Error('Request failed with status code 404'), {
        status: 404,
        statusCode: 404,
      }),
      graphqlHost,
    );
    expect(reported()).toHaveLength(4);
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
      expect(String(noted.mock.calls[0][0])).toContain('new CatchGlobalExceptionFilter(app)');
    } finally {
      noted.mockRestore();
    }
  });

  it('sets the tracker up with the key it was given', () => {
    const noted = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      const response = nodeResponse();
      new CatchGlobalExceptionFilter('a-key-of-its-own').catch(
        new Error('boom'),
        httpHost({}, Object.assign(response, { headersSent: true })),
      );
      expect(reported().map((event) => event.key)).toEqual(['a-key-of-its-own']);
    } finally {
      // The key is the tracker's, not the filter's: put the tests' own back.
      new CatchGlobalExceptionFilter('test-key');
      noted.mockRestore();
    }
  });
});
