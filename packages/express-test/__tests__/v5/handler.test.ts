import { describe, it, expect, beforeAll, beforeEach, afterEach, jest } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';
import { Catch } from '@catch.dev/express';

// The handler by itself, called the way Express calls it, for what a request
// through a real app does not easily produce.
describe('Catch.errorHandler, called directly', () => {
  let send: jest.SpiedFunction<typeof fetch>;
  const reported = (): any[] =>
    send.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)));

  beforeAll(() => {
    Catch.init('test-key', '1.0.0', 'test', 'https://ingest.example');
  });

  beforeEach(() => {
    send = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('', { status: 200 }));
  });

  afterEach(() => {
    send.mockRestore();
  });

  const request = () =>
    ({ method: 'GET', route: { path: '/things/:id' } }) as unknown as Request;
  const response = () => ({ locals: {} }) as unknown as Response;
  const passedOn = () => jest.fn() as unknown as NextFunction & jest.Mock;

  it('goes by statusCode too, the other name an error carries its status under', () => {
    // What `http-errors` and body parsers throw.
    const refused = Object.assign(new Error('Unprocessable'), { statusCode: 422 });
    const next = passedOn();
    Catch.errorHandler(refused, request(), response(), next);

    expect(next).toHaveBeenCalledWith(refused);
    expect(reported()).toEqual([]);

    // A 5xx under that name is a failure like any other.
    const failed = Object.assign(new Error('Bad gateway'), { statusCode: 502 });
    Catch.errorHandler(failed, request(), response(), passedOn());
    expect(reported().map((event) => event.message)).toEqual(['Bad gateway']);
  });

  it('reports an object that is not an Error, and passes it on as it is', () => {
    const thrown = { code: 'E_FAILED' };
    const next = passedOn();
    Catch.errorHandler(thrown, request(), response(), next);

    expect(next).toHaveBeenCalledWith(thrown);
    const events = reported();
    expect(events).toHaveLength(1);
    expect(events[0].message).toBe('Non-error value passed to next()');
    expect(events[0].stack).toBe('');
    expect(events[0].meta).toMatchObject({ method: 'GET', route: '/things/:id' });
  });

  it('passes the error on even when reporting it fails', () => {
    // A request that cannot be read: looking at it throws.
    const unreadable = {
      get method(): string {
        throw new Error('this request cannot be read');
      },
    } as unknown as Request;
    const error = new Error('the app failed');
    const next = passedOn();

    expect(() => Catch.errorHandler(error, unreadable, response(), next)).not.toThrow();
    // The app's own error handler still gets the error it would have got.
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(error);
  });
});
