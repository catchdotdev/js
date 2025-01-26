import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import bootstrap from './app';
import fetchMock from 'fetch-mock';
import { CallLog as CallLogDef } from 'fetch-mock';
type CallLog = CallLogDef;

describe('NestJS App Integration Tests (fetch-mock v12)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await bootstrap();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    fetchMock.mockGlobal();
  });

  afterEach(() => {
    fetchMock.hardReset();
  });

  it('should mock /api/v1/event when /fake-error is accessed', async () => {
    fetchMock.post('https://api.tinycatch.com/api/v1/event', 200, { name: 'report' });
    const response = await request(app.getHttpServer()).get('/fake-error');
    expect(response.status).toBe(500);
    const callLog = fetchMock.callHistory.lastCall();
    console.log(fetchMock.callHistory);
    expect((callLog as CallLog).url).toBe('https://api.tinycatch.com/api/v1/event');
  });
});
