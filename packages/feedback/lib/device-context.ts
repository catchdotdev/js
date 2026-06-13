import { SDK_NAME, SDK_VERSION } from './sdk-info';

// Best-effort web context gathered at submit time. Every access is guarded so the
// module is safe to import in an SSR bundle (it touches no DOM at module scope).
export interface DeviceContext {
  platform: 'web';
  sdk: string;
  sdkVersion: string;
  device?: string;
  osVersion?: string;
  locale?: string;
  screenName?: string;
  time: string;
}

export function gatherDeviceContext(): DeviceContext {
  const ctx: DeviceContext = {
    platform: 'web',
    sdk: SDK_NAME,
    sdkVersion: SDK_VERSION,
    time: new Date().toISOString(),
  };

  if (typeof navigator !== 'undefined') {
    ctx.locale = navigator.language || undefined;
    ctx.osVersion = parseOsVersion(navigator.userAgent || '');
    ctx.device = describeDevice();
  }

  if (typeof window !== 'undefined') {
    const path =
      typeof location !== 'undefined' ? location.pathname : '';
    const title = typeof document !== 'undefined' ? document.title : '';
    ctx.screenName = path || title || undefined;
  }

  return ctx;
}

// A compact "OS · screen" descriptor — the web analog of the native device model.
function describeDevice(): string | undefined {
  const parts: string[] = [];

  const uaData = (navigator as unknown as { userAgentData?: { platform?: string } })
    .userAgentData;
  const platform = uaData?.platform || parsePlatform(navigator.userAgent || '');
  if (platform) parts.push(platform);

  if (typeof screen !== 'undefined' && screen.width && screen.height) {
    const dpr =
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1;
    parts.push(`${screen.width}x${screen.height}@${dpr}x`);
  }

  const desc = parts.join(' ').trim();
  return desc || navigator.userAgent || undefined;
}

function parsePlatform(ua: string): string | undefined {
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return undefined;
}

function parseOsVersion(ua: string): string | undefined {
  let m: RegExpMatchArray | null;
  if ((m = ua.match(/Windows NT ([0-9.]+)/))) return `Windows NT ${m[1]}`;
  if ((m = ua.match(/Mac OS X ([0-9_]+)/))) return `macOS ${m[1].replace(/_/g, '.')}`;
  if ((m = ua.match(/Android ([0-9.]+)/))) return `Android ${m[1]}`;
  if ((m = ua.match(/(?:iPhone|iPad)(?: OS)? ([0-9_]+)/)))
    return `iOS ${m[1].replace(/_/g, '.')}`;
  if ((m = ua.match(/CrOS \S+ ([0-9.]+)/))) return `ChromeOS ${m[1]}`;
  return undefined;
}
