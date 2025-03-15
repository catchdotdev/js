// e2e.test.ts
import request from 'supertest';
import http from 'http';
import app from '../../src/app/pages';
import fetchMock from 'fetch-mock';
import { CallLog } from 'fetch-mock';

describe('Express v5 Unit Tests (jest-fetch-mock)', () => {
  let server: http.Server;

  beforeAll(() => {
    server = app.listen(0);
    window.fetch = jest.fn() as any;
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(() => {
    fetchMock.mockGlobal();
  });

  afterEach(() => {
    fetchMock.hardReset();
  });

  it('should mock /api/v1/event when /fake-error is accessed', async () => {
    fetchMock.post('https://api.tinycatch.com/api/v1/event', 200, 'report');
    const response = await request(server).get('/error');
    expect(response.status).toBe(500);
    const callLog = fetchMock.callHistory.lastCall();
    expect((callLog as CallLog).url).toBe('https://test-url.com/api/v1/event');
  });
});
