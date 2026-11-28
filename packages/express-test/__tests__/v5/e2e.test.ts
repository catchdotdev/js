import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from '@jest/globals';
import request from 'supertest';
import http from 'http';
import app from '../../src/v5/app';
import fetchMock from 'fetch-mock';

const INGEST = 'https://api.catch.dev/api/v1/event';

/** The events sent to catch.dev since the last reset. */
function reported(): any[] {
  return fetchMock.callHistory
    .calls()
    .filter((call) => call.url === INGEST)
    .map((call) => JSON.parse(String(call.options.body)));
}

describe('Catch.errorHandler in an Express 5 app', () => {
  let server: http.Server;

  beforeAll(() => {
    server = app.listen(0, '127.0.0.1');
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(() => {
    fetchMock.mockGlobal();
    // Only the ingest address is answered. Anything else the app tried to
    // fetch would fail here rather than reach the network.
    fetchMock.post(INGEST, 200);
  });

  afterEach(() => {
    fetchMock.hardReset();
  });

  it('reports an error and leaves the answer to the app', async () => {
    const response = await request(server).get('/fake-error');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'handled by the app' });
    const events = reported();
    expect(events).toHaveLength(1);
    expect(events[0].message).toBe('This is a test error!');
    expect(events[0].stack).toContain('This is a test error!');
    expect(events[0].key).toBe('test-key');
  });

  it("puts each request's own user on its error, and the declared route", async () => {
    await Promise.all([
      request(server).get('/users/1/orders?token=secret-token'),
      request(server).get('/users/2/orders'),
    ]);
    // A request with no user, after two that had one.
    await request(server).get('/fake-error');

    const events = reported();
    const users = events
      .filter((event) => event.message === 'orders lookup failed')
      .map((event) => event.meta.userId)
      .sort();
    expect(users).toEqual(['user-1', 'user-2']);
    for (const event of events) {
      if (event.message !== 'orders lookup failed') continue;
      expect(event.meta.method).toBe('GET');
      expect(event.meta.route).toBe('/users/:id/orders');
      expect(JSON.stringify(event)).not.toContain('secret-token');
    }
    // A request with no user carries none: nothing is kept between requests.
    const anonymous = events.find(
      (event) => event.message === 'This is a test error!',
    );
    expect(anonymous.meta.userId).toBeUndefined();
  });

  it('does not report an error that carries a 4xx status', async () => {
    const response = await request(server).get('/missing');

    expect(response.status).toBe(404);
    expect(reported()).toHaveLength(0);
  });

  it('reports a value that is not an Error', async () => {
    const response = await request(server).get('/not-an-error');

    expect(response.status).toBe(500);
    const events = reported();
    expect(events).toHaveLength(1);
    expect(events[0].message).toBe('something went wrong');
  });
});
