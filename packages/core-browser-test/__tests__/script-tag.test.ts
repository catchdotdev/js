import { jest } from '@jest/globals';

// The script-tag build reads its settings from its own <script> element. Any
// element named "currentScript" takes that property over on `document`, so an
// attacker who can inject a harmless-looking <img> could point the SDK at
// their own server. This file sets that up before the SDK is first loaded.
describe('script-tag settings (browser)', () => {
  it('ignores an element that only pretends to be the current script', async () => {
    const impostor = document.createElement('img');
    impostor.setAttribute('name', 'currentScript');
    impostor.setAttribute('data-key', 'attacker-key');
    impostor.setAttribute('data-url', 'https://attacker.example');
    document.body.appendChild(impostor);
    // What the browser does for a named <img>: document.currentScript is the image.
    Object.defineProperty(document, 'currentScript', {
      configurable: true,
      get: () => impostor,
    });

    const send = jest.fn(async () => ({ status: 200, headers: { get: () => null } }));
    window.fetch = send as any;
    const { init, log } = await import('@catch.dev/core/browser');

    // The impostor's key is not taken up either: with no key of its own the
    // SDK sends nothing at all.
    init();
    await expect(log('before the app set a key', 'a.js')).resolves.toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send).not.toHaveBeenCalled();

    // With the app's key, events go to catch.dev and nowhere else.
    init('the-apps-key');
    await log('where does this go', 'a.js');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(send).toHaveBeenCalledTimes(1);
    const [url, request] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.catch.dev/api/v1/event');
    const body = JSON.parse(request.body as string);
    expect(body.key).toBe('the-apps-key');
    expect(JSON.stringify(body)).not.toContain('attacker');
  });
});
