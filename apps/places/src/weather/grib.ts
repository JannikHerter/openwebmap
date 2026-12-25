/**
 * Reads the GRIB2 files of DWD's weather models as they are on opendata.dwd.de: one field per
 * file, on the model's own grid of triangles (the order of its cells, no coordinates), packed with
 * CCSDS 121.0-B (template 5.42, "AEC", what szip does). Pure JavaScript: ecCodes and libaec
 * would be native code in the image for this one publisher.
 */

export class GribError extends Error {}

/** A field: `values[cell] = base + packed[cell] * step`, in the parameter's unit (K, m/s, °). */
export interface GribField {
  /** Discipline, category and number of the parameter (WMO code table 4.2). */
  parameter: string;
  /** Of the grid's cells: another one means that their order is another. */
  grid: string;
  /** The run's time, Unix ms, and how far ahead of it the field is. */
  run: number;
  aheadMinutes: number;
  packed: Uint16Array;
  base: number;
  step: number;
}

/** No model has more cells (ICON's global grid: 2.9 million). */
const MAX_CELLS = 4_000_000;
/** Minutes in the units of code table 4.4 the model files use: minute, hour. */
const UNIT_MINUTES: Record<number, number> = { 0: 1, 1: 60 };

/** Sign and magnitude, as GRIB writes negative numbers. */
const signed16 = (v: number) => (v & 0x8000 ? -(v & 0x7fff) : v);

export function readGrib(body: Uint8Array): GribField {
  const b = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (b.length < 20 || b.toString("latin1", 0, 4) !== "GRIB" || b[7] !== 2)
    throw new GribError("not a GRIB2 file");
  // (a download that ended early must not become half a map)
  if (Number(b.readBigUInt64BE(8)) !== b.length) throw new GribError("not one whole message");
  const sections = new Map<number, Buffer>();
  for (let at = 16; b.toString("latin1", at, at + 4) !== "7777"; ) {
    const length = at + 5 <= b.length ? b.readUInt32BE(at) : 0;
    if (length < 5 || at + length > b.length) throw new GribError("broken section");
    sections.set(b[at + 4] as number, b.subarray(at, at + length));
    at += length;
  }
  const section = (n: number, least: number): Buffer => {
    const s = sections.get(n);
    if (!s || s.length < least) throw new GribError(`section ${n} missing or too short`);
    return s;
  };
  const [ids, grid, product, packing] = [
    section(1, 21),
    section(3, 35),
    section(4, 34),
    section(5, 25),
  ];
  if (grid.readUInt16BE(12) !== 101) throw new GribError("not the model's own grid");
  const cells = grid.readUInt32BE(6);
  if (packing.readUInt16BE(9) !== 42) throw new GribError("not packed with CCSDS");
  if ((section(6, 6)[5] ?? 0) !== 255) throw new GribError("has a bitmap");
  if (cells > MAX_CELLS || packing.readUInt32BE(5) !== cells) throw new GribError("cells differ");
  const unit = UNIT_MINUTES[product[17] as number];
  if (unit === undefined) throw new GribError(`unknown time unit ${product[17]}`);
  const decimal = 10 ** -signed16(packing.readUInt16BE(17));
  return {
    parameter: `${b[6]}.${product[9]}.${product[10]}`,
    grid: grid.toString("hex", 19, 35),
    run: Date.UTC(
      ids.readUInt16BE(12),
      (ids[14] as number) - 1,
      ids[15],
      ids[16],
      ids[17],
      ids[18],
    ),
    aheadMinutes: product.readUInt32BE(18) * unit,
    packed: unpackAec(section(7, 5).subarray(5), cells, {
      bits: packing[19] as number,
      flags: packing[21] as number,
      block: packing[22] as number,
      interval: packing.readUInt16BE(23),
    }),
    base: packing.readFloatBE(11) * decimal,
    step: 2 ** signed16(packing.readUInt16BE(15)) * decimal,
  };
}

