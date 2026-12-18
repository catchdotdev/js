import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import type { AddressInfo } from 'node:net';
import { NestFactory } from '@nestjs/core';
import {
  Controller,
  Get,
  INestApplication,
  Module,
  NotFoundException,
  Type,
} from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

// A NestJS app with the filter, reporting to a real Catch backend. Nothing is
// mocked: `fetch` is watched, not replaced, so each event goes to the backend
// and the test sees what the backend answered it with.
//
// Skipped unless the run is given a backend:
//   CATCH_E2E_ENDPOINT  the API's address, e.g. http://127.0.0.1:4018
//   CATCH_E2E_KEY       an access key of an app there
//   CATCH_E2E_RUN       an id for this run. Each test adds an ending of its own,
//                       and the errors it causes name the result.
// The monorepo's SDK e2e job sets them against a local backend, then checks
// what the backend stored for each test's id (the `check-event:` and `check:`
// lines above a test). This repository's own CI has no backend, and skips them.
//
//
// nest-test-v11 and nest-test-v12 copy this file and run it against their
// NestJS (see jest.config.mjs). The ids are the same from each, so a run of
// one of those against the same backend needs a CATCH_E2E_RUN of its own.
const ENDPOINT = (process.env.CATCH_E2E_ENDPOINT ?? '').replace(/\/+$/, '');
const KEY = process.env.CATCH_E2E_KEY ?? '';
const RUN = process.env.CATCH_E2E_RUN ?? '';
const withBackend = ENDPOINT && KEY && RUN ? describe : describe.skip;

// Every wait here is for another process on a machine that may be busy.
jest.setTimeout(60000);

type Platform = 'express' | 'fastify';

/** An app with one route that fails and one that says no, each naming its own id. */
function appModule(failed: string, refused: string): Type<unknown> {
  @Controller()
  class Orders {
    @Get('/orders/:id')
    getOrder() {
      throw new Error(`SDK e2e ${failed}: the orders lookup failed`);
    }

    // The app saying no: not an error to report.
    @Get('/invoices/:id')
    getInvoice() {
      throw new NotFoundException(`SDK e2e ${refused}: no such invoice`);
    }
  }

  @Module({ controllers: [Orders] })
  class App {}
  return App;
}

withBackend('a NestJS app, against a real backend', () => {
  let send: jest.SpiedFunction<typeof fetch>;
  const apps: INestApplication[] = [];

  beforeAll(() => {
    send = jest.spyOn(globalThis, 'fetch');
  });

  afterAll(async () => {
    send.mockRestore();
    await Promise.all(apps.map((app) => app.close()));
  });

  /** The app as the README sets it up, listening on this machine. */
  async function listening(module: Type<unknown>, platform: Platform): Promise<string> {
    const app = await NestFactory.create(
      module,
      platform === 'fastify' ? new FastifyAdapter() : new ExpressAdapter(),
      { logger: false },
    );
    app.useGlobalFilters(
      new CatchGlobalExceptionFilter(app, {
        key: KEY,
        version: '1.2.3',
        environment: 'e2e',
        url: ENDPOINT,
      }),
    );
    await app.listen(0, '127.0.0.1');
    apps.push(app);
    const { port } = app.getHttpServer().address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  /** The events sent to the backend so far, each with what it answered. */
  const sent = () =>
    Promise.all(
      send.mock.calls.flatMap(([address, options], i) =>
        String(address) === `${ENDPOINT}/api/v1/event`
          ? [
              (async () => ({
                event: JSON.parse(String((options as RequestInit).body)),
                status: ((await send.mock.results[i].value) as Response).status,
              }))(),
            ]
          : [],
      ),
    );

  /** Wait for an event naming `id` to have left, and for its answer. */
  async function answered(id: string) {
    for (let i = 0; i < 600; i++) {
      const events = (await sent()).filter(({ event }) => event.message.includes(id));
      if (events.length > 0) return events;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return [];
  }

  // check-event: <run>-nest-express environment=e2e meta.runtime=node meta.method=GET meta.route=/orders/:id traceId=0af7651916cd43dd8448eb211c80319c spanId=b7ad6b7169203331
  // check: absent <run>-nest-refused-express
  // check-event: <run>-nest-fastify environment=e2e meta.runtime=node meta.method=GET meta.route=/orders/:id traceId=0af7651916cd43dd8448eb211c80319c spanId=53995c3f42cd8ad8
  // check: absent <run>-nest-refused-fastify
  it.each<Platform>(['express', 'fastify'])(
    'reports a request that failed, with the route as declared, and not one the app turned down (%s)',
    async (platform) => {
      const failed = `${RUN}-nest-${platform}`;
      const refused = `${RUN}-nest-refused-${platform}`;
      const app = await listening(appModule(failed, refused), platform);
      // The caller's request, one span of the trace.
      const span = platform === 'express' ? 'b7ad6b7169203331' : '53995c3f42cd8ad8';
      const traceparent = `00-0af7651916cd43dd8448eb211c80319c-${span}-01`;

      // The app saying no, then the app failing.
      const no = await fetch(`${app}/invoices/7`, { headers: { traceparent } });
      expect(no.status).toBe(404);
      const failure = await fetch(`${app}/orders/7?token=secret-token`, {
        headers: { traceparent },
      });
      // Nest's own answer to an error nobody planned for.
      expect(failure.status).toBe(500);
      expect(await failure.json()).toEqual({
        statusCode: 500,
        message: 'Internal server error',
      });

      const events = await answered(failed);
      expect(events).toHaveLength(1);
      expect(events[0].status).toBe(200);
      expect(events[0].event.message).toBe(`SDK e2e ${failed}: the orders lookup failed`);
      expect(events[0].event.meta).toEqual({
        runtime: 'node',
        method: 'GET',
        route: '/orders/:id',
      });
      expect(events[0].event.traceId).toBe('0af7651916cd43dd8448eb211c80319c');
      expect(events[0].event.spanId).toBe(span);
      // The address as it was requested stays in the app.
      expect(JSON.stringify(events[0].event)).not.toContain('secret-token');
      // The request turned down ended first, and would have been reported first.
      expect((await sent()).filter(({ event }) => event.message.includes(refused))).toEqual(
        [],
      );
    },
  );
});
