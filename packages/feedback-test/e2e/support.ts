import type { Page } from '@playwright/test';

/** The widget's own names for its controls (`data-catchdev`). */
export const SEL = {
  launcher: '[data-catchdev="catchdev.launcher"]',
  screenshot: '[data-catchdev="catchdev.reporter.screenshot"]',
  message: '[data-catchdev="catchdev.reporter.message"]',
  send: '[data-catchdev="catchdev.reporter.send"]',
  cancel: '[data-catchdev="catchdev.reporter.cancel"]',
  undo: '[data-catchdev="catchdev.reporter.undo"]',
  clear: '[data-catchdev="catchdev.reporter.clear"]',
  removeScreenshot: '[data-catchdev="catchdev.reporter.removeScreenshot"]',
  error: '[data-catchdev="catchdev.reporter.error"]',
  contact: '[data-catchdev="catchdev.reporter.contact"]',
  success: '[data-catchdev="catchdev.reporter.success"]',
  successDone: '[data-catchdev="catchdev.reporter.success.done"]',
};

/**
 * Stand in for the browser's "share this tab" prompt, which Playwright cannot
 * click: `getDisplayMedia` answers with a stream from a canvas, so the widget
 * grabs a real frame and uploads a real image. The picture has detail in it,
 * as a page has (one flat colour encodes to a few hundred bytes), and is the
 * same every time the reporter is opened. The page counts how often the
 * screen was asked for in `window.captureRequests`.
 *
 * `noise` puts a colour of its own in every pixel, which is more than a PNG can
 * make small: what a photo is to one.
 */
export async function stubScreenCapture(
  page: Page,
  screen: { width: number; height: number; noise?: boolean } = { width: 1280, height: 800 },
): Promise<void> {
  await page.addInitScript(({ width, height, noise }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    const shade = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    shade.addColorStop(0, '#4338ca');
    shade.addColorStop(1, '#f59e0b');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#ffffff';
    ctx.font = '28px sans-serif';
    for (let line = 0; line < 20; line++) {
      ctx.fillText(`Line ${line + 1} of the page somebody was looking at`, 40, 60 + line * 36);
    }
    if (noise) {
      const pixels = ctx.createImageData(width, height);
      let seed = 1;
      for (let i = 0; i < pixels.data.length; i++) {
        seed = (seed * 48271) % 2147483647;
        pixels.data[i] = i % 4 === 3 ? 255 : (seed >> 8) & 255;
      }
      ctx.putImageData(pixels, 0, 0);
    }
    (window as any).captureRequests = 0;
    (navigator.mediaDevices as MediaDevices).getDisplayMedia = async () => {
      (window as any).captureRequests += 1;
      // A stream of its own for every request, as the browser gives one: the
      // widget stops the stream it was given once it has its frame.
      const stream = (canvas as HTMLCanvasElement & {
        captureStream(fps?: number): MediaStream;
      }).captureStream(10);
      // A stream has a frame once its canvas is painted on: one pixel, again.
      ctx.fillRect(0, 0, 1, 1);
      return stream;
    };
  }, screen);
}

/** The text of one field of a report, as it was posted. */
export function field(body: string, name: string): string | undefined {
  return new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r\\n]*)`).exec(body)?.[1];
}

/** Which of the widget's controls has the keyboard, looked for inside its shadow roots. */
export function focused(page: Page): Promise<string | null | undefined> {
  return page.evaluate(() => {
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active?.getAttribute('data-catchdev') ?? active?.id;
  });
}
