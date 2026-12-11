/**
 * Decoder for lossless WebP (VP8L, RFC 9649), the format of the terrain tiles
 * (data/tiles/terrain.pmtiles: Mapterhorn, Terrarium-encoded 512 px tiles). Node has no image
 * decoder and the terrain is all we decode, so this saves a native dependency (sharp ~30 MB).
 * Lossy WebP ("VP8 ") is not supported. Follows the RFC's section numbers; checked against
 * libwebp on real terrain tiles (docs/research/2026-12-elevation.md).
 *
 * Pixels come out as ARGB in a Uint32Array (alpha in the top byte), row by row.
 */

export interface ArgbImage {
  width: number;
  height: number;
  /** Rows decoded (`height` unless fewer were asked for); `argb` holds width × rows pixels. */
  rows: number;
  argb: Uint32Array;
}

/** Bigger images than any tile we read are refused (a broken file can't take all memory). */
const MAX_PIXELS = 4096 * 4096;

export class WebpError extends Error {}

const fail = (msg: string): never => {
  throw new WebpError(msg);
};

/** The VP8L chunk of a WebP file (simple format, or extended format with a VP8X header). */
function vp8lChunk(file: Uint8Array): Uint8Array {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const tag = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
  if (file.length < 20 || tag(0) !== "RIFF" || tag(8) !== "WEBP") fail("not a WebP file");
  let at = 12;
  while (at + 8 <= file.length) {
    const fourcc = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = file.subarray(at + 8, at + 8 + size);
    if (body.length < size) fail("truncated WebP chunk");
    if (fourcc === "VP8L") return body;
    if (fourcc === "VP8 ") fail("lossy WebP is not supported");
    at += 8 + size + (size & 1);
  }
  return fail("no VP8L chunk");
}

/** Reads bits least significant first (RFC 9649 3.2). */
class BitReader {
  /** The data and 8 zero bytes, so that reading ahead never leaves the array. */
  private readonly buf: Uint8Array;
  private readonly bits: number;
  private pos = 0;
  constructor(data: Uint8Array) {
    this.buf = new Uint8Array(data.length + 8);
    this.buf.set(data);
    this.bits = data.length * 8;
  }
  /** The next n (≤ 24) bits without consuming them; zeros past the end. */
  peek(n: number): number {
    const i = this.pos >>> 3;
    const b = this.buf;
    if (i >= b.length - 4) return 0;
    const word =
      ((b[i] as number) |
        ((b[i + 1] as number) << 8) |
        ((b[i + 2] as number) << 16) |
        ((b[i + 3] as number) << 24)) >>>
      0;
    return (word >>> (this.pos & 7)) & ((1 << n) - 1);
  }
  skip(n: number): void {
    this.pos += n;
  }
  read(n: number): number {
    const v = this.peek(n);
    this.pos += n;
    return v;
  }
  /** Past the end of the data: the stream was truncated. */
  get overrun(): boolean {
    return this.pos > this.bits;
  }
}

const FAST_BITS = 9;

/** A canonical prefix (Huffman) code, RFC 9649 3.7.2. */
interface PrefixCode {
  /** The one symbol of a code with a single leaf (read with zero bits), else -1. */
  single: number;
  /** Indexed by the next FAST_BITS bits: symbol << 4 | code length; 0 = longer code. */
  fast: Uint32Array;
  /** Codes per length, and the symbols sorted by (length, symbol): for longer codes. */
  counts: Uint16Array;
  symbols: Uint16Array;
}

