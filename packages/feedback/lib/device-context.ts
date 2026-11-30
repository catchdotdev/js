import { SDK_NAME, SDK_VERSION } from './sdk-info';

// Best-effort web context gathered at submit time. Every access is guarded so the
// module is safe to import in an SSR bundle (it touches no DOM at module scope).
export interface DeviceContext {
  platform: 'web';
  sdk: string;
  sdkVersion: string;
  /** The browser and its major version, then the screen: "Chrome 131 · 1512x982@2x". */
  device?: string;
  /**
   * The operating system, with its version only where it is known: "macOS 15.1",
   * "Windows 11", "Android 15". Just "macOS" or "Windows" where the browser's user
   * agent no longer says (they all freeze those versions), and nothing where even the
   * system is not known (a Mac's user agent on a touch screen: an iPad, or an iPhone
   * asking for the desktop site).
   */
  osVersion?: string;
  locale?: string;
  screenName?: string;
  time: string;
}

/** What Chromium browsers say about themselves through `navigator.userAgentData`. */
export interface UserAgentHints {
  platform?: string;
  /** e.g. "15.1.0" on macOS 15.1, "13.0.0" on Windows 11 (high entropy). */
  platformVersion?: string;
  /** Browsers with their versions, the brand of the browser among them. */
  brands?: { brand: string; version: string }[];
}

/** `navigator.userAgentData`, as far as it is used here. */
export interface NavigatorUAData {
  platform?: string;
  brands?: { brand: string; version: string }[];
  getHighEntropyValues?: (hints: string[]) => Promise<{
    platform?: string;
    platformVersion?: string;
    fullVersionList?: { brand: string; version: string }[];
  }>;
}

/**
 * The OS version and the browser's full version, which Chromium browsers give only on
 * request (and only to pages served over https), and what they give freely where the
 * request is refused.
 */
export async function readUserAgentHints(data: NavigatorUAData): Promise<UserAgentHints> {
  const free: UserAgentHints = { platform: data.platform, brands: data.brands };
  if (typeof data.getHighEntropyValues !== 'function') return free;
  try {
    const high = await data.getHighEntropyValues(['platformVersion', 'fullVersionList']);
    return {
      platform: high.platform || data.platform,
      platformVersion: high.platformVersion,
      brands: high.fullVersionList?.length ? high.fullVersionList : data.brands,
    };
  } catch {
    // Refused (a frame the hints are not allowed in).
    return free;
  }
}

let asked: Promise<void> | undefined;
let answered: UserAgentHints | undefined;

/** Ask the browser for {@link readUserAgentHints} once per page; at once where there is nothing to ask. */
export function loadUserAgentHints(): Promise<void> {
  if (!asked) {
    const data =
      typeof navigator === 'undefined'
        ? undefined
        : (navigator as unknown as { userAgentData?: NavigatorUAData }).userAgentData;
    if (data) answered = { platform: data.platform, brands: data.brands };
    asked = data
      ? readUserAgentHints(data).then((hints) => {
          answered = hints;
        })
      : Promise.resolve();
  }
  return asked;
}

