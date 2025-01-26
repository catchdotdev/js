// e2e.test.ts
import request from 'supertest';
import http from 'http';
import app from '../../src/v5/app';
import fetchMock from 'jest-fetch-mock';
fetchMock.enableMocks();

describe('Express v5 Unit Tests (jest-fetch-mock)', () => {
  let server: http.Server;

  beforeAll(() => {
    server = app.listen(0);
  });

  afterAll(() => {
    server.close();
  });

  afterEach(() => {
    fetchMock.resetMocks();
  });

  it('should mock /api/v1/event when /fake-error is accessed', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }), { status: 200 });
    const response = await request(server).get('/fake-error');
    expect(response.status).toBe(500);
    expect(fetchMock).toBeCalledWith('https://api.tinycatch.com/api/v1/event', expect.any(Object));
  });
});
