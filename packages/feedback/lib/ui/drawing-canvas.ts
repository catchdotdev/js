// A transparent freehand drawing overlay (the web analog of PencilKit / Android's
// DrawingView). Strokes are stored NORMALIZED (0..1 of the overlay), so they stay aligned
// with the screenshot across resizes and map cleanly onto the full-resolution export.
// Live drawing is coalesced into at most one redraw per animation frame.

interface Point {
  x: number; // 0..1 of overlay width
  y: number; // 0..1 of overlay height
}

const STROKE_COLOR = '#ff3b30';
const STROKE_WIDTH = 4; // CSS px at display size

export class DrawingCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private paths: Point[][] = [];
  private active: Point[] | null = null;
  private dpr = 1;
  private rafId = 0;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    this.canvas = canvas;
    this.ctx = ctx;
    this.attach();
  }

  /** Size the backing store to the overlay's displayed size × dpr. Call after layout. */
  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
    this.cancelScheduledRedraw();
    this.redraw();
  }

  hasStrokes(): boolean {
    return this.paths.length > 0;
  }

  undo(): void {
    this.paths.pop();
    this.redraw();
  }

  clear(): void {
    this.paths = [];
    this.redraw();
  }

  /** Replay the strokes onto another context at an arbitrary target resolution. */
  replay(
    ctx: CanvasRenderingContext2D,
    targetWidth: number,
    targetHeight: number,
    lineScale: number,
  ): void {
    ctx.save();
    applyStrokeStyle(ctx, STROKE_WIDTH * lineScale);
    for (const path of this.paths) strokePath(ctx, path, targetWidth, targetHeight);
    ctx.restore();
  }

  /** Remove listeners and cancel any pending frame. Call on teardown. */
  destroy(): void {
    this.cancelScheduledRedraw();
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
  }

  private attach(): void {
    this.canvas.style.touchAction = 'none';
    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointercancel', this.onUp);
  }

  private onDown = (e: PointerEvent): void => {
    e.preventDefault();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // setPointerCapture can throw if the pointer is already gone; ignore.
    }
    this.active = [this.pointFrom(e)];
    this.scheduleRedraw();
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.active) return;
    e.preventDefault();
    this.active.push(this.pointFrom(e));
    this.scheduleRedraw();
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.active) return;
    e.preventDefault();
    if (this.active.length > 0) this.paths.push(this.active);
    this.active = null;
    this.cancelScheduledRedraw();
    this.redraw();
  };

  private pointFrom(e: PointerEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    const w = rect.width || 1;
    const h = rect.height || 1;
    return {
      x: clamp01((e.clientX - rect.left) / w),
      y: clamp01((e.clientY - rect.top) / h),
    };
  }

  // Coalesce live drawing into at most one redraw per animation frame, so a high-rate
  // pointer can't trigger more full redraws than the display actually paints.
  private scheduleRedraw(): void {
    if (this.rafId) return;
    if (typeof requestAnimationFrame === 'undefined') {
      this.redraw();
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.redraw();
    });
  }

  private cancelScheduledRedraw(): void {
    if (this.rafId && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = 0;
  }

  private redraw(): void {
    const ctx = this.ctx;
    const cssW = this.canvas.width / this.dpr;
    const cssH = this.canvas.height / this.dpr;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    applyStrokeStyle(ctx, STROKE_WIDTH);
    for (const path of this.paths) strokePath(ctx, path, cssW, cssH);
    if (this.active) strokePath(ctx, this.active, cssW, cssH);
  }
}

function applyStrokeStyle(ctx: CanvasRenderingContext2D, lineWidth: number): void {
  ctx.strokeStyle = STROKE_COLOR;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = lineWidth;
}

function strokePath(
  ctx: CanvasRenderingContext2D,
  path: Point[],
  width: number,
  height: number,
): void {
  if (path.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(path[0].x * width, path[0].y * height);
  for (let i = 1; i < path.length; i++) {
    ctx.lineTo(path[i].x * width, path[i].y * height);
  }
  // A single tap renders as a dot.
  if (path.length === 1) {
    ctx.lineTo(path[0].x * width + 0.1, path[0].y * height + 0.1);
  }
  ctx.stroke();
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
