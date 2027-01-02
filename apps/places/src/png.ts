import { promisify } from "node:util";
import { crc32, deflate, deflateSync, inflateSync } from "node:zlib";

/**
 * Just enough PNG to stack aerial tiles of neighbouring publishers (imagery.ts `tileLayers`):
 * decode what the state WMS send (8-bit RGB/RGBA/grey, palettes of 1–8 bits with
 * transparency, 16-bit by its high byte; not interlaced) into RGBA, and encode RGBA.
 */

export interface Rgba {
  width: number;
  height: number;
  /** width × height × 4 bytes, not premultiplied. */
  data: Uint8Array;
}

export class PngError extends Error {}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Channels per colour type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Larger images are refused (a tile is 256²). */
const MAX_PIXELS = 4096 * 4096;

export function isPng(body: Uint8Array): boolean {
  return body.length >= 8 && SIGNATURE.equals(body.subarray(0, 8));
}

/** `size`: the image must be size × size pixels (checked before its data is inflated). */
export function decodePng(body: Uint8Array, size?: number): Rgba {
  const buf = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (!isPng(buf)) throw new PngError("not a PNG");
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = -1;
  let palette: Buffer | undefined;
  let trns: Buffer | undefined;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= buf.length; ) {
    const length = buf.readUInt32BE(at);
    const kind = buf.toString("latin1", at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + length);
    if (data.length !== length) throw new PngError("truncated");
    at += 12 + length;
    if (kind === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8] ?? 0;
      type = data[9] ?? -1;
      if (data[12] !== 0) throw new PngError("interlaced");
    } else if (kind === "PLTE") palette = data;
    else if (kind === "tRNS") trns = data;
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
  }
  const channels = CHANNELS[type];
  if (size !== undefined && (width !== size || height !== size))
    throw new PngError(`${width}×${height}, not ${size}×${size}`);
  if (!channels || width < 1 || height < 1 || width * height > MAX_PIXELS)
    throw new PngError(`unsupported PNG (type ${type}, ${width}×${height})`);
  if (![1, 2, 4, 8, 16].includes(depth) || (depth < 8 && type !== 0 && type !== 3))
    throw new PngError(`unsupported bit depth ${depth}`);
  if (type === 3 && !palette) throw new PngError("palette missing");

  const bpp = Math.max(1, (channels * depth) / 8); // bytes per pixel, for the filters
  const stride = Math.ceil((width * channels * depth) / 8);
  // no more than the image needs: a broken answer can't inflate to gigabytes
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
  if (raw.length < (stride + 1) * height) throw new PngError("image data too short");
  const rows = unfilter(raw, stride, height, bpp);
  // (RGBA already, as DWD's radar frames are)
  if (type === 6 && depth === 8)
    return { width, height, data: new Uint8Array(rows.buffer, rows.byteOffset, rows.length) };

  const out = new Uint8Array(width * height * 4);
  const maxValue = 2 ** depth - 1;
  // tRNS of grey/RGB images: the one colour that is transparent (in the image's bit depth)
  const key = (c: number) => (trns && trns.length >= c * 2 + 2 ? trns.readUInt16BE(c * 2) : -1);
  for (let y = 0; y < height; y++) {
    const row = rows.subarray(y * stride, (y + 1) * stride);
    // sample `c` of pixel `x` as stored
    const raw = (x: number, c: number): number => {
      const i = x * channels + c;
      if (depth === 8) return row[i] ?? 0;
      if (depth === 16) return row.readUInt16BE(i * 2);
      const bit = i * depth;
      return ((row[bit >> 3] ?? 0) >> (8 - depth - (bit & 7))) & maxValue;
    };
    // … scaled to 0..255
    const value = (x: number, c: number): number =>
      depth === 8 ? raw(x, c) : Math.round((raw(x, c) * 255) / maxValue);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (type === 3) {
        const i = raw(x, 0);
        out[o] = palette?.[i * 3] ?? 0;
        out[o + 1] = palette?.[i * 3 + 1] ?? 0;
        out[o + 2] = palette?.[i * 3 + 2] ?? 0;
        out[o + 3] = trns?.[i] ?? 255;
      } else if (type === 0 || type === 4) {
        const g = value(x, 0);
        out[o] = g;
        out[o + 1] = g;
        out[o + 2] = g;
        out[o + 3] = type === 4 ? value(x, 1) : raw(x, 0) === key(0) ? 0 : 255;
      } else {
        out[o] = value(x, 0);
        out[o + 1] = value(x, 1);
        out[o + 2] = value(x, 2);
        const keyed = raw(x, 0) === key(0) && raw(x, 1) === key(1) && raw(x, 2) === key(2);
        out[o + 3] = type === 6 ? value(x, 3) : keyed ? 0 : 255;
      }
    }
  }
  return { width, height, data: out };
}