/** {@link loadUserAgentHints}, but never longer than `limitMs`: a report does not wait on it. */
export async function userAgentHintsWithin(limitMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      loadUserAgentHints(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function gatherDeviceContext(hints: UserAgentHints | undefined = answered): DeviceContext {
  const ctx: DeviceContext = {
    platform: 'web',
    sdk: SDK_NAME,
    sdkVersion: SDK_VERSION,
    time: new Date().toISOString(),
  };

  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    ctx.locale = navigator.language || undefined;
    ctx.osVersion = (hints && osFromHints(hints)) || osFromUserAgent(ua, touchPoints());
    ctx.device = describeDevice(browserFromHints(hints) || browserFromUserAgent(ua));
  }

  if (typeof window !== 'undefined') {
    const path =
      typeof location !== 'undefined' ? location.pathname : '';
    const title = typeof document !== 'undefined' ? document.title : '';
    ctx.screenName = path || title || undefined;
  }

  return ctx;
}

// The browser, then the screen: the web's nearest thing to the native device model.
function describeDevice(browser: string | undefined): string | undefined {
  const parts: string[] = [];
  if (browser) parts.push(browser);
  if (typeof screen !== 'undefined' && screen.width && screen.height) {
    const dpr =
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1;
    parts.push(`${screen.width}x${screen.height}@${dpr}x`);
  }
  return parts.join(' · ') || undefined;
}

function touchPoints(): number {
  return typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
    ? navigator.maxTouchPoints
    : 0;
}

/** The OS from client hints: their version is the real one. */
export function osFromHints(hints: UserAgentHints): string | undefined {
  const platform = hints.platform;
  if (!platform) return undefined;
  const [major, minor] = (hints.platformVersion || '').split('.').map((n) => Number(n));
  const known = hints.platformVersion !== undefined && hints.platformVersion !== '' && !Number.isNaN(major);
  switch (platform) {
    case 'macOS':
      return known ? `macOS ${major}.${minor || 0}` : 'macOS';
    case 'Windows':
      // Chromium's own mapping: 13 and up is Windows 11, 1 to 10 is Windows 10, and 0
      // is something older.
      if (!known || major < 1) return 'Windows';
      return major >= 13 ? 'Windows 11' : 'Windows 10';
    case 'Android':
      return known ? `Android ${major}${minor ? `.${minor}` : ''}` : 'Android';
    case 'Chrome OS':
      return known ? `ChromeOS ${hints.platformVersion}` : 'ChromeOS';
    default:
      // Linux (whose "version" is the kernel's), and anything newer.
      return platform;
  }
}

/**
 * The OS from the user agent, without the versions browsers freeze: every browser on
 * macOS says 10.15 whatever the version, Windows 10 and 11 both say NT 10.0, Chrome on
 * Android says 10 (with a model of "K"), and Safari 26 on iOS says 18.6. There the
 * version sent is Safari's own, which on iOS is the system's: inferred, not given.
 */
export function osFromUserAgent(ua: string, maxTouchPoints = 0): string | undefined {
  let m: RegExpMatchArray | null;
  if ((m = ua.match(/Windows NT (\d+)\.(\d+)/))) {
    const older: Record<string, string> = { '6.1': '7', '6.2': '8', '6.3': '8.1' };
    const name = older[`${m[1]}.${m[2]}`];
    return name ? `Windows ${name}` : 'Windows';
  }
  if ((m = ua.match(/(?:iPhone|iPad|iPod).*? OS (\d+)_(\d+)(?:_(\d+))?/))) {
    const major = Number(m[1]);
    const minor = Number(m[2]);
    // Below 18.6 the user agent's version is the real one.
    if (major < 18 || (major === 18 && minor < 6)) {
      return `iOS ${m[1]}.${m[2]}${m[3] ? `.${m[3]}` : ''}`;
    }
    // From there on only Safari's own version tells: Safari comes with the system, and
    // from 26 on has its number. Other browsers (and apps' web views) have nothing.
    const safari = ua.match(/Version\/(\d+)\.(\d+)/);
    if (safari && Number(safari[1]) >= 26) return `iOS ${safari[1]}.${safari[2]}`;
    return 'iOS';
  }
  if (/Macintosh|Mac OS X/.test(ua)) {
    // A Mac's user agent on a touch screen: Safari on an iPad, or on an iPhone asking
    // for the desktop site. Which of the two is not known, so neither is named.
    if (maxTouchPoints > 1) return undefined;
    m = ua.match(/Mac OS X (\d+)[._](\d+)(?:[._](\d+))?/);
    if (m && Number(m[1]) === 10 && Number(m[2]) < 15) {
      return `macOS 10.${m[2]}${m[3] ? `.${m[3]}` : ''}`;
    }
    return 'macOS';
  }
  if ((m = ua.match(/Android (\d+(?:\.\d+)?)/))) {
    return /Android 10; K\)/.test(ua) ? 'Android' : `Android ${m[1]}`;
  }
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return undefined;
}

// The made-up brand Chromium adds so that sites cannot expect a fixed list
// ("Not_A Brand", "Not A(Brand", ...).
const GREASE = /Not.?A.?Brand/i;
const SHORT_NAMES: Record<string, string> = {
  'Google Chrome': 'Chrome',
  'Microsoft Edge': 'Edge',
  'Microsoft Edge WebView2': 'Edge WebView2',
};

/**
 * "Chrome 131", from client hints: the most specific brand, in whatever order they come
 * ("Microsoft Edge WebView2" over the "Microsoft Edge" beside it). Where two unrelated
 * ones are left, only the engine, Chromium, is named.
 */
export function browserFromHints(hints: UserAgentHints | undefined): string | undefined {
  const brands = (hints?.brands ?? []).filter((b) => !GREASE.test(b.brand));
  const named = brands.filter((b) => b.brand !== 'Chromium');
  // A brand whose name is part of another's is the less specific of the two.
  const specific = named.filter(
    (b) => !named.some((other) => other !== b && other.brand.includes(b.brand)),
  );
  const pick = specific.length === 1 ? specific[0] : brands.find((b) => b.brand === 'Chromium');
  if (!pick) return undefined;
  return `${SHORT_NAMES[pick.brand] ?? pick.brand} ${pick.version.split('.')[0]}`;
}

// In order: each of these also carries the names of the ones after it.
const BROWSERS: [RegExp, string][] = [
  // An app's web view on Android (Facebook's, Instagram's): Chromium, not Chrome.
  [/; wv\).*?Chrome\/(\d+)/, 'Android WebView'],
  [/Edg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
  [/OPR\/(\d+)/, 'Opera'],
  [/SamsungBrowser\/(\d+)/, 'Samsung Internet'],
  [/(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
  [/(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
  [/Version\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//, 'Safari'],
];

/** "Firefox 133", from the user agent. */
export function browserFromUserAgent(ua: string): string | undefined {
  for (const [pattern, name] of BROWSERS) {
    const m = ua.match(pattern);
    if (m) return `${name} ${m[1]}`;
  }
  return undefined;
}
