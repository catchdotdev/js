import { jest } from '@jest/globals';
import { init, log } from '@catch.dev/core/browser';

// A visitor who has met no error. In a file of its own, so that no other test has
// given this browser an id.
describe('a visitor with no errors (browser)', () => {
  it('is said to be there without being given an id, and gets one with their first error', async () => {
    const send = jest.fn(async () => ({ status: 200, headers: { get: () => null } }));
    window.fetch = send as any;
    const sent = () =>
      send.mock.calls.map((call) =>
        JSON.parse(((call as unknown[])[1] as RequestInit).body as string),
      );
    init('test-key', '1.0.0', 'test', 'https://ingest.example');

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent().map((body) => body.type)).toEqual(['activity']);
    expect(localStorage).toHaveLength(0);

    await log('their first error');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const { visitorId } = sent()[1].meta;
    expect(visitorId).toMatch(/^[0-9a-f-]{36}$/);
    expect(localStorage.getItem('catchdev.visitorId')).toBe(visitorId);
  });
});