function buildCode(lengths: Uint8Array): PrefixCode {
  const counts = new Uint16Array(16);
  let used = 0;
  let last = 0;
  for (let s = 0; s < lengths.length; s++) {
    const len = lengths[s] ?? 0;
    if (len) {
      counts[len] = (counts[len] ?? 0) + 1;
      used++;
      last = s;
    }
  }
  const empty = { fast: new Uint32Array(0), counts, symbols: new Uint16Array(0) };
  // a single leaf takes no bits; an empty code is treated as a single symbol 0 (3.7.2.1)
  if (used <= 1) return { single: used ? last : 0, ...empty };
  // must be a complete tree
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left = left * 2 - (counts[len] ?? 0);
    if (left < 0) fail("over-subscribed prefix code");
  }
  if (left !== 0) fail("incomplete prefix code");
  const offsets = new Uint16Array(16);
  for (let len = 1; len < 15; len++) offsets[len + 1] = (offsets[len] ?? 0) + (counts[len] ?? 0);
  const symbols = new Uint16Array(used);
  // the first code of each length (as in deflate)
  const next = new Uint32Array(16);
  let code = 0;
  for (let len = 1; len < 16; len++) {
    next[len] = code;
    code = (code + (counts[len] ?? 0)) << 1;
  }
  const fast = new Uint32Array(1 << FAST_BITS);
  for (let s = 0; s < lengths.length; s++) {
    const len = lengths[s] ?? 0;
    if (!len) continue;
    const idx = offsets[len] ?? 0;
    offsets[len] = idx + 1;
    symbols[idx] = s;
    const c = next[len] ?? 0;
    next[len] = c + 1;
    if (len <= FAST_BITS) {
      // the first bit read is the code's most significant one: store bit-reversed
      let rev = 0;
      for (let i = 0; i < len; i++) rev |= ((c >>> i) & 1) << (len - 1 - i);
      for (let k = rev; k < 1 << FAST_BITS; k += 1 << len) fast[k] = (s << 4) | len;
    }
  }
  return { single: -1, fast, counts, symbols };
}

function readSymbol(br: BitReader, code: PrefixCode): number {
  if (code.single >= 0) return code.single;
  const e = code.fast[br.peek(FAST_BITS)] ?? 0;
  if (e) {
    br.skip(e & 15);
    return e >>> 4;
  }
  // longer than FAST_BITS: bit by bit (puff's canonical decoding)
  let c = 0;
  let first = 0;
  let index = 0;
  for (let len = 1; len < 16; len++) {
    c |= br.read(1);
    const count = code.counts[len] ?? 0;
    if (c - count < first) return code.symbols[index + c - first] ?? 0;
    index += count;
    first = (first + count) << 1;
    c <<= 1;
  }
  return fail("invalid prefix code");
}

const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

/** One prefix code of a group (3.7.2.1). */
function readCode(br: BitReader, alphabet: number): PrefixCode {
  const lengths = new Uint8Array(alphabet);
  if (br.read(1)) {
    // simple code length code: one or two symbols
    const n = br.read(1) + 1;
    const s0 = br.read(br.read(1) ? 8 : 1);
    if (s0 >= alphabet) fail("symbol out of range");
    lengths[s0] = 1;
    if (n === 2) {
      const s1 = br.read(8);
      if (s1 >= alphabet) fail("symbol out of range");
      lengths[s1] = 1;
    }
    return buildCode(lengths);
  }
  const clcl = new Uint8Array(19);
  const n = 4 + br.read(4);
  for (let i = 0; i < n; i++) clcl[CODE_LENGTH_ORDER[i] ?? 0] = br.read(3);
  const clc = buildCode(clcl);
  let max = alphabet;
  if (br.read(1)) {
    max = 2 + br.read(2 + 2 * br.read(3));
    if (max > alphabet) fail("max_symbol beyond the alphabet");
  }
  let s = 0;
  let prev = 8;
  while (s < alphabet) {
    if (max-- === 0) break;
    const c = readSymbol(br, clc);
    if (c < 16) {
      lengths[s++] = c;
      if (c) prev = c;
      continue;
    }
    const repeat = c === 16 ? 3 + br.read(2) : c === 17 ? 3 + br.read(3) : 11 + br.read(7);
    if (s + repeat > alphabet) fail("code lengths beyond the alphabet");
    lengths.fill(c === 16 ? prev : 0, s, s + repeat);
    s += repeat;
  }
  return buildCode(lengths);
}

