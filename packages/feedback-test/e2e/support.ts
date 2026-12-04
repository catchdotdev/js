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
 *
 * `sends` is when the picture comes. Ten times a second from the start ('at once'): on a
 * busy machine the first is now and then lost, before the widget's video is ready for it.
 * A browser may wait until something on the page is drawn anew where it can be seen
 * ('on a change'), and miss what is drawn in the first moment: Chrome often does. Where the
 * screen is larger than its window, Chrome's first picture can have the page small in a
 * corner and black beside it, until the page is drawn anew ('small at first'). Or the
 * browser never sends one ('nothing').
 */
export async function stubScreenCapture(
  page: Page,
  screen: {
    width?: number;
    height?: number;
    noise?: boolean;
    sends?: 'at once' | 'on a change' | 'small at first' | 'nothing';
  } = {},
): Promise<void> {
  await page.addInitScript(({ width = 1280, height = 800, noise, sends = 'at once' }) => {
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
    const whole = document.createElement('canvas');
    whole.width = width;
    whole.height = height;
    whole.getContext('2d')!.drawImage(canvas, 0, 0);
    (window as any).captureRequests = 0;
    (navigator.mediaDevices as MediaDevices).getDisplayMedia = async () => {
      (window as any).captureRequests += 1;
      // A stream of its own for every request, as the browser gives one: the
      // widget stops the stream it was given once it has its frame.
      const stream = (canvas as HTMLCanvasElement & {
        captureStream(fps?: number): MediaStream;
      }).captureStream(sends === 'small at first' ? 60 : 10);
      (window as any).shared = stream;
      // A stream has a frame once its canvas is painted on.
      const send = () => ctx.drawImage(whole, 0, 0);
      if (sends === 'at once') {
        send();
        const again = setInterval(() => (stream.active ? send() : clearInterval(again)), 100);
      }
      if (sends === 'small at first') {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(whole, 0, 0, width / 2, height / 2);
      }
      if (sends === 'on a change' || sends === 'small at first') {
        const inView = ({ target }: MutationRecord) => {
          const box = (target as Element).getBoundingClientRect();
          return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
        };
        const changes = new MutationObserver((records) => {
          if (records.some(inView)) send();
        });
        setTimeout(
          () => changes.observe(document.body, { subtree: true, attributeFilter: ['style'] }),
          sends === 'small at first' ? 60 : 200,
        );
      }
      return stream;
    };
  }, screen);
}

/** What became of the screen that was shared last (`window.shared`): ['live'] or ['ended']. */
export function sharing(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    ((window as any).shared as MediaStream).getTracks().map((track) => track.readyState),
  );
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

export interface Picture {
  filename: string;
  type: string;
  bytes: Buffer;
}

/** The picture in a report, as it was uploaded. */
export function pictureIn(body: Buffer): Picture {
  const head = /name="screenshot"; filename="([^"]+)"\r\nContent-Type: (\S+)\r\n\r\n/.exec(
    body.toString('latin1'),
  );
  if (!head) throw new Error('The report carries no picture');
  const from = head.index + head[0].length;
  // A part ends where the next line is the boundary the body began with.
  const boundary = body.subarray(0, body.indexOf('\r\n'));
  const to = body.indexOf(Buffer.concat([Buffer.from('\r\n'), boundary]), from);
  return { filename: head[1], type: head[2], bytes: body.subarray(from, to) };
}

/** A picture's size, and its colour at some points of it (fractions of its size). */
export function look(
  page: Page,
  picture: Picture,
  ...points: [x: number, y: number][]
): Promise<{ size: [width: number, height: number]; colours: number[][] }> {
  return page.evaluate(
    async ([encoded, type, at]) => {
      const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type }));
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const colour = ([x, y]: [number, number]) =>
        Array.from(
          ctx.getImageData(Math.round(x * image.width), Math.round(y * image.height), 1, 1).data,
        ).slice(0, 3);
      return { size: [image.width, image.height] as [number, number], colours: at.map(colour) };
    },
    [picture.bytes.toString('base64'), picture.type, points] as const,
  );
}