/** In place (`raw` is overwritten): a row moves to the front, never past one still to be read. */
function unfilter(raw: Buffer, stride: number, height: number, bpp: number): Buffer {
  const out = raw.subarray(0, stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const end = dst + stride;
    raw.copy(out, dst, src, src + stride);
    // (a loop per filter: a radar frame has 5.6 M bytes. The first row has zeros above it.)
    if (filter === 0 || (filter === 2 && y === 0)) continue;
    const at = (i: number) => out[i] as number;
    if (filter === 1) {
      for (let i = dst + bpp; i < end; i++) out[i] = at(i) + at(i - bpp);
    } else if (filter === 2) {
      for (let i = dst; i < end; i++) out[i] = at(i) + at(i - stride);
    } else if (filter === 3 || filter === 4) {
      for (let i = dst; i < end; i++) {
        const a = i >= dst + bpp ? at(i - bpp) : 0;
        const b = y > 0 ? at(i - stride) : 0;
        const c = y > 0 && i >= dst + bpp ? at(i - stride - bpp) : 0;
        out[i] = at(i) + (filter === 3 ? (a + b) >> 1 : paeth(a, b, c));
      }
    } else throw new PngError(`bad filter ${filter}`);
  }
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * RGBA → PNG; RGB when every pixel is opaque (smaller). No row filters: the stacked tiles
 * are mostly from palette PNGs (Baden-Württemberg's, Rheinland-Pfalz's), which filters make
 * 40 % larger, and true-colour photos only gain ~10 % from them (at twice the time).
 */
export function encodePng(image: Rgba, level = 6): Buffer {
  const { head, rows } = plainRows(image);
  return assemble([head], deflateSync(rows, { level }));
}

/** The same bytes, deflated on zlib's threads instead of the event loop: for big images. */
export async function encodePngAsync(image: Rgba): Promise<Buffer> {
  const { head, rows } = plainRows(image);
  return assemble([head], await deflateAsync(rows, { level: 6 }));
}

function plainRows({ width, height, data }: Rgba): { head: Buffer; rows: Buffer } {
  let opaque = true;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      opaque = false;
      break;
    }
  }
  const stride = width * (opaque ? 3 : 4);
  const rows = Buffer.alloc((stride + 1) * height); // filter byte 0 starts each row
  for (let y = 0, o = 0; y < height; y++) {
    o++;
    const end = (y + 1) * width * 4;
    if (!opaque) {
      rows.set(data.subarray(y * width * 4, end), o);
      o += stride;
      continue;
    }
    for (let p = y * width * 4; p < end; p += 4) {
      rows[o++] = data[p] ?? 0;
      rows[o++] = data[p + 1] ?? 0;
      rows[o++] = data[p + 2] ?? 0;
    }
  }
  return { head: header(width, height, opaque ? 2 : 6), rows };
}

/** IHDR: 8 bits a sample, not interlaced. */
function header(width: number, height: number, type: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = type;
  return chunk("IHDR", ihdr);
}