/** Green (+ length + cache), red, blue, alpha, distance. */
type Group = [PrefixCode, PrefixCode, PrefixCode, PrefixCode, PrefixCode];

function readGroup(br: BitReader, cacheBits: number): Group {
  const green = 256 + 24 + (cacheBits ? 1 << cacheBits : 0);
  return [
    readCode(br, green),
    readCode(br, 256),
    readCode(br, 256),
    readCode(br, 256),
    readCode(br, 40),
  ];
}

function readCacheBits(br: BitReader): number {
  if (!br.read(1)) return 0;
  const bits = br.read(4);
  if (bits < 1 || bits > 11) fail("bad color cache size");
  return bits;
}

/** (dx, dy) of the 120 short distance codes (3.6.2.2, Figure 20). */
// biome-ignore format: the RFC's table
const DISTANCE_MAP = [
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3,
  -1, 3, 3, 1, -3, 1, 2, 3, -2, 3, 3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3,
  2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0, 1, 5, -1, 5, 5, 1, -5, 1, 2, 5,
  -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1,
  2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7,
  -1, 7, 5, 5, -5, 5, 7, 1, -7, 1, 4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7,
  7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4, -7, 4, 8, 1, 8, 2, 6, 6, -6, 6,
  8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7, -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
];

/** A length or distance from its prefix symbol and extra bits (3.6.2.2). */
function lz77Value(br: BitReader, prefix: number): number {
  if (prefix < 4) return prefix + 1;
  const extra = (prefix - 2) >> 1;
  return ((2 + (prefix & 1)) << extra) + br.read(extra) + 1;
}

interface EntropyImage {
  bits: number;
  width: number;
  data: Uint32Array;
}

/** The LZ77-coded pixels of an image (3.7.2.3). */
function decodePixels(
  br: BitReader,
  width: number,
  height: number,
  groups: Group[],
  cacheBits: number,
  entropy?: EntropyImage,
  rows = height,
): Uint32Array {
  const total = width * height;
  // the first `rows` rows only: a backward reference may still reach past them
  const end = width * rows;
  const out = new Uint32Array(total);
  const cache = new Uint32Array(cacheBits ? 1 << cacheBits : 0);
  const shift = 32 - cacheBits;
  const blockMask = entropy ? (1 << entropy.bits) - 1 : -1;
  let pos = 0;
  let x = 0;
  let y = 0;
  let cached = 0;
  let group = groups[0] ?? fail("no prefix codes");
  // the group of the block at (x, y): looked up at block starts and after backward references
  let lookup = !!entropy;
  while (pos < end) {
    if (lookup && entropy) {
      const meta =
        ((entropy.data[(y >> entropy.bits) * entropy.width + (x >> entropy.bits)] ?? 0) >> 8) &
        0xffff;
      group = groups[meta] ?? fail("bad meta prefix code");
    }
    const s = readSymbol(br, group[0]);
    if (s < 256) {
      const red = readSymbol(br, group[1]);
      const blue = readSymbol(br, group[2]);
      const alpha = readSymbol(br, group[3]);
      out[pos++] = ((alpha << 24) | (red << 16) | (s << 8) | blue) >>> 0;
      if (++x === width) {
        x = 0;
        y++;
      }
      lookup = (x & blockMask) === 0;
    } else if (s < 280) {
      const length = lz77Value(br, s - 256);
      const code = lz77Value(br, readSymbol(br, group[4]));
      let dist: number;
      if (code > 120) dist = code - 120;
      else {
        const i = (code - 1) * 2;
        dist = Math.max(1, (DISTANCE_MAP[i] ?? 0) + (DISTANCE_MAP[i + 1] ?? 0) * width);
      }
      if (dist > pos || pos + length > total) fail("backward reference out of range");
      out.copyWithin(pos, pos - dist, pos - dist + Math.min(length, dist));
      // overlapping (dist < length): repeat the pattern
      for (let k = dist; k < length; k++) out[pos + k] = out[pos + k - dist] ?? 0;
      pos += length;
      x += length;
      while (x >= width) {
        x -= width;
        y++;
      }
      lookup = !!entropy;
    } else {
      const key = s - 280;
      if (key >= cache.length) fail("color cache index out of range");
      out[pos++] = cache[key] ?? 0;
      if (++x === width) {
        x = 0;
        y++;
      }
      lookup = (x & blockMask) === 0;
    }
    if (cacheBits) {
      for (; cached < pos; cached++) {
        const px = out[cached] ?? 0;
        cache[Math.imul(px, 0x1e35a7bd) >>> shift] = px;
      }
    }
    if (br.overrun) fail("truncated WebP data");
  }
  return end < total ? out.subarray(0, end) : out;
}

