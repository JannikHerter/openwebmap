import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Canvas, Color } from "./raster.ts";

/**
 * Text for the link preview's map image, from the map's own glyphs (data/assets/fonts: signed
 * distance fields, 24 px, 3 px border, 256 characters per file, as MapLibre reads them). One
 * line, left to right, no shaping: enough for a place's name in our region's scripts; a
 * character the font lacks is left out.
 */

interface Glyph {
  bitmap: Uint8Array;
  width: number;
  height: number;
  left: number;
  top: number;
  advance: number;
}

const SIZE = 24;
const BORDER = 3;
/** Where `top` counts from: this many px above the baseline (Noto Sans at 24 px). */
const BASELINE = 25;
/** The distance field's value at the glyph's edge (MapLibre: 192 / 256). */
const EDGE = 0.75;

function varint(buf: Uint8Array, at: { i: number }): number {
  let v = 0;
  for (let shift = 1; ; shift *= 128) {
    const b = buf[at.i++];
    if (b === undefined) throw new Error("truncated glyphs");
    v += (b & 0x7f) * shift;
    if (b < 0x80) return v;
  }
}

/** Walks a protobuf message: calls `field` for each field, with its value or bytes. */
function fields(
  buf: Uint8Array,
  field: (n: number, value: number, bytes: Uint8Array | undefined) => void,
): void {
  const at = { i: 0 };
  while (at.i < buf.length) {
    const key = varint(buf, at);
    const wire = key & 7;
    if (wire === 0) field(key >> 3, varint(buf, at), undefined);
    else if (wire === 2) {
      const len = varint(buf, at);
      field(key >> 3, 0, buf.subarray(at.i, at.i + len));
      at.i += len;
    } else if (wire === 5) at.i += 4;
    else if (wire === 1) at.i += 8;
    else throw new Error(`wire type ${wire}`);
  }
}

const zigzag = (n: number) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

/** The glyphs of one range file (glyphs.proto: stacks → glyphs). */
export function decodeGlyphs(buf: Uint8Array): Map<number, Glyph> {
  const out = new Map<number, Glyph>();
  fields(buf, (n, _v, stack) => {
    if (n !== 1 || !stack) return;
    fields(stack, (m, _v2, g) => {
      if (m !== 3 || !g) return;
      let id = -1;
      const glyph: Glyph = {
        bitmap: new Uint8Array(),
        width: 0,
        height: 0,
        left: 0,
        top: 0,
        advance: 0,
      };
      fields(g, (k, value, bytes) => {
        if (k === 1) id = value;
        else if (k === 2 && bytes) glyph.bitmap = bytes;
        else if (k === 3) glyph.width = value;
        else if (k === 4) glyph.height = value;
        else if (k === 5) glyph.left = zigzag(value);
        else if (k === 6) glyph.top = zigzag(value);
        else if (k === 7) glyph.advance = value;
      });
      if (id >= 0) out.set(id, glyph);
    });
  });
  return out;
}

export class Font {
  private readonly dir: string;
  private readonly ranges = new Map<number, Promise<Map<number, Glyph>>>();

  /** `dir`: one font's folder of range files (`0-255.pbf`, …). */
  constructor(dir: string) {
    this.dir = dir;
  }

  private range(start: number): Promise<Map<number, Glyph>> {
    let r = this.ranges.get(start);
    if (!r) {
      r = readFile(join(this.dir, `${start}-${start + 255}.pbf`)).then(
        (b) => decodeGlyphs(new Uint8Array(b)),
        () => new Map<number, Glyph>(),
      );
      this.ranges.set(start, r);
    }
    return r;
  }

  /** The text's glyphs, those the font has. */
  async glyphs(text: string): Promise<Glyph[]> {
    const out: Glyph[] = [];
    for (const ch of text) {
      const cp = ch.codePointAt(0) as number;
      if (cp > 0xffff) continue;
      const g = (await this.range(cp - (cp % 256))).get(cp);
      if (g) out.push(g);
    }
    return out;
  }
}

/** The width of the glyphs at `size` px. */
export function textWidth(glyphs: Glyph[], size: number): number {
  return glyphs.reduce((w, g) => w + g.advance, 0) * (size / SIZE);
}

/**
 * Draws the glyphs at `size` px with the baseline at `y`, starting at `x`: first the halo
 * (`halo` px wide) under all of them, then the text.
 */
export function drawText(
  canvas: Canvas,
  glyphs: Glyph[],
  x: number,
  y: number,
  size: number,
  color: Color,
  halo?: { color: Color; width: number },
): void {
  const scale = size / SIZE;
  // MapLibre's edge softness (0.105 per device pixel of the 24 px field, scaled)
  const gamma = 0.105 / scale;
  const passes: Array<{ color: Color; edge: number }> = [];
  // a halo `width` px wide moves the edge out by width/scale px of the field, 1/8 of the
  // field's range per px (MapLibre: (6 - halo / fontScale) / 8)
  if (halo) passes.push({ color: halo.color, edge: Math.max(0.1, (6 - halo.width / scale) / 8) });
  passes.push({ color, edge: EDGE });
  for (const pass of passes) {
    let pen = x;
    for (const g of glyphs) {
      if (g.width > 0) drawGlyph(canvas, g, pen, y, scale, pass.color, pass.edge, gamma);
      pen += g.advance * scale;
    }
  }
}

function drawGlyph(
  canvas: Canvas,
  g: Glyph,
  penX: number,
  baseline: number,
  scale: number,
  color: Color,
  edge: number,
  gamma: number,
): void {
  const bw = g.width + 2 * BORDER;
  const bh = g.height + 2 * BORDER;
  // the bitmap's top left corner, in image pixels: `top` counts from a line BASELINE px above
  // the baseline (the font's ascender; the caps of "S", 17 px, have top -8)
  const ox = penX + (g.left - BORDER) * scale;
  const oy = baseline - (BASELINE + g.top + BORDER) * scale;
  const x0 = Math.max(0, Math.floor(ox));
  const y0 = Math.max(0, Math.floor(oy));
  const x1 = Math.min(canvas.width, Math.ceil(ox + bw * scale));
  const y1 = Math.min(canvas.height, Math.ceil(oy + bh * scale));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      // the field at the pixel's centre, bilinear
      const u = (px + 0.5 - ox) / scale - 0.5;
      const v = (py + 0.5 - oy) / scale - 0.5;
      const d = sample(g.bitmap, bw, bh, u, v) / 255;
      const alpha = smoothstep(edge - gamma, edge + gamma, d);
      if (alpha > 0) canvas.blend(px, py, color, alpha);
    }
  }
}

function sample(bitmap: Uint8Array, w: number, h: number, u: number, v: number): number {
  const x = Math.floor(u);
  const y = Math.floor(v);
  const fx = u - x;
  const fy = v - y;
  const at = (xi: number, yi: number) =>
    xi < 0 || yi < 0 || xi >= w || yi >= h ? 0 : (bitmap[yi * w + xi] ?? 0);
  return (
    (at(x, y) * (1 - fx) + at(x + 1, y) * fx) * (1 - fy) +
    (at(x, y + 1) * (1 - fx) + at(x + 1, y + 1) * fx) * fy
  );
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
