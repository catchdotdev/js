import type { DrawingCanvas } from './drawing-canvas';

// Stay comfortably under the backend's 8 MB screenshot cap.
const MAX_BYTES = 7.5 * 1024 * 1024;
const MAX_EDGE = 2560;

export interface EncodedImage {
  blob: Blob;
  filename: string;
}

/**
 * Flatten the screenshot + annotations into a single encoded image. Prefers webp,
 * falls back to png; if the result is over the size cap it re-encodes smaller as jpeg,
 * and gives up (returns null → text-only) if it still can't fit.
 *
 * `displayedWidth` is the screenshot's on-screen CSS width — used to scale the
 * annotation strokes (recorded in CSS px) back to the output's native resolution.
 */
export async function composeAndEncode(
  screenshot: HTMLCanvasElement,
  drawing: DrawingCanvas | null,
  displayedWidth: number,
): Promise<EncodedImage | null> {
  const fit = Math.min(1, MAX_EDGE / Math.max(screenshot.width, screenshot.height));
  const outWidth = Math.max(1, Math.round(screenshot.width * fit));
  const outHeight = Math.max(1, Math.round(screenshot.height * fit));

  const out = document.createElement('canvas');
  out.width = outWidth;
  out.height = outHeight;
  const ctx = out.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(screenshot, 0, 0, outWidth, outHeight);

  if (drawing && drawing.hasStrokes()) {
    // Strokes are normalized (0..1), so positions map straight onto the output size;
    // lineScale keeps the stroke's visual thickness consistent with the displayed size.
    const lineScale = displayedWidth > 0 ? outWidth / displayedWidth : 1;
    drawing.replay(ctx, outWidth, outHeight, lineScale);
  }

  let encoded = await encode(out, 'image/webp', 0.85);
  if (!encoded) encoded = await encode(out, 'image/png');
  if (!encoded) return null;

  if (encoded.blob.size > MAX_BYTES) {
    const jpeg = await encode(out, 'image/jpeg', 0.7);
    if (jpeg && jpeg.blob.size < encoded.blob.size) encoded = jpeg;
  }
  if (encoded.blob.size > MAX_BYTES) return null;

  return encoded;
}

function encode(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<EncodedImage | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        // Browsers that can't encode the requested type silently return png; reject
        // that here so we only accept an exact-type match (and fall back explicitly).
        if (!blob || blob.type !== type) {
          resolve(null);
          return;
        }
        resolve({ blob, filename: `screenshot.${extensionFor(type)}` });
      },
      type,
      quality,
    );
  });
}

function extensionFor(type: string): string {
  if (type === 'image/webp') return 'webp';
  if (type === 'image/jpeg') return 'jpg';
  return 'png';
}
