import type { LogFn } from '../logger';

/** Whether a single-frame screen capture is possible in this context. */
export function isCaptureSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  // getDisplayMedia requires a secure context (HTTPS or localhost).
  if (!window.isSecureContext) return false;
  const media = navigator.mediaDevices as MediaDevices | undefined;
  if (!media || typeof media.getDisplayMedia !== 'function') return false;
  // Mobile browsers don't implement screen capture.
  if (isProbablyMobile()) return false;
  return true;
}

function isProbablyMobile(): boolean {
  const uaData = (navigator as unknown as { userAgentData?: { mobile?: boolean } })
    .userAgentData;
  if (uaData && typeof uaData.mobile === 'boolean') return uaData.mobile;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

/**
 * Capture a single frame of the current tab via getDisplayMedia and return it as a
 * canvas (full native resolution, NOT tainted — so toBlob works even across origins).
 *
 * MUST be reached synchronously from a user gesture: the call below is the first
 * `await` in the reporter pipeline, so transient activation is still valid. Resolves
 * `null` when capture is unavailable or the user denies/cancels — the caller then
 * presents a text-only reporter.
 */
export async function captureFrame(log: LogFn): Promise<HTMLCanvasElement | null> {
  if (!isCaptureSupported()) {
    log('screenshot capture unavailable (insecure context, unsupported, or mobile)');
    return null;
  }

  let stream: MediaStream;
  try {
    // Extra hints (preferCurrentTab, selfBrowserSurface, ...) are Chromium-only and
    // ignored elsewhere; typed as any since they're not in the standard lib types.
    const constraints = {
      video: { displaySurface: 'browser' },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude',
    } as unknown as DisplayMediaStreamOptions;
    stream = await navigator.mediaDevices.getDisplayMedia(constraints);
  } catch (e) {
    log('getDisplayMedia denied or failed', e);
    return null;
  }

  try {
    return await grabFrame(stream);
  } catch (e) {
    log('failed to grab a frame', e);
    return null;
  } finally {
    // Stop immediately so the browser's "sharing" indicator doesn't linger.
    stream.getTracks().forEach((track) => track.stop());
  }
}

async function grabFrame(stream: MediaStream): Promise<HTMLCanvasElement> {
  const video = document.createElement('video');
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  // Wait for one painted frame so the canvas isn't blank.
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  const width = video.videoWidth || 1;
  const height = video.videoHeight || 1;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(video, 0, 0, width, height);
  video.srcObject = null;
  return canvas;
}
