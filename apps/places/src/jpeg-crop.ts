/**
 * Cuts a JPEG into tiles without decoding its pixels, as `jpegtran -crop` does: the photo's
 * DCT coefficients go into new JPEGs with the same quantisation tables, so a tile cut from a
 * publisher's larger image (imagery-cache.ts) has exactly the quality the publisher sent.
 * Reads baseline JPEGs with one scan, what most state WMS send; anything else (progressive,
 * a size that doesn't divide into the tiles) is a JpegError. Section numbers: ITU-T T.81.
 *
 * Only the first coefficient of a block (DC) depends on the block before it, so it is written
 * anew; the bits of all others are copied as they are.
 */

export class JpegError extends Error {}

export const fail = (msg: string): never => {
  throw new JpegError(msg);
};

export interface Component {
  id: number;
  /** Sampling factors (blocks per MCU) and quantisation table. */
  h: number;
  v: number;
  tq: number;
  /** Huffman tables: DC and AC. */
  td: number;
  ta: number;
}

/** A Huffman table: for the next 16 bits, the code's length << 8 | its symbol (0: no code). */
export type Lookup = Uint16Array;

/**
 * The DC tables of T.81 K.3.1 (luminance, chrominance): counts of codes per length, then the
 * symbols. The tiles use these, as a publisher's own table may lack a code that the first
 * block of a tile's row needs (many send tables made for each image).
 */
