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
import { CallLog as CallLogDef } from 'fetch-mock';
type CallLog = CallLogDef;

describe('Express v5 Unit Tests (fetch-mock v12)', () => {
  let server: http.Server;

  beforeAll(() => {
    server = app.listen(0);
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
    const response = await request(server).get('/fake-error');
    expect(response.status).toBe(500);
    const callLog = fetchMock.callHistory.lastCall();
    expect((callLog as CallLog).url).toBe(
      'https://api.tinycatch.com/api/v1/event',
    );
  });
});
