import { gatherDeviceContext } from '../../feedback/lib/device-context';

// Override navigator.userAgent with an own property that shadows the prototype getter,
// then delete it to restore. Works in jsdom regardless of prototype configurability.
function setUserAgent(ua: string): void {
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
}

afterEach(() => {
  delete (navigator as unknown as { userAgent?: string }).userAgent;
});

describe('gatherDeviceContext', () => {
  it('reports the web platform and sdk identity', () => {
    const ctx = gatherDeviceContext();
    expect(ctx.platform).toBe('web');
    expect(ctx.sdk).toBe('catchdev-web');
    expect(ctx.time).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  });

  it('reads the locale from navigator.language', () => {
    expect(gatherDeviceContext().locale).toBe(navigator.language);
  });

  it('parses a macOS version from the user agent', () => {
    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    );
    const ctx = gatherDeviceContext();
    expect(ctx.osVersion).toBe('macOS 10.15.7');
    expect(ctx.device).toContain('macOS');
  });

  it('parses an Android version from the user agent', () => {
    setUserAgent(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
    );
    expect(gatherDeviceContext().osVersion).toBe('Android 14');
  });
});
