import {
  browserFromHints,
  browserFromUserAgent,
  gatherDeviceContext,
  osFromHints,
  osFromUserAgent,
  readUserAgentHints,
} from '../../feedback/lib/device-context';

// Override navigator.userAgent with an own property that shadows the prototype getter,
// then delete it to restore. Works in jsdom regardless of prototype configurability.
function setUserAgent(ua: string): void {
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
}

afterEach(() => {
  delete (navigator as unknown as { userAgent?: string }).userAgent;
});

// What current browsers send, as they send it.
const UA = {
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  firefoxMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefoxWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86',
  operaWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  firefoxAndroid: 'Mozilla/5.0 (Android 15; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  samsungAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  webViewAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.81 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.53.81;]',
  safariIos17:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  safariIos26:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  chromeIos26:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  firefoxIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
};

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
    // A version from before browsers froze theirs at 10.15 is the real one.
    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/14.1.2 Safari/605.1.15',
    );
    const ctx = gatherDeviceContext();
    expect(ctx.osVersion).toBe('macOS 10.14.6');
    expect(ctx.device).toContain('Safari 14');
  });

  it('parses an Android version from the user agent', () => {
    setUserAgent(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
    );
    expect(gatherDeviceContext().osVersion).toBe('Android 14');
  });

  it('names no OS version where every browser now sends a frozen one', () => {
    // Chrome on macOS 15 said "macOS 10.15.7", Firefox "macOS 10", Windows 11 said
    // "Windows NT 10.0" and Android 15 "Android 10". Better none than a wrong one.
    expect(osFromUserAgent(UA.chromeMac)).toBe('macOS');
    expect(osFromUserAgent(UA.safariMac)).toBe('macOS');
    expect(osFromUserAgent(UA.firefoxMac)).toBe('macOS');
    expect(osFromUserAgent(UA.chromeWindows)).toBe('Windows');
    expect(osFromUserAgent(UA.firefoxWindows)).toBe('Windows');
    expect(osFromUserAgent(UA.chromeAndroid)).toBe('Android');
    // Safari 26 on iOS says 18.6 whatever the system: its own version is the system's.
    expect(osFromUserAgent(UA.safariIos26)).toBe('iOS 26.1');
    // Another browser on the same phone has nothing better to go by.
    expect(osFromUserAgent(UA.chromeIos26)).toBe('iOS');
  });

  it('names no OS where it cannot tell which: a Mac\'s user agent on a touch screen', () => {
    // Safari on an iPad asks for the desktop site, and so does Safari on an iPhone when
    // the user asks for one: both send a Mac's user agent. "iPadOS" was wrong for the
    // iPhone, and nothing tells the two apart.
    expect(osFromUserAgent(UA.safariMac, 5)).toBeUndefined();
    // On a Mac (no touch) it is macOS, as before.
    expect(osFromUserAgent(UA.safariMac, 0)).toBe('macOS');
  });

  it('keeps the OS versions a user agent still says truly', () => {
    expect(osFromUserAgent(UA.firefoxAndroid)).toBe('Android 15');
    expect(osFromUserAgent(UA.samsungAndroid)).toBe('Android 14');
    expect(osFromUserAgent(UA.safariIos17)).toBe('iOS 17.5.1');
    expect(osFromUserAgent(UA.firefoxIos)).toBe('iOS 17.5');
    expect(
      osFromUserAgent('Mozilla/5.0 (Windows NT 6.1; Win64; x64; rv:115.0) Gecko/20100101 Firefox/115.0'),
    ).toBe('Windows 7');
    expect(osFromUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe(
      'Linux',
    );
  });

  it('reads the OS version from client hints where the browser gives them', () => {
    expect(osFromHints({ platform: 'macOS', platformVersion: '15.1.0' })).toBe('macOS 15.1');
    expect(osFromHints({ platform: 'macOS', platformVersion: '26.0.0' })).toBe('macOS 26.0');
    // Chromium's own rule: 13 and up is Windows 11, 1 to 10 is Windows 10.
    expect(osFromHints({ platform: 'Windows', platformVersion: '19.0.0' })).toBe('Windows 11');
    expect(osFromHints({ platform: 'Windows', platformVersion: '13.0.0' })).toBe('Windows 11');
    expect(osFromHints({ platform: 'Windows', platformVersion: '10.0.0' })).toBe('Windows 10');
    expect(osFromHints({ platform: 'Windows', platformVersion: '0.3.0' })).toBe('Windows');
    expect(osFromHints({ platform: 'Android', platformVersion: '15.0.0' })).toBe('Android 15');
    expect(osFromHints({ platform: 'Linux', platformVersion: '' })).toBe('Linux');
    // Only what was given freely: no version.
    expect(osFromHints({ platform: 'macOS' })).toBe('macOS');
    expect(osFromHints({})).toBeUndefined();
  });

  it('names the browser and its major version', () => {
    const chrome = [
      { brand: 'Google Chrome', version: '131.0.6778.86' },
      { brand: 'Chromium', version: '131.0.6778.86' },
      { brand: 'Not_A Brand', version: '24.0.0.0' },
    ];
    expect(browserFromHints({ brands: chrome })).toBe('Chrome 131');
    expect(
      browserFromHints({
        brands: [
          { brand: 'Not A(Brand', version: '99' },
          { brand: 'Microsoft Edge', version: '131' },
          { brand: 'Chromium', version: '131' },
        ],
      }),
    ).toBe('Edge 131');
    expect(browserFromHints({ brands: [{ brand: 'Chromium', version: '133' }, { brand: 'Not(A:Brand', version: '99' }] })).toBe(
      'Chromium 133',
    );
    expect(browserFromHints(undefined)).toBeUndefined();

    expect(browserFromUserAgent(UA.chromeMac)).toBe('Chrome 131');
    expect(browserFromUserAgent(UA.safariMac)).toBe('Safari 18');
    expect(browserFromUserAgent(UA.firefoxMac)).toBe('Firefox 133');
    expect(browserFromUserAgent(UA.edgeWindows)).toBe('Edge 131');
    expect(browserFromUserAgent(UA.operaWindows)).toBe('Opera 115');
    expect(browserFromUserAgent(UA.samsungAndroid)).toBe('Samsung Internet 27');
    expect(browserFromUserAgent(UA.safariIos17)).toBe('Safari 17');
    expect(browserFromUserAgent(UA.chromeIos26)).toBe('Chrome 131');
    expect(browserFromUserAgent(UA.firefoxIos)).toBe('Firefox 133');
    expect(browserFromUserAgent('curl/8.4.0')).toBeUndefined();
  });

  it("names an app's web view on Android as one, not as Chrome", () => {
    // Facebook's and Instagram's in-app browsers.
    expect(browserFromUserAgent(UA.webViewAndroid)).toBe('Android WebView 131');
    expect(osFromUserAgent(UA.webViewAndroid)).toBe('Android 14');
    expect(
      browserFromHints({
        brands: [
          { brand: 'Android WebView', version: '131' },
          { brand: 'Chromium', version: '131' },
          { brand: 'Not_A Brand', version: '24' },
        ],
      }),
    ).toBe('Android WebView 131');
  });

  it('names the most specific brand, in whatever order the brands come', () => {
    const webView2 = { brand: 'Microsoft Edge WebView2', version: '131.0.2903.70' };
    const edge = { brand: 'Microsoft Edge', version: '131.0.2903.70' };
    const chromium = { brand: 'Chromium', version: '131.0.6778.86' };
    const grease = { brand: 'Not_A Brand', version: '24.0.0.0' };
    // An app's WebView2 on Windows says it is Edge as well: it was named after
    // whichever came first.
    expect(browserFromHints({ brands: [webView2, edge, chromium, grease] })).toBe('Edge WebView2 131');
    expect(browserFromHints({ brands: [edge, webView2, chromium, grease] })).toBe('Edge WebView2 131');
    expect(browserFromHints({ brands: [grease, chromium, edge] })).toBe('Edge 131');
    // Two that have nothing to do with each other: only the engine is certain.
    expect(
      browserFromHints({ brands: [{ brand: 'Brave', version: '131' }, { brand: 'Opera', version: '115' }, chromium] }),
    ).toBe('Chromium 131');
  });

  it('sends the browser, then the screen, as the device', () => {
    setUserAgent(UA.chromeMac);
    Object.defineProperty(screen, 'width', { value: 1512, configurable: true });
    Object.defineProperty(screen, 'height', { value: 982, configurable: true });
    try {
      const ctx = gatherDeviceContext({
        platform: 'macOS',
        platformVersion: '15.1.0',
        brands: [{ brand: 'Google Chrome', version: '131.0.6778.86' }],
      });
      expect(ctx.osVersion).toBe('macOS 15.1');
      expect(ctx.device).toBe(`Chrome 131 · 1512x982@${window.devicePixelRatio || 1}x`);

      // Without client hints (Firefox, Safari): from the user agent.
      setUserAgent(UA.firefoxMac);
      const plain = gatherDeviceContext(undefined);
      expect(plain.osVersion).toBe('macOS');
      expect(plain.device).toBe(`Firefox 133 · 1512x982@${window.devicePixelRatio || 1}x`);
    } finally {
      delete (screen as unknown as { width?: number }).width;
      delete (screen as unknown as { height?: number }).height;
    }
  });
});

describe('readUserAgentHints', () => {
  const brands = [
    { brand: 'Chromium', version: '131' },
    { brand: 'Google Chrome', version: '131' },
  ];

  it('asks the browser for the OS version and its full version', async () => {
    const asked: string[][] = [];
    const hints = await readUserAgentHints({
      platform: 'macOS',
      brands,
      getHighEntropyValues: async (names) => {
        asked.push(names);
        return {
          platform: 'macOS',
          platformVersion: '15.1.0',
          fullVersionList: [{ brand: 'Google Chrome', version: '131.0.6778.86' }],
        };
      },
    });
    expect(asked).toEqual([['platformVersion', 'fullVersionList']]);
    expect(osFromHints(hints)).toBe('macOS 15.1');
    expect(browserFromHints(hints)).toBe('Chrome 131');
  });

  it('keeps what was given freely when the browser refuses the rest', async () => {
    const hints = await readUserAgentHints({
      platform: 'Windows',
      brands,
      getHighEntropyValues: async () => {
        throw new DOMException('Not allowed', 'NotAllowedError');
      },
    });
    expect(osFromHints(hints)).toBe('Windows');
    expect(browserFromHints(hints)).toBe('Chrome 131');
  });
});
