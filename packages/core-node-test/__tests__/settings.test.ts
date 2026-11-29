import { jest } from '@jest/globals';

// Settings left out of init() come from the environment. They are read when
// they are needed, not when the package is first loaded: an app that loads its
// .env file after its imports (every ES module app that calls dotenv.config())
// used to have its key ignored, and sent nothing.
describe('settings from the environment (node)', () => {
  const names = ['CATCH_API_KEY', 'CATCH_VERSION', 'CATCH_ENVIRONMENT', 'CATCH_BASE_URL'];
  const before = names.map((name) => process.env[name]);

  afterAll(() => {
    names.forEach((name, i) => {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    });
  });

  it('uses what the environment holds after the package was imported', async () => {
    for (const name of names) delete process.env[name];
    const send = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 200 }));
    const { init, log } = await import('@catch.dev/core');

    // What dotenv does, after the import above has already run.
    process.env.CATCH_API_KEY = 'key-from-env';
    process.env.CATCH_VERSION = '9.9.9';
    process.env.CATCH_ENVIRONMENT = 'staging';
    process.env.CATCH_BASE_URL = 'https://ingest.example/';
    init();
    await expect(log('configured late', 'a.js')).resolves.toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('https://ingest.example/api/v1/event');
    const body = JSON.parse((send.mock.calls[0][1] as RequestInit).body as string);
    expect(body).toMatchObject({
      key: 'key-from-env',
      version: '9.9.9',
      environment: 'staging',
    });

    // What init() is given wins over the environment.
    // (With a slash at the end, which is not doubled.)
    init('key-from-code', undefined, undefined, 'https://other.example/');
    await log('configured in code', 'a.js');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send.mock.calls[1][0]).toBe('https://other.example/api/v1/event');
    expect(JSON.parse((send.mock.calls[1][1] as RequestInit).body as string).key).toBe(
      'key-from-code',
    );
    send.mockRestore();
  });
});
