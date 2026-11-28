import { jest } from '@jest/globals';
import { init, identify, log } from '@catch.dev/core/browser';

// The app has not said yet whether it wants anything remembered, and code can
// run before it does: in React a child's effect runs before its parent's, so a
// component that calls identify() is ahead of the one that calls init().
describe('before init() (browser)', () => {
  it('writes nothing to storage, and does not lose the user set early', async () => {
    const send = jest.fn(async () => ({ status: 200, headers: { get: () => null } }));
    window.fetch = send as any;
    const written = jest.spyOn(Storage.prototype, 'setItem');

    identify('user-set-early');
    expect(written).not.toHaveBeenCalled();

    init('test-key', '1.0.0', 'test', 'https://ingest.example', {
      rememberVisitor: false,
    });
    await log('first event', 'a.js');
    await new Promise((resolve) => setTimeout(resolve, 0));

    // It used to be written to localStorage by identify(), wiped by init(),
    // and then missing from every event.
    expect(written).not.toHaveBeenCalled();
    expect(localStorage.getItem('catchdev.userId')).toBeNull();
    const body = JSON.parse(
      ((send.mock.calls[0] as unknown[])[1] as RequestInit).body as string,
    );
    expect(body.meta.userId).toBe('user-set-early');
    written.mockRestore();
  });
});