/** An image without transforms or meta prefix codes: transform data, palettes, entropy images. */
function decodeEntropyImage(br: BitReader, width: number, height: number): Uint32Array {
  const cacheBits = readCacheBits(br);
  return decodePixels(br, width, height, [readGroup(br, cacheBits)], cacheBits);
}

/** The main image (its first `rows` rows): color cache, meta prefix codes, pixels (3.7.2.2). */
function decodeArgbImage(br: BitReader, width: number, height: number, rows: number): Uint32Array {
  const cacheBits = readCacheBits(br);
  let entropy: EntropyImage | undefined;
  let count = 1;
  if (br.read(1)) {
    const bits = br.read(3) + 2;
    const w = divUp(width, 1 << bits);
    const data = decodeEntropyImage(br, w, divUp(height, 1 << bits));
    for (const p of data) count = Math.max(count, ((p >> 8) & 0xffff) + 1);
    entropy = { bits, width: w, data };
  }
  const groups: Group[] = [];
  for (let i = 0; i < count; i++) groups.push(readGroup(br, cacheBits));
  return decodePixels(br, width, height, groups, cacheBits, entropy, rows);
}

const divUp = (a: number, b: number) => Math.floor((a + b - 1) / b);

/** Per-channel sum modulo 256. */
const add = (a: number, b: number) =>
  (((((a & 0xff00ff00) >>> 0) + ((b & 0xff00ff00) >>> 0)) & 0xff00ff00) |
    (((a & 0x00ff00ff) + (b & 0x00ff00ff)) & 0x00ff00ff)) >>>
  0;
/** Per-channel floor((a + b) / 2). */
const avg = (a: number, b: number) => ((((a ^ b) & 0xfefefefe) >>> 1) + ((a & b) >>> 0)) >>> 0;
const ch = (p: number, shift: number) => (p >>> shift) & 0xff;
const clamp = (v: number) => Math.max(0, Math.min(255, v));

function select(l: number, t: number, tl: number): number {
  let pl = 0;
  let pt = 0;
  for (let s = 0; s < 32; s += 8) {
    pl += Math.abs(ch(t, s) - ch(tl, s));
    pt += Math.abs(ch(l, s) - ch(tl, s));
  }
  return pl < pt ? l : t;
}

function clampFull(a: number, b: number, c: number): number {
  let out = 0;
  for (let s = 0; s < 32; s += 8) out |= clamp(ch(a, s) + ch(b, s) - ch(c, s)) << s;
  return out >>> 0;
}

function clampHalf(a: number, b: number): number {
  let out = 0;
  for (let s = 0; s < 32; s += 8) {
    const x = ch(a, s);
    out |= clamp(x + Math.trunc((x - ch(b, s)) / 2)) << s;
  }
  return out >>> 0;
}

