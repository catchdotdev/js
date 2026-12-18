import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import express from 'express';
import http from 'http';
import request from 'supertest';
import { Catch } from '@catch.dev/express';

// An Express 5 app with the error handler, reporting to a real Catch backend.
// Nothing is mocked: `fetch` is watched, not replaced, so each event goes to
// the backend and the test sees what the backend answered it with.
//
// Skipped unless the run is given a backend:
//   CATCH_E2E_ENDPOINT  the API's address, e.g. http://127.0.0.1:4018
//   CATCH_E2E_KEY       an access key of an app there
//   CATCH_E2E_RUN       an id for this run. Each test adds an ending of its own,
//                       and the errors it causes name the result.
// The monorepo's SDK e2e job sets them against a local backend, then checks
// what the backend stored for each test's id (the `check-event:` line above a
// test). This repository's own CI has no backend, and skips them.
const ENDPOINT = (process.env.CATCH_E2E_ENDPOINT ?? '').replace(/\/+$/, '');
const KEY = process.env.CATCH_E2E_KEY ?? '';
const RUN = process.env.CATCH_E2E_RUN ?? '';
const withBackend = ENDPOINT && KEY && RUN ? describe : describe.skip;

// Every wait here is for another process on a machine that may be busy.
jest.setTimeout(60000);

withBackend('an Express 5 app, against a real backend', () => {
  let server: http.Server;
  let send: jest.SpiedFunction<typeof fetch>;

  beforeAll(() => {
    Catch.init(KEY, '1.2.3', 'e2e', ENDPOINT);
    const app = express();

    // A signed-in user's request that fails.
    app.get('/users/:id/orders', (req, res, next) => {
      Catch.identify(res, 'e2e-user');
      next(new Error(`SDK e2e ${RUN}-express-failed: the orders lookup failed`));
    });
    // The app saying no: not an error to report.
    app.get('/users/:id/invoices', (req, res, next) => {
      next(
        Object.assign(new Error(`SDK e2e ${RUN}-express-refused: no such invoice`), {
          status: 404,
        }),
      );
    });

    app.use(Catch.errorHandler);
    // The app's own error handler still decides what the client sees.
    app.use(
      (
        err: any,
        req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(err?.status ?? 500).json({ error: 'handled by the app' });
      },
    );

    server = app.listen(0, '127.0.0.1');
    send = jest.spyOn(globalThis, 'fetch');
  });

  afterAll(() => {
    send.mockRestore();
    server.close();
  });

  /** The events sent so far, each with what the backend answered. */
  const sent = () =>
    Promise.all(
      send.mock.calls.map(async ([address, options], i) => ({
        address: String(address),
        event: JSON.parse(String((options as RequestInit).body)),
        status: ((await send.mock.results[i].value) as Response).status,
      })),
    );

  /** Wait for that many events to have left, and for their answers. */
  async function answered(count: number) {
    for (let i = 0; send.mock.calls.length < count && i < 600; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return sent();
  }

  // check-event: <run>-express-failed environment=e2e meta.runtime=node userId=e2e-user meta.method=GET meta.route=/users/:id/orders traceId=0af7651916cd43dd8448eb211c80319c spanId=b7ad6b7169203331
  it('reports a request that failed, with its user and the route as declared', async () => {
    // From a caller whose request names its trace.
    const response = await request(server)
      .get('/users/7/orders?token=secret-token')
      .set('traceparent', '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'handled by the app' });
    const events = await answered(1);
    expect(events).toHaveLength(1);
    expect(events[0].address).toBe(`${ENDPOINT}/api/v1/event`);
    expect(events[0].status).toBe(200);
    expect(events[0].event.message).toBe(
      `SDK e2e ${RUN}-express-failed: the orders lookup failed`,
    );
    expect(events[0].event.meta).toEqual({
      runtime: 'node',
      userId: 'e2e-user',
      method: 'GET',
      route: '/users/:id/orders',
    });
    expect(events[0].event.traceId).toBe('0af7651916cd43dd8448eb211c80319c');
    expect(events[0].event.spanId).toBe('b7ad6b7169203331');
    // The address as it was requested stays in the app.
    expect(JSON.stringify(events[0].event)).not.toContain('secret-token');
  });

  // check: absent <run>-express-refused
  it('sends nothing for a request the app turned down', async () => {
    const before = send.mock.calls.length;
    const response = await request(server).get('/users/7/invoices');

    expect(response.status).toBe(404);
    // The handler reports in the same turn as it is called, or not at all.
    await new Promise((resolve) => setImmediate(resolve));
    expect(send.mock.calls.length).toBe(before);
  });
});