/** Code table 5.40's flags (libaec's): most significant byte first, differences coded. */
const MSB = 4;
const PREPROCESS = 8;
/** … and those that change nothing here (3-byte samples), or that we can't read. */
const THREE_BYTES = 2;

/**
 * CCSDS 121.0-B: blocks of samples, each coded the way that makes it shortest (named by its
 * first bits), as differences to the sample before. Every `interval` blocks start anew with a
 * sample as it is.
 */
export function unpackAec(
  data: Uint8Array,
  count: number,
  coding: { bits: number; flags: number; block: number; interval: number },
): Uint16Array {
  const { bits, flags, block, interval } = coding;
  if (bits < 9 || bits > 16 || (flags & ~THREE_BYTES) !== (MSB | PREPROCESS))
    throw new GribError(`unknown coding: ${bits} bits, flags ${flags}`);
  if (![8, 16, 32, 64].includes(block) || interval < 1) throw new GribError("unknown block size");
  const out = new Uint16Array(count);
  const max = 2 ** bits - 1;
  const middle = 2 ** (bits - 1);
  const RAW = 15; // (4 bits name the way, for samples of 9 to 16 bits)

  // the next bits of `data`, left-aligned in `held` (32 bits)
  let at = 0;
  let held = 0;
  let have = 0;
  const take = (n: number): number => {
    if (n === 0) return 0;
    while (have < n) {
      if (at >= data.length) throw new GribError("data ends early");
      held |= (data[at++] as number) << (24 - have);
      have += 8;
    }
    const v = held >>> (32 - n);
    held <<= n;
    have -= n;
    return v;
  };
  /** The zeros before the next 1. */
  const zeros = (): number => {
    let n = 0;
    while (held === 0) {
      n += have;
      if (at >= data.length) throw new GribError("data ends early");
      held = (data[at++] as number) << 24;
      have = 8;
    }
    const lead = Math.clz32(held);
    held = lead === 31 ? 0 : held << (lead + 1);
    have -= lead + 1;
    return n + lead;
  };

  let written = 0;
  let last = 0;
  /** A sample from its difference to the one before, folded so that small ones are small. */
  const put = (d: number) => {
    const room = last < middle ? last : max - last;
    if ((d + 1) >> 1 <= room) last += d & 1 ? -((d + 1) >> 1) : d >> 1;
    else last = last < middle ? d : max - d;
    if (last < 0 || last > max) throw new GribError("broken data");
    if (written < count) out[written] = last;
    written++;
  };
  const differences = new Uint16Array(block);

  for (let nth = 0; written < count; ) {
    const way = take(4);
    const pairs = way === 0 && take(1) === 1;
    // (the first sample of an interval is written as it is, before the others' codes)
    const first = nth === 0 ? 1 : 0;
    if (first) {
      last = take(bits);
      out[written++] = last;
    }
    let blocks = 1;
    if (way === RAW) for (let i = first; i < block; i++) put(take(bits));
    else if (way > 0) {
      const low = way - 1;
      for (let i = first; i < block; i++) differences[i] = zeros();
      for (let i = first; i < block; i++) put(((differences[i] as number) << low) | take(low));
    } else if (pairs) {
      for (let i = first; i < block; i += 2 - (i & 1)) {
        // two small numbers in one: their sum's triangular number plus the second
        const code = zeros();
        let sum = 0;
        while (((sum + 1) * (sum + 2)) / 2 <= code) sum++;
        const second = code - (sum * (sum + 1)) / 2;
        if (!(i & 1)) put(sum - second);
        put(second);
      }
    } else {
      // nothing changes for some blocks; 5: up to the end of the interval or of its 64 blocks
      const n = zeros() + 1;
      blocks = n === 5 ? Math.min(interval - nth, 64 - (nth % 64)) : n > 5 ? n - 1 : n;
      for (let i = first; i < blocks * block && written < count; i++) put(0);
    }
    nth = (nth + blocks) % interval;
  }
  return out;
}
