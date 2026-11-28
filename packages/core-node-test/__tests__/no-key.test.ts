import { jest } from '@jest/globals';

// An app that has not been given a key yet (a developer's first run, a
// preview deploy without the variable) must not send anything anywhere.
describe('without an access key (node)', () => {
  it('sends nothing', async () => {
    delete process.env.CATCH_API_KEY;
    const send = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 200 }));
    const { init, log } = await import('@catch.dev/core');

    init();
    await expect(log('nowhere to file this', 'a.js')).resolves.toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });
});
