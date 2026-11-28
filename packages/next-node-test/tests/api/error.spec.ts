import { NextRequest } from 'next/server';
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
} from '@jest/globals';
import fetchMock from 'fetch-mock';
import * as apiRoute from '../../src/app/api/error/route';
import { CallLog as CallLogDef } from 'fetch-mock';
type CallLog = CallLogDef;

describe('API Error Route', () => {
  beforeEach(() => {
    fetchMock.mockGlobal();
    // Answered for every test: a send that fails is queued for a retry, and
    // that retry would go to the real host once the mock is gone.
    fetchMock.post('https://api.catch.dev/api/v1/event', 200);
  });

  afterEach(() => {
    fetchMock.hardReset();
  });

  it('should return a 500 status code', async () => {
    const req = new NextRequest('http://localhost:3001/api/error');
    const response = await apiRoute.GET(req);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toEqual({ error: 'Test API error' });
  });

  it('should send error data to Catch API', async () => {
    const req = new NextRequest('http://localhost:3001/api/error');
    await apiRoute.GET(req);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const callLog = fetchMock.callHistory.lastCall();
    expect((callLog as CallLog).url).toBe(
      'https://api.catch.dev/api/v1/event',
    );
  });
});
