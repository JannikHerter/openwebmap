import type { Rgba } from "../png.ts";

/**
 * A small anti-aliased rasteriser for the link preview's map image: fills polygons and strokes
 * lines (round joins and caps) onto an RGBA image, one paint at a time. Coverage comes from
 * the signed area every edge adds to the pixels on its right (as font-rs does for glyphs), so
 * a polygon's holes, wound the other way, cut themselves out. Shapes of one paint add up and
 * are clamped, so the pieces of a stroke (quads and circles, all wound one way) don't darken
 * where they overlap.
 */

export type Point = [number, number];
export type Color = [number, number, number];

export function hex(color: string): Color {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) throw new Error(`not a colour: ${color}`);
  return [parseInt(m[1] as string, 16), parseInt(m[2] as string, 16), parseInt(m[3] as string, 16)];
}

export class Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  /** Area per pixel for the paint being drawn; one spare column on the right. */
  private readonly acc: Float32Array;
  /** First edge in each row. Everything before it still has zero coverage. */
  private readonly first: Uint32Array;
  private readonly stride: number;

  constructor(width: number, height: number, background: Color) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = background[0];
      this.data[i + 1] = background[1];
      this.data[i + 2] = background[2];
      this.data[i + 3] = 255;
    }
    this.stride = width + 1;
    this.acc = new Float32Array(this.stride * height);
    this.first = new Uint32Array(height).fill(width);
  }

  image(): Rgba {
    return { width: this.width, height: this.height, data: this.data };
  }

  /** Fills rings (non-zero by their summed winding: holes wound the other way) with one colour. */
  fill(rings: Iterable<Point[]>, color: Color, opacity = 1): void {
    for (const ring of rings) this.ring(ring);
    this.paint(color, opacity);
  }

  /**
   * Strokes lines `width` pixels wide with round joins and caps, all in one colour (where two
   * lines cross, the colour is laid once). `dash`: on and off lengths in pixels.
   */
  stroke(
    lines: Iterable<Point[]>,
    width: number,
    color: Color,
    opacity = 1,
    dash?: number[],
  ): void {
    const r = width / 2;
    if (r <= 0) return;
    for (const line of lines)
      for (const piece of dash ? dashed(line, dash) : [line]) this.strokeLine(piece, r);
    this.paint(color, opacity);
  }

  /** Adds a filled circle to the paint being drawn (drawn with the next `fill` or `stroke`). */
  circle(cx: number, cy: number, r: number): void {
    if (cy + r <= 0 || cy - r >= this.height || cx - r >= this.width) return;
    const n = Math.max(8, Math.min(48, Math.ceil(r * 2)));
    const ring: Point[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * 2 * Math.PI;
      ring.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    this.ring(ring);
  }

  /** Adds a ring to the paint being drawn. */
  ring(ring: Point[]): void {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1] as Point;
      const b = ring[i] as Point;
      this.edge(a[0], a[1], b[0], b[1]);
    }
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first && last && (first[0] !== last[0] || first[1] !== last[1]))
      this.edge(last[0], last[1], first[0], first[1]);
  }

  /** Lays `color` over one pixel with `alpha` (0 … 1). */
  blend(x: number, y: number, color: Color, alpha: number): void {
    const i = (y * this.width + x) * 4;
    const d = this.data;
    d[i] = Math.round((d[i] as number) + (color[0] - (d[i] as number)) * alpha);
    d[i + 1] = Math.round((d[i + 1] as number) + (color[1] - (d[i + 1] as number)) * alpha);
    d[i + 2] = Math.round((d[i + 2] as number) + (color[2] - (d[i + 2] as number)) * alpha);
  }

  /** Lays what was added since the last paint in `color`, and clears it. */
  paint(color: Color, opacity = 1): void {
    const { width, height, stride, acc, data, first } = this;
    for (let y = 0; y < height; y++) {
      const start = first[y] as number;
      if (start === width) continue;
      first[y] = width;
      let sum = 0;
      const row = y * stride;
      for (let x = start; x < width; x++) {
        sum += acc[row + x] as number;
        acc[row + x] = 0;
        const cover = Math.min(1, Math.abs(sum)) * opacity;
        if (cover < 1 / 512) continue;
        const i = (y * width + x) * 4;
        data[i] = Math.round((data[i] as number) + (color[0] - (data[i] as number)) * cover);
        data[i + 1] = Math.round(
          (data[i + 1] as number) + (color[1] - (data[i + 1] as number)) * cover,
        );
        data[i + 2] = Math.round(
          (data[i + 2] as number) + (color[2] - (data[i + 2] as number)) * cover,
        );
      }
      acc[row + width] = 0;
    }
  }

  private strokeLine(line: Point[], r: number): void {
    // one winding for every piece: quads as left side forward, right side back, which with y
    // pointing down is the same turn as the circles
    for (let i = 1; i < line.length; i++) {
      const [x0, y0] = line[i - 1] as Point;
      const [x1, y1] = line[i] as Point;
      if (
        Math.max(y0, y1) + r <= 0 ||
        Math.min(y0, y1) - r >= this.height ||
        Math.min(x0, x1) - r >= this.width
      )
        continue;
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len === 0) continue;
      const nx = (-(y1 - y0) / len) * r;
      const ny = ((x1 - x0) / len) * r;
      this.ring([
        [x0 - nx, y0 - ny],
        [x1 - nx, y1 - ny],
        [x1 + nx, y1 + ny],
        [x0 + nx, y0 + ny],
      ]);
    }
    for (const [x, y] of line) this.circle(x, y, r);
  }

  /** Adds an edge's signed area to the pixels it passes and to its right (in that row). */
  private edge(ax: number, ay: number, bx: number, by: number): void {
    if (ay === by) return;
    const dir = ay < by ? 1 : -1;
    const [x0, y0, x1, y1] = ay < by ? [ax, ay, bx, by] : [bx, by, ax, ay];
    const { width, height, stride, acc } = this;
    // Keep edges off the left side. They contribute to every pixel in the row.
    if (y1 <= 0 || y0 >= height || (x0 >= width && x1 >= width)) return;
    const dxdy = (x1 - x0) / (y1 - y0);
    const top = Math.max(0, y0);
    let x = x0 + (top - y0) * dxdy;
    const clamp = (v: number) => Math.max(0, Math.min(width, v));
    for (let y = Math.floor(top); y < Math.min(height, Math.ceil(y1)); y++) {
      const dy = Math.min(y + 1, y1) - Math.max(y, y0);
      const xnext = x + dxdy * dy;
      const d = dy * dir;
      const a = clamp(Math.min(x, xnext));
      const b = clamp(Math.max(x, xnext));
      x = xnext;
      if (a === width) continue;
      const row = y * stride;
      const ai = Math.floor(a);
      const bi = Math.ceil(b);
      if (ai < (this.first[y] as number)) this.first[y] = ai;
      if (bi <= ai + 1) {
        // within one pixel: its share is the part of it right of the edge's middle
        const mid = (a + b) / 2 - ai;
        acc[row + ai] = (acc[row + ai] as number) + d * (1 - mid);
        acc[row + ai + 1] = (acc[row + ai + 1] as number) + d * mid;
      } else {
        // across pixels ai … bi-1: a triangle in the first, a trapezoid in each between, the
        // rest in the last
        const s = 1 / (b - a);
        const af = a - ai;
        const a0 = 0.5 * s * (1 - af) * (1 - af);
        const bf = b - bi + 1;
        const am = 0.5 * s * bf * bf;
        acc[row + ai] = (acc[row + ai] as number) + d * a0;
        if (bi === ai + 2) acc[row + ai + 1] = (acc[row + ai + 1] as number) + d * (1 - a0 - am);
        else {
          const a1 = s * (1.5 - af);
          acc[row + ai + 1] = (acc[row + ai + 1] as number) + d * (a1 - a0);
          for (let xi = ai + 2; xi < bi - 1; xi++)
            acc[row + xi] = (acc[row + xi] as number) + d * s;
          const a2 = a1 + (bi - ai - 3) * s;
          acc[row + bi - 1] = (acc[row + bi - 1] as number) + d * (1 - a2 - am);
        }
        acc[row + bi] = (acc[row + bi] as number) + d * am;
      }
    }
  }
}

/** The "on" pieces of a line for a dash pattern (on, off, on, …, in pixels). */
export function dashed(line: Point[], dash: number[]): Point[][] {
  const total = dash.reduce((s, v) => s + v, 0);
  if (total <= 0 || dash.length < 2) return [line];
  const out: Point[][] = [];
  let k = 0;
  let left = dash[0] as number;
  let on = true;
  let piece: Point[] = line[0] ? [line[0]] : [];
  for (let i = 1; i < line.length; i++) {
    let [x0, y0] = line[i - 1] as Point;
    const [x1, y1] = line[i] as Point;
    let len = Math.hypot(x1 - x0, y1 - y0);
    while (len > left) {
      const t = left / len;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t;
      if (on) {
        piece.push([x, y]);
        out.push(piece);
      }
      piece = [[x, y]];
      on = !on;
      len -= left;
      x0 = x;
      y0 = y;
      k = (k + 1) % dash.length;
      left = dash[k] as number;
    }
    left -= len;
    piece.push([x1, y1]);
  }
  if (on && piece.length > 1) out.push(piece);
  return out;
}
