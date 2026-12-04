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
 * `null` when capture is unavailable, the user denies/cancels or the browser sends no
 * picture in time — the caller then presents a text-only reporter.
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

/** How long the browser has to send the first picture of what is shared. */
const FIRST_FRAME_MS = 5_000;
/** How long what is shared then has to settle, before its picture is taken. */
const SETTLE_MS = 400;
/** How often the page is drawn anew until then. */
const REDRAW_MS = 50;

async function grabFrame(stream: MediaStream): Promise<HTMLCanvasElement> {
  const video = document.createElement('video');
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  const stopRedrawing = keepRedrawing();
  try {
    if (!(await within(FIRST_FRAME_MS, video.play()))) {
      throw new Error(`the browser sent no picture in ${FIRST_FRAME_MS / 1000} seconds`);
    }
    // On a screen that is larger than its window, Chrome scales the page up as it begins to
    // share it. The first pictures can be from the middle of that: the page small in a corner
    // and the rest black, or a part of it magnified. In 490 shares they were right 77 ms after
    // the first one at the latest, and within 200 ms where the browser draws in software.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    // Ended by the user meanwhile, it has no picture, or a black one of two by two points.
    if (!stream.active) throw new Error('the sharing ended before the picture was taken');

    const width = video.videoWidth || 1;
    const height = video.videoHeight || 1;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    ctx.drawImage(video, 0, 0, width, height);
    return canvas;
  } finally {
    stopRedrawing();
    video.srcObject = null;
  }
}

/**
 * Have the page drawn anew, again and again, until the returned function is called.
 *
 * A browser sends a picture of a shared tab when something in it is drawn anew. From a
 * page that stands still Chrome often sent none at all: the reporter never opened, the
 * launcher stayed hidden and the tab stayed shared. One line that changes between two
 * shades nobody can tell apart is enough.
 */
function keepRedrawing(): () => void {
  const line = document.createElement('div');
  Object.assign(line.style, {
    all: 'initial',
    left: '0',
    top: '0',
    display: 'block',
    width: '1px',
    height: '100%',
    minHeight: '1px',
    pointerEvents: 'none',
    zIndex: '2147483647',
  });
  // Also on a page that places everything in its <body> itself: there it would take up room.
  line.style.setProperty('position', 'fixed', 'important');
  document.body.appendChild(line);

  // It counts only where it can be seen. On a page whose <body> has a transform or a filter,
  // "fixed" is measured from the body, whose top or left may be out of view. So the line is as
  // tall as that, and moved where that isn't enough.
  const { top, right, bottom, left } = line.getBoundingClientRect();
  if (bottom <= 0 || top >= innerHeight) line.style.top = `${-top}px`;
  if (right <= 0 || left >= innerWidth) line.style.left = `${-left}px`;

  let dark = false;
  const redraw = () => {
    dark = !dark;
    line.style.backgroundColor = `rgba(127, 127, 127, ${dark ? 0.02 : 0.01})`;
  };
  redraw();
  const timer = setInterval(redraw, REDRAW_MS);
  return () => {
    clearInterval(timer);
    line.remove();
  };
}

/** Whether `work` is done within `ms`. Work that fails, fails here too. */
async function within(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}
