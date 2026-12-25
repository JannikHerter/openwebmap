import { type Component, fail, type Lookup, lookup, parse, unstuff } from "./jpeg-crop.ts";
import type { Rgba } from "./png.ts";

/**
 * Decodes a baseline JPEG (as jpeg-crop.ts reads them) into RGBA: for a photo that has to go
 * *under* another publisher's in one border tile (imagery-cache.ts `stack`). Everything else
 * leaves JPEGs as they are. Section numbers: ITU-T T.81.
 */

/** Where a block's coefficients belong, in the order they come (T.81 figure 5). */
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

/** The inverse DCT in one direction (T.81 A.3.3): COS[x * 8 + u]. */
const COS = Float32Array.from(
  { length: 64 },
  (_, i) =>
    ((i & 7 ? 1 : Math.SQRT1_2) / 2) * Math.cos((((i >> 3) * 2 + 1) * (i & 7) * Math.PI) / 16),
);

/** One colour component, with a plane of samples for whole MCUs. */
interface Plane {
  c: Component;
  dc: Lookup;
  ac: Lookup;
  quant: Uint16Array;
  stride: number;
  samples: Uint8ClampedArray;
  /** The DC before. */
  before: number;
}

/** The quantisation tables, in the order the coefficients come. */
function quantTables(segments: Uint8Array[]): Map<number, Uint16Array> {
  const tables = new Map<number, Uint16Array>();
  for (const segment of segments) {
    if (segment[1] !== 0xdb) continue;
    for (let at = 4; at < segment.length; ) {
      const id = segment[at++] as number;
      if (id >> 4 || at + 64 > segment.length) fail("unsupported quantisation table");
      tables.set(id & 15, Uint16Array.from(segment.subarray(at, at + 64)));
      at += 64;
    }
  }
  return tables;
}

/**
 * Whether three components are red, green and blue, not YCbCr. A JPEG doesn't say so itself; as
 * libjpeg reads it: JFIF is YCbCr, else Adobe's segment names the transform, else the ids do.
 */
function isRgb(segments: Uint8Array[], components: Component[]): boolean {
  const named = (marker: number, name: string) =>
    segments.find((s) => s[1] === marker && Buffer.from(s.subarray(4)).indexOf(name) === 0);
  if (named(0xe0, "JFIF\0")) return false;
  const adobe = named(0xee, "Adobe");
  if (adobe && adobe.length >= 16) return adobe[15] === 0;
  return String.fromCharCode(...components.map((c) => c.id)) === "RGB";
}