const DC_TABLES = [
  [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
].map((t) => Uint8Array.from(t));

/** Calls `each` with every code of a DHT table (16 counts, then the symbols; T.81 C.2). */
function eachCode(
  table: Uint8Array,
  each: (symbol: number, code: number, length: number) => void,
): void {
  let code = 0;
  let at = 16;
  for (let length = 1; length <= 16; length++) {
    for (let i = table[length - 1] as number; i > 0; i--) {
      if (code >= 1 << length) fail("bad Huffman table");
      each(table[at++] as number, code++, length);
    }
    code <<= 1;
  }
}

export function lookup(table: Uint8Array): Lookup {
  const out = new Uint16Array(1 << 16);
  eachCode(table, (symbol, code, length) => {
    const from = code << (16 - length);
    out.fill((length << 8) | symbol, from, from + (1 << (16 - length)));
  });
  return out;
}

/** Codes by symbol: length << 16 | code. */
function encoder(table: Uint8Array): Uint32Array {
  const out = new Uint32Array(256);
  eachCode(table, (symbol, code, length) => {
    out[symbol] = (length << 16) | code;
  });
  return out;
}

const DC_CODES = DC_TABLES.map(encoder);

/** More before the image data isn't a map tile, and every tile cut from it would carry it along. */
const MAX_HEADER_BYTES = 256 * 1024;
const MAX_SEGMENTS = 100;

interface Parsed {
  width: number;
  height: number;
  components: Component[];
  /** Segments the tiles keep as they are: APPn, comments, quantisation tables. */
  keep: Uint8Array[];
  ac: Map<number, Uint8Array>;
  dc: Map<number, Uint8Array>;
  restartInterval: number;
  /** The entropy-coded data, up to the end of the file. */
  scan: Uint8Array;
}

export function parse(jpeg: Uint8Array): Parsed {
  const u16 = (at: number) => ((jpeg[at] as number) << 8) | (jpeg[at + 1] as number);
  if (jpeg.length < 4 || u16(0) !== 0xffd8) fail("not a JPEG");
  const keep: Uint8Array[] = [];
  const ac = new Map<number, Uint8Array>();
  const dc = new Map<number, Uint8Array>();
  let frame: Pick<Parsed, "width" | "height" | "components"> | undefined;
  let restartInterval = 0;
  let segments = 0;
  for (let at = 2; at + 4 <= jpeg.length; ) {
    if (at > MAX_HEADER_BYTES) fail("header too long");
    if (jpeg[at] !== 0xff) fail("marker expected");
    const marker = jpeg[at + 1] as number;
    if (marker === 0xff) {
      at += 1; // a fill byte
      continue;
    }
    if (++segments > MAX_SEGMENTS) fail("too many segments");
    const end = at + 2 + u16(at + 2);
    if (end > jpeg.length || end < at + 4) fail("truncated");
    const data = jpeg.subarray(at + 4, end);
    if (marker === 0xdb || marker === 0xfe || (marker >= 0xe0 && marker <= 0xef))
      keep.push(jpeg.subarray(at, end));
    else if (marker === 0xc4) {
      for (let i = 0; i + 17 <= data.length; ) {
        const id = data[i] as number;
        const symbols = data.subarray(i + 1, i + 17).reduce((a, b) => a + b, 0);
        const table = data.subarray(i + 1, i + 17 + symbols);
        if (table.length < 16 + symbols) fail("truncated Huffman table");
        (id >> 4 ? ac : dc).set(id & 15, table);
        i += 17 + symbols;
      }
    } else if (marker === 0xc0) {
      const count = data[5] ?? 0;
      if (data[0] !== 8 || data.length < 6 + count * 3) fail("unsupported frame");
      frame = {
        height: u16(at + 5),
        width: u16(at + 7),
        components: Array.from({ length: count }, (_, i) => {
          const [id, hv, tq] = data.subarray(6 + i * 3) as unknown as [number, number, number];
          return { id, h: hv >> 4, v: hv & 15, tq, td: 0, ta: 0 };
        }),
      };
    } else if (marker > 0xc0 && marker <= 0xcf) fail("not a baseline JPEG");
    else if (marker === 0xdd) restartInterval = u16(at + 4);
    else if (marker === 0xda) {
      if (!frame) return fail("no frame");
      // all components in this one scan, in the frame's order
      if (data[0] !== frame.components.length) fail("more than one scan");
      frame.components.forEach((c, i) => {
        if (data[1 + i * 2] !== c.id) fail("unexpected component");
        c.td = (data[2 + i * 2] as number) >> 4;
        c.ta = (data[2 + i * 2] as number) & 15;
      });
      return { ...frame, keep, ac, dc, restartInterval, scan: jpeg.subarray(end) };
    } else fail(`unexpected marker ${marker.toString(16)}`);
    at = end;
  }
  return fail("no image data");
}

/**
 * The scan's bits without the stuffed zero bytes after 0xFF, and where each restart interval
 * begins in them. Eight zero bytes follow, so reading ahead stays inside the array.
 */
export function unstuff(scan: Uint8Array): { bits: Uint8Array; starts: number[] } {
  const bits = new Uint8Array(scan.length + 8);
  const starts = [0];
  let n = 0;
  for (let i = 0; i < scan.length; i++) {
    const b = scan[i] as number;
    if (b !== 0xff) {
      bits[n++] = b;
      continue;
    }
    const next = scan[++i];
    if (next === 0) bits[n++] = b;
    else if (next !== undefined && next >= 0xd0 && next <= 0xd7) starts.push(n);
    else if (next === 0xff)
      i--; // a fill byte
    else if (next === 0xd9) return { bits: bits.subarray(0, n + 8), starts };
    else fail("more than one scan");
  }
  return fail("truncated");
}

/** A tile's entropy-coded data. */
class BitWriter {
  private buf = new Uint8Array(32 * 1024);
  private length = 0;
  private acc = 0;
  private count = 0;

  /** The low `n` (≤ 16) bits of `value`. */
  write(value: number, n: number): void {
    this.acc = (this.acc << n) | value;
    this.count += n;
    while (this.count >= 8) {
      this.count -= 8;
      this.byte((this.acc >>> this.count) & 0xff);
    }
    this.acc &= 0xff;
  }

  /** The bits `from`..`to` of `bits`. */
  copy(bits: Uint8Array, from: number, to: number): void {
    for (let at = from; at < to; ) {
      const i = at >>> 3;
      const word =
        ((bits[i] as number) << 16) | ((bits[i + 1] as number) << 8) | (bits[i + 2] as number);
      const n = Math.min(16, to - at);
      this.write((word >>> (24 - (at & 7) - n)) & ((1 << n) - 1), n);
      at += n;
    }
  }

  private byte(b: number): void {
    if (this.length + 2 > this.buf.length) {
      const larger = new Uint8Array(this.buf.length * 2);
      larger.set(this.buf);
      this.buf = larger;
    }
    this.buf[this.length++] = b;
    if (b === 0xff) this.buf[this.length++] = 0;
  }

  /** The data, its last byte filled up with ones (T.81 F.1.2.3). */
  finish(): Uint8Array {
    if (this.count > 0) this.write((1 << (8 - this.count)) - 1, 8 - this.count);
    return this.buf.subarray(0, this.length);
  }
}

/**
 * Cuts a JPEG of `cols` × `rows` tiles of `size` × `size` pixels into these tiles, row by row.
 * Throws a JpegError when the image is anything else or can't be cut without loss.
 */
export function cutJpeg(jpeg: Uint8Array, cols: number, rows: number, size: number): Buffer[] {
  const img = parse(jpeg);
  if (img.width !== cols * size || img.height !== rows * size)
    fail(`${img.width}×${img.height}, not ${cols * size}×${rows * size}`);
  const { components } = img;
  if (components.length !== 1 && components.length !== 3) fail("unsupported components");
  // with a single component an MCU is one block, whatever its sampling factors (T.81 A.2.2)
  const single = components.length === 1;
  const hMax = Math.max(...components.map((c) => c.h));
  const vMax = Math.max(...components.map((c) => c.v));
  const mcuWidth = single ? 8 : hMax * 8;
  const mcuHeight = single ? 8 : vMax * 8;
  const perCol = size / mcuWidth;
  const perRow = size / mcuHeight;
  if (!Number.isInteger(perCol) || !Number.isInteger(perRow) || perCol < 1 || perRow < 1)
    fail("tiles don't fall on block borders");

  // the blocks of an MCU in their order, by component
  const tables = new Map<Uint8Array, Lookup>();
  const table = (t: Uint8Array | undefined): Lookup => {
    if (!t) return fail("Huffman table missing");
    const known = tables.get(t);
    if (known) return known;
    const made = lookup(t);
    tables.set(t, made);
    return made;
  };
  const blocks = components.flatMap((c, i) => {
    const codes = DC_CODES[c.td];
    if (!codes || c.ta > 1) return fail("unsupported Huffman tables");
    const block = { i, dc: table(img.dc.get(c.td)), ac: table(img.ac.get(c.ta)), codes };
    return Array.from({ length: single ? 1 : c.h * c.v }, () => block);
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

  const tiles = Array.from({ length: cols * rows }, () => ({
    out: new BitWriter(),
    /** The DC before, per component: the next one is written as the difference from it. */
    before: new Int32Array(components.length),
  }));
  const before = new Int32Array(components.length);
  let mcu = 0;
  for (let my = 0; my < rows * perRow; my++)
    for (let mx = 0; mx < cols * perCol; mx++, mcu++) {
      if (img.restartInterval > 0 && mcu > 0 && mcu % img.restartInterval === 0) {
        pos = (starts[mcu / img.restartInterval] ?? fail("restart marker missing")) * 8;
        before.fill(0);
      }
      const tile = tiles[Math.floor(my / perRow) * cols + Math.floor(mx / perCol)];
      if (!tile) return fail("outside the tiles");
      const { out } = tile;
      for (const block of blocks) {
        // DC: its size in bits, then the difference (T.81 F.2.2.1)
        const dc = block.dc[peek16()] as number;
        if (dc === 0) fail("bad code");
        pos += dc >> 8;
        const s = dc & 0xff;
        if (s > 11) fail("bad DC difference");
        let value = before[block.i] as number;
        if (s > 0) {
          const raw = peek16() >>> (16 - s);
          pos += s;
          value += raw < 1 << (s - 1) ? raw - (1 << s) + 1 : raw;
          before[block.i] = value;
        }
        const diff = value - (tile.before[block.i] as number);
        tile.before[block.i] = value;
        const n = 32 - Math.clz32(Math.abs(diff));
        if (n > 11) fail("bad DC difference");
        const code = block.codes[n] as number;
        out.write(code & 0xffff, code >>> 16);
        if (n > 0) out.write(diff < 0 ? diff + (1 << n) - 1 : diff, n);
        // AC: code by code to the end of the block (F.2.2.2), then its bits as they are
        const from = pos;
        for (let k = 1; k < 64; ) {
          const ac = block.ac[peek16()] as number;
          if (ac === 0) fail("bad code");
          const symbol = ac & 0xff;
          pos += (ac >> 8) + (symbol & 15);
          if (symbol === 0) break;
          k += (symbol >> 4) + 1;
        }
        out.copy(bits, from, pos);
        if (pos > end) fail("truncated");
      }
    }

  const head = header(img, size);
  return tiles.map(({ out }) => Buffer.concat([head, out.finish(), Uint8Array.of(0xff, 0xd9)]));
}

/** Everything of a tile's JPEG before its image data. */
function header(img: Parsed, size: number): Buffer {
  const segment = (marker: number, data: number[]) =>
    Uint8Array.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data]);
  const { components } = img;
  const tables = (ids: number[]) => [...new Set(ids)].sort();
  return Buffer.concat([
    Uint8Array.of(0xff, 0xd8),
    ...img.keep,
    segment(0xc0, [
      8,
      size >> 8,
      size & 0xff,
      size >> 8,
      size & 0xff,
      components.length,
      ...components.flatMap((c) => [c.id, (c.h << 4) | c.v, c.tq]),
    ]),
    ...tables(components.map((c) => c.td)).map((id) =>
      segment(0xc4, [id, ...(DC_TABLES[id] as Uint8Array)]),
    ),
    ...tables(components.map((c) => c.ta)).map((id) =>
      segment(0xc4, [0x10 | id, ...(img.ac.get(id) as Uint8Array)]),
    ),
    segment(0xda, [
      components.length,
      ...components.flatMap((c) => [c.id, (c.td << 4) | c.ta]),
      0,
      63,
      0,
    ]),
  ]);
}