function assemble(before: Buffer[], idat: Buffer): Buffer {
  return Buffer.concat([SIGNATURE, ...before, chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

/** A palette image (8-bit indices into `palette`, RGB triples) → PNG. */
export function encodeIndexedPng(
  width: number,
  height: number,
  palette: Uint8Array,
  indices: Uint8Array,
): Buffer {
  return assemble(
    [header(width, height, 3), chunk("PLTE", Buffer.from(palette))],
    deflateSync(indexedRows(width, height, indices), { level: 9 }),
  );
}

function indexedRows(width: number, height: number, indices: Uint8Array): Buffer {
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++)
    rows.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  return rows;
}

const deflateAsync = promisify(deflate) as (b: Uint8Array, o: { level: number }) => Promise<Buffer>;

/** As encodeIndexedPng, with a palette of RGBA quadruples and off the event loop. */
export async function encodeIndexedAlphaPng(
  width: number,
  height: number,
  rgba: Uint8Array,
  indices: Uint8Array,
): Promise<Buffer> {
  const colours = rgba.length / 4;
  const palette = Buffer.alloc(colours * 3);
  const alpha = Buffer.alloc(colours);
  for (let i = 0; i < colours; i++) {
    palette.set(rgba.subarray(i * 4, i * 4 + 3), i * 3);
    alpha[i] = rgba[i * 4 + 3] ?? 0;
  }
  return assemble(
    [header(width, height, 3), chunk("PLTE", palette), chunk("tRNS", alpha)],
    await deflateAsync(indexedRows(width, height, indices), { level: 6 }),
  );
}

function chunk(kind: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(kind, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** Squares this wide (px) of nothing but the collar's pure colour are no photo. */
const VOID_SIDE = 8;
/** How far from its pure colour (0–255) the collar is. */
const COLLAR_NOISE = 8;
/** How much of the photo beside it goes too (px): there it is blended with the collar. */
const COLLAR_BLEND = 2;

/**
 * Makes the white or black that a publisher paints around its photos transparent, in place:
 * squares of the pure colour, what of that colour is connected to them or to the image's
 * transparent part, and the outermost pixels of the photo. Snow, surf, roofs and shadows
 * inside a photo stay: they have no such squares (docs/data-sources/imagery.md#collars).
 * Says whether it changed anything.
 */
export function clearCollar(
  { width, height, data }: Rgba,
  colour: "white" | "black" | "both",
): boolean {
  /** 0: the pure colour. */
  const distance = (p: number) => {
    const [r = 0, g = 0, b = 0] = [data[p * 4], data[p * 4 + 1], data[p * 4 + 2]];
    if (colour === "both") return Math.min(255 - Math.min(r, g, b), Math.max(r, g, b));
    return colour === "white" ? 255 - Math.min(r, g, b) : Math.max(r, g, b);
  };
  const isVoid = (left: number, top: number) => {
    for (let y = top; y < top + VOID_SIDE; y++)
      for (let x = left; x < left + VOID_SIDE; x++) if (distance(y * width + x) > 0) return false;
    return true;
  };
  /** The transparent pixels, first those that were. */
  const clear: number[] = [];
  for (let p = 0; p < width * height; p++) if (data[p * 4 + 3] === 0) clear.push(p);
  const before = clear.length;
  const add = (p: number) => {
    data[p * 4 + 3] = 0;
    clear.push(p);
  };
  for (let y = 0; y + VOID_SIDE <= height; y += VOID_SIDE)
    for (let x = 0; x + VOID_SIDE <= width; x += VOID_SIDE) {
      const p = y * width + x;
      if (data[p * 4 + 3] !== 0 && isVoid(x, y)) add(p);
    }
  /** Adds the pixels beside `p` that are at most `most` from the colour. */
  const spread = (p: number, most: number) => {
    const x = p % width;
    for (const [next, inside] of [
      [p - 1, x > 0],
      [p + 1, x < width - 1],
      [p - width, p >= width],
      [p + width, p < width * (height - 1)],
    ] as const)
      if (inside && data[next * 4 + 3] !== 0 && distance(next) <= most) add(next);
  };
  // the list grows while it is read
  for (const p of clear) spread(p, COLLAR_NOISE);
  let from = 0;
  for (let i = 0; i < COLLAR_BLEND; i++) {
    const to = clear.length;
    for (; from < to; from++) spread(clear[from] ?? 0, 255);
  }
  return clear.length > before;
}

/** The square of `side` pixels whose left upper corner is `left`, `top`. */
export function crop({ width, data }: Rgba, left: number, top: number, side: number): Rgba {
  const out = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    const from = ((top + y) * width + left) * 4;
    out.set(data.subarray(from, from + side * 4), y * side * 4);
  }
  return { width: side, height: side, data: out };
}

/**
 * A square image drawn larger, smoothly (bilinear), as the maps draw a tile larger. The colour of
 * transparent pixels doesn't count.
 */
export function enlarge({ width, data }: Rgba, side: number): Rgba {
  const out = new Uint8Array(side * side * 4);
  // for each pixel (in both directions): the two it lies between, and how near it is to the second
  const at = Array.from({ length: side }, (_, i) => {
    const middle = ((i + 0.5) * width) / side - 0.5;
    const first = Math.floor(middle);
    return {
      first: Math.max(0, first),
      second: Math.min(width - 1, first + 1),
      near: middle - first,
    };
  });
  let o = 0;
  for (const v of at)
    for (const h of at) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const [row, col, share] of [
        [v.first, h.first, (1 - v.near) * (1 - h.near)],
        [v.first, h.second, (1 - v.near) * h.near],
        [v.second, h.first, v.near * (1 - h.near)],
        [v.second, h.second, v.near * h.near],
      ] as const) {
        const p = (row * width + col) * 4;
        const weight = share * (data[p + 3] as number);
        r += weight * (data[p] as number);
        g += weight * (data[p + 1] as number);
        b += weight * (data[p + 2] as number);
        a += weight;
      }
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round(a);
      }
      o += 4;
    }
  return { width: side, height: side, data: out };
}

/**
 * Draws the layers in order, each over the ones before ("source over"). All must have the
 * same size.
 */
export function stack(layers: Rgba[]): Rgba {
  const first = layers[0];
  if (!first) throw new PngError("nothing to stack");
  const { width, height } = first;
  const out = new Uint8Array(width * height * 4);
  for (const layer of layers) {
    if (layer.width !== width || layer.height !== height) throw new PngError("sizes differ");
    const src = layer.data;
    for (let i = 0; i < out.length; i += 4) {
      const sa = src[i + 3] ?? 0;
      if (sa === 0) continue;
      if (sa === 255) {
        out[i] = src[i] ?? 0;
        out[i + 1] = src[i + 1] ?? 0;
        out[i + 2] = src[i + 2] ?? 0;
        out[i + 3] = 255;
        continue;
      }
      const da = out[i + 3] ?? 0;
      // straight alpha: out = (src·sa + dst·da·(1 − sa)) / outA
      const oa = sa + (da * (255 - sa)) / 255;
      for (let c = 0; c < 3; c++) {
        const s = src[i + c] ?? 0;
        const d = out[i + c] ?? 0;
        out[i + c] = Math.round((s * sa + (d * da * (255 - sa)) / 255) / oa);
      }
      out[i + 3] = Math.round(oa);
    }
  }
  return { width, height, data: out };
}