/** `size`: the image must be at most size × size pixels. */
export function decodeJpeg(jpeg: Uint8Array, size: number): Rgba {
  const img = parse(jpeg);
  const { width, height, components, restartInterval } = img;
  if (width < 1 || height < 1 || width > size || height > size) fail(`${width}×${height}`);
  if (components.length !== 1 && components.length !== 3) fail("unsupported components");
  if (components.length === 3 && isRgb(img.keep, components)) fail("RGB, not YCbCr");
  if (components.some(({ h, v }) => h < 1 || h > 4 || v < 1 || v > 4)) fail("bad sampling");
  // with a single component an MCU is one block, whatever its sampling factors (T.81 A.2.2)
  const parts =
    components.length === 1 ? components.map((c) => ({ ...c, h: 1, v: 1 })) : components;
  const hMax = Math.max(...parts.map((c) => c.h));
  const vMax = Math.max(...parts.map((c) => c.v));
  const cols = Math.ceil(width / (hMax * 8));
  const rows = Math.ceil(height / (vMax * 8));

  const quants = quantTables(img.keep);
  const planes = parts.map((c): Plane => {
    const dc = img.dc.get(c.td);
    const ac = img.ac.get(c.ta);
    const quant = quants.get(c.tq);
    if (!dc || !ac || !quant) return fail("table missing");
    const stride = cols * c.h * 8;
    const samples = new Uint8ClampedArray(stride * rows * c.v * 8);
    return { c, dc: lookup(dc), ac: lookup(ac), quant, stride, samples, before: 0 };
  });

  const { bits, starts } = unstuff(img.scan);
  const end = (bits.length - 8) * 8;
  let pos = 0;
  const peek16 = () => {
    const i = pos >>> 3;
    const word =
      ((bits[i] as number) << 16) | ((bits[i + 1] as number) << 8) | (bits[i + 2] as number);
    return (word >>> (8 - (pos & 7))) & 0xffff;
  };
  const symbol = (table: Lookup): number => {
    const code = table[peek16()] as number;
    if (code === 0) fail("bad code");
    pos += code >> 8;
    return code & 0xff;
  };
  /** A number of `n` bits (T.81 F.2.2.1 EXTEND). */
  const number = (n: number): number => {
    if (n === 0) return 0;
    const raw = peek16() >>> (16 - n);
    pos += n;
    return raw < 1 << (n - 1) ? raw - (1 << n) + 1 : raw;
  };

  const block = new Float32Array(64);
  for (let mcu = 0; mcu < cols * rows; mcu++) {
    if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
      pos = (starts[mcu / restartInterval] ?? fail("restart marker missing")) * 8;
      for (const plane of planes) plane.before = 0;
    }
    const mx = mcu % cols;
    const my = Math.floor(mcu / cols);
    for (const plane of planes)
      for (let i = 0; i < plane.c.h * plane.c.v; i++) {
        block.fill(0);
        const size = symbol(plane.dc);
        if (size > 11) fail("bad DC difference");
        plane.before += number(size);
        block[0] = plane.before * (plane.quant[0] as number);
        for (let k = 1; k < 64; k++) {
          const s = symbol(plane.ac);
          if (s === 0) break;
          k += s >> 4;
          if (k > 63) fail("bad AC run");
          block[ZIGZAG[k] as number] = number(s & 15) * (plane.quant[k] as number);
        }
        if (pos > end) fail("truncated");
        const x = (mx * plane.c.h + (i % plane.c.h)) * 8;
        const y = (my * plane.c.v + Math.floor(i / plane.c.h)) * 8;
        inverseDct(block, plane.samples, y * plane.stride + x, plane.stride);
      }
  }
  return { width, height, data: toRgba(planes, width, height, hMax, vMax) };
}

const half = new Float32Array(64);

/** A block's samples from its coefficients, into `out` from `at` on. */
function inverseDct(block: Float32Array, out: Uint8ClampedArray, at: number, stride: number): void {
  // the rows first; most of the lower ones have no coefficients
  for (let v = 0; v < 8; v++) {
    let any = false;
    for (let u = 0; u < 8; u++) if (block[v * 8 + u] !== 0) any = true;
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      if (any)
        for (let u = 0; u < 8; u++)
          sum += (block[v * 8 + u] as number) * (COS[x * 8 + u] as number);
      half[v * 8 + x] = sum;
    }
  }
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      let sum = 128;
      for (let v = 0; v < 8; v++) sum += (half[v * 8 + x] as number) * (COS[y * 8 + v] as number);
      out[at + y * stride + x] = sum;
    }
}

/** The planes put together, a coarser one's samples repeated; YCbCr to RGB as JFIF defines it. */
function toRgba(planes: Plane[], width: number, height: number, hMax: number, vMax: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  const [luma, blue, red] = planes;
  const sample = ({ samples, stride, c }: Plane, x: number, y: number) =>
    samples[Math.floor((y * c.v) / vMax) * stride + Math.floor((x * c.h) / hMax)] as number;
  let o = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++, o += 4) {
      const l = luma ? sample(luma, x, y) : 0;
      const cb = blue ? sample(blue, x, y) - 128 : 0;
      const cr = red ? sample(red, x, y) - 128 : 0;
      data[o] = l + 1.402 * cr;
      data[o + 1] = l - 0.344136 * cb - 0.714136 * cr;
      data[o + 2] = l + 1.772 * cb;
      data[o + 3] = 255;
    }
  return new Uint8Array(data.buffer);
}