function predict(mode: number, l: number, t: number, tr: number, tl: number): number {
  switch (mode) {
    case 1:
      return l;
    case 2:
      return t;
    case 3:
      return tr;
    case 4:
      return tl;
    case 5:
      return avg(avg(l, tr), t);
    case 6:
      return avg(l, tl);
    case 7:
      return avg(l, t);
    case 8:
      return avg(tl, t);
    case 9:
      return avg(t, tr);
    case 10:
      return avg(avg(l, tl), avg(t, tr));
    case 11:
      return select(l, t, tl);
    case 12:
      return clampFull(l, t, tl);
    case 13:
      return clampHalf(avg(l, t), tl);
    default:
      return 0xff000000;
  }
}

interface Transform {
  type: number;
  /** Image width the transform applies to (for color indexing: the unpacked width). */
  width: number;
  bits: number;
  data: Uint32Array;
}

/** Inverse predictor transform, in place (3.5.1). */
function unpredict(px: Uint32Array, width: number, height: number, t: Transform): void {
  const blocks = divUp(width, 1 << t.bits);
  // top row: L (the first pixel: black), left column: T
  px[0] = add(px[0] ?? 0, 0xff000000);
  for (let x = 1; x < width; x++) px[x] = add(px[x] ?? 0, px[x - 1] ?? 0);
  for (let y = 1; y < height; y++) {
    const row = y * width;
    px[row] = add(px[row] ?? 0, px[row - width] ?? 0);
    const modes = (y >> t.bits) * blocks;
    for (let x0 = 1; x0 < width; ) {
      const x1 = Math.min(width, ((x0 >> t.bits) + 1) << t.bits);
      const mode = ((t.data[modes + (x0 >> t.bits)] ?? 0) >> 8) & 0xf;
      const end = row + x1;
      // on the rightmost column, TR is the leftmost pixel of the current row: i - width + 1
      switch (mode) {
        case 1:
          for (let i = row + x0; i < end; i++) px[i] = add(px[i] ?? 0, px[i - 1] ?? 0);
          break;
        case 2:
          for (let i = row + x0; i < end; i++) px[i] = add(px[i] ?? 0, px[i - width] ?? 0);
          break;
        case 3:
          for (let i = row + x0; i < end; i++) px[i] = add(px[i] ?? 0, px[i - width + 1] ?? 0);
          break;
        case 4:
          for (let i = row + x0; i < end; i++) px[i] = add(px[i] ?? 0, px[i - width - 1] ?? 0);
          break;
        default:
          for (let i = row + x0; i < end; i++)
            px[i] = add(
              px[i] ?? 0,
              predict(
                mode,
                px[i - 1] ?? 0,
                px[i - width] ?? 0,
                px[i - width + 1] ?? 0,
                px[i - width - 1] ?? 0,
              ),
            );
      }
      x0 = x1;
    }
  }
}

const int8 = (v: number) => (v << 24) >> 24;

/** Inverse color transform, in place (3.5.2). */
function uncolor(px: Uint32Array, width: number, height: number, t: Transform): void {
  const blocks = divUp(width, 1 << t.bits);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const elements = (y >> t.bits) * blocks;
    for (let x0 = 0; x0 < width; ) {
      const x1 = Math.min(width, ((x0 >> t.bits) + 1) << t.bits);
      const e = t.data[elements + (x0 >> t.bits)] ?? 0;
      const greenToRed = int8(e & 0xff);
      const greenToBlue = int8(ch(e, 8));
      const redToBlue = int8(ch(e, 16));
      for (let i = row + x0; i < row + x1; i++) {
        const p = px[i] ?? 0;
        const green = int8(ch(p, 8));
        const red = (ch(p, 16) + ((greenToRed * green) >> 5)) & 0xff;
        const blue =
          (ch(p, 0) + ((greenToBlue * green) >> 5) + ((redToBlue * int8(red)) >> 5)) & 0xff;
        px[i] = ((p & 0xff00ff00) | (red << 16) | blue) >>> 0;
      }
      x0 = x1;
    }
  }
}

