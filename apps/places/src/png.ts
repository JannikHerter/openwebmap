import { crc32, deflateSync, inflateSync } from "node:zlib";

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

function unfilter(raw: Buffer, stride: number, height: number, bpp: number): Buffer {
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const v = raw[src + i] ?? 0;
      const a = i >= bpp ? (out[dst + i - bpp] ?? 0) : 0;
      const b = y > 0 ? (out[dst - stride + i] ?? 0) : 0;
      const c = y > 0 && i >= bpp ? (out[dst - stride + i - bpp] ?? 0) : 0;
      let p: number;
      switch (filter) {
        case 0:
          p = 0;
          break;
        case 1:
          p = a;
          break;
        case 2:
          p = b;
          break;
        case 3:
          p = (a + b) >> 1;
          break;
        case 4:
          p = paeth(a, b, c);
          break;
        default:
          throw new PngError(`bad filter ${filter}`);
      }
      out[dst + i] = (v + p) & 255;
    }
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
export function encodePng({ width, height, data }: Rgba): Buffer {
  let opaque = true;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      opaque = false;
      break;
    }
  }
  const stride = width * (opaque ? 3 : 4);
  const filtered = Buffer.alloc((stride + 1) * height); // filter byte 0 starts each row
  for (let y = 0, o = 0; y < height; y++) {
    o++;
    for (let p = y * width * 4, end = p + width * 4; p < end; p += 4) {
      filtered[o++] = data[p] ?? 0;
      filtered[o++] = data[p + 1] ?? 0;
      filtered[o++] = data[p + 2] ?? 0;
      if (!opaque) filtered[o++] = data[p + 3] ?? 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(filtered, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A palette image (8-bit indices into `palette`, RGB triples) → PNG. */
export function encodeIndexedPng(
  width: number,
  height: number,
  palette: Uint8Array,
  indices: Uint8Array,
): Buffer {
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++)
    rows.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 3;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("PLTE", Buffer.from(palette)),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(kind: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(kind, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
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