/** Inverse subtract-green transform, in place (3.5.3). */
function addGreen(px: Uint32Array): void {
  for (let i = 0; i < px.length; i++) {
    const p = px[i] ?? 0;
    const g = ch(p, 8);
    px[i] = ((p & 0xff00ff00) | (((ch(p, 16) + g) & 0xff) << 16) | ((ch(p, 0) + g) & 0xff)) >>> 0;
  }
}

/** Inverse color indexing transform: palette lookup, unpacking bundled pixels (3.5.4). */
function unindex(px: Uint32Array, width: number, height: number, t: Transform): Uint32Array {
  const palette = new Uint32Array(256);
  palette.set(t.data.subarray(0, 256));
  const packed = divUp(width, 1 << t.bits);
  const bpp = 8 >> t.bits;
  const mask = (1 << bpp) - 1;
  const xmask = (1 << t.bits) - 1;
  const out = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const g = ch(px[y * packed + (x >> t.bits)] ?? 0, 8);
      out[y * width + x] = palette[(g >> ((x & xmask) * bpp)) & mask] ?? 0;
    }
  }
  return out;
}

/** Width and height from the header, without decoding. */
export function webpSize(file: Uint8Array): { width: number; height: number } {
  const chunk = vp8lChunk(file);
  if (chunk[0] !== 0x2f) fail("bad VP8L signature");
  const br = new BitReader(chunk.subarray(1, 5));
  return { width: br.read(14) + 1, height: br.read(14) + 1 };
}

/**
 * `maxRows`: decode only the top rows (a pixel needs all rows above it: the format predicts
 * and copies from them), e.g. for one height lookup.
 */
export function decodeWebpLossless(
  file: Uint8Array,
  maxRows = Number.POSITIVE_INFINITY,
): ArgbImage {
  const chunk = vp8lChunk(file);
  if (chunk[0] !== 0x2f) fail("bad VP8L signature");
  const br = new BitReader(chunk.subarray(1));
  const width = br.read(14) + 1;
  const height = br.read(14) + 1;
  br.read(1); // alpha_is_used: a hint only
  if (br.read(3) !== 0) fail("unknown VP8L version");
  if (width * height > MAX_PIXELS) fail("image too large");
  const rows = Math.max(1, Math.min(height, Math.floor(maxRows)));

  const transforms: Transform[] = [];
  let xsize = width;
  while (br.read(1)) {
    const type = br.read(2);
    if (transforms.some((t) => t.type === type)) fail("transform used twice");
    if (type === 0 || type === 1) {
      const bits = br.read(3) + 2;
      const data = decodeEntropyImage(br, divUp(xsize, 1 << bits), divUp(height, 1 << bits));
      transforms.push({ type, width: xsize, bits, data });
    } else if (type === 2) {
      transforms.push({ type, width: xsize, bits: 0, data: new Uint32Array(0) });
    } else {
      const size = br.read(8) + 1;
      const data = decodeEntropyImage(br, size, 1);
      // the palette is delta-coded
      for (let i = 1; i < size; i++) data[i] = add(data[i] ?? 0, data[i - 1] ?? 0);
      const bits = size <= 2 ? 3 : size <= 4 ? 2 : size <= 16 ? 1 : 0;
      transforms.push({ type, width: xsize, bits, data });
      xsize = divUp(xsize, 1 << bits);
    }
  }

  let px = decodeArgbImage(br, xsize, height, rows);
  for (let k = transforms.length - 1; k >= 0; k--) {
    const t = transforms[k] as Transform;
    if (t.type === 0) unpredict(px, t.width, rows, t);
    else if (t.type === 1) uncolor(px, t.width, rows, t);
    else if (t.type === 2) addGreen(px);
    else px = unindex(px, t.width, rows, t);
  }
  return { width, height, rows, argb: px };
}
