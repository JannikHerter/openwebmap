/**
 * OPERA's little-endian TIFF in deflated tiles. Radar-DPC uses the same tag reader but
 * its own checks: LZW strips instead of tiles.
 */
export interface TiledFloats {
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  /** Float32 values per pixel, interleaved. */
  samples: number;
  /** Row by row, each tile's deflated bytes (a view of the file); undefined: a tile left out. */
  tiles: Array<Uint8Array | undefined>;
  /** Pixel size in the projection's metres (x, y), and where the image's upper left corner is. */
  scale: [number, number];
  origin: [number, number];
  /** The projection's parameters as the file gives them (GeoDoubleParams). */
  projection: number[];
  /** The value that means "no data" (GDAL's tag). */
  noData: number | undefined;
}

const SIZES: Record<number, number> = { 2: 1, 3: 2, 4: 4, 12: 8 };
const MAX_SIDE = 8192;

export function tiffTags(body: Uint8Array) {
  const buf = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (buf.length < 8 || buf.toString("latin1", 0, 2) !== "II" || buf.readUInt16LE(2) !== 42)
    throw new Error("not a little-endian TIFF");
  // (Buffer's reads throw outside the file: a truncated one ends there)
  const dir = buf.readUInt32LE(4);
  const tags = new Map<number, { type: number; count: number; at: number }>();
  const entries = buf.readUInt16LE(dir);
  for (let i = 0; i < entries; i++) {
    const p = dir + 2 + i * 12;
    const type = buf.readUInt16LE(p + 2);
    const count = buf.readUInt32LE(p + 4);
    const inline = count * (SIZES[type] ?? 8) <= 4;
    tags.set(buf.readUInt16LE(p), { type, count, at: inline ? p + 8 : buf.readUInt32LE(p + 8) });
  }
  const numbers = (tag: number, max = 4096): number[] => {
    const t = tags.get(tag);
    if (!t) return [];
    const size = SIZES[t.type];
    if (!size || t.count > max) throw new Error(`TIFF tag ${tag}: ${t.count} of type ${t.type}`);
    return Array.from({ length: t.count }, (_, i) => {
      const at = t.at + i * size;
      if (t.type === 3) return buf.readUInt16LE(at);
      return t.type === 4 ? buf.readUInt32LE(at) : buf.readDoubleLE(at);
    });
  };
  const one = (tag: number, fallback = 0) => numbers(tag)[0] ?? fallback;

  const ascii = (tag: number) => {
    const t = tags.get(tag);
    return t?.type === 2 && t.count <= 1024
      ? buf.toString("latin1", t.at, t.at + t.count).replace(/\0$/, "")
      : "";
  };
  return { buf, numbers, one, ascii };
}

export function parseTiff(body: Uint8Array): TiledFloats {
  const { buf, numbers, one, ascii } = tiffTags(body);
  const [width, height] = [one(256), one(257)];
  const [tileWidth, tileHeight] = [one(322), one(323)];
  const samples = one(277, 1);
  for (const side of [width, height, tileWidth, tileHeight])
    if (side < 1 || side > MAX_SIDE) throw new Error(`TIFF: a side of ${side}`);
  const bits = numbers(258);
  const formats = numbers(339);
  if (
    samples > 4 ||
    bits.length !== samples ||
    bits.some((b) => b !== 32) ||
    formats.length !== samples ||
    formats.some((f) => f !== 3) ||
    one(284, 1) !== 1 ||
    one(259, 1) !== 8 ||
    one(317, 1) !== 1
  )
    throw new Error("TIFF: not deflated, interleaved float32 without a predictor");
  const [offsets, counts] = [numbers(324), numbers(325)];
  const wanted = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
  if (offsets.length !== wanted || counts.length !== wanted)
    throw new Error(`TIFF: ${offsets.length} tiles, not ${wanted}`);
  const tiles = offsets.map((from, i) => {
    const length = counts[i] as number;
    if (length === 0) return undefined;
    if (from + length > buf.length) throw new Error("TIFF: truncated");
    return buf.subarray(from, from + length);
  });
  const [sx = 0, sy = 0] = numbers(33550);
  // (a pixel and the place it is tied to: the upper left corner)
  const [px = 0, py = 0, , x = Number.NaN, y = Number.NaN] = numbers(33922);
  const noData = Number.parseFloat(ascii(42113));
  return {
    width,
    height,
    tileWidth,
    tileHeight,
    samples,
    tiles,
    scale: [sx, sy],
    origin: [x - px * sx, y + py * sy],
    projection: numbers(34736),
    noData: Number.isNaN(noData) ? undefined : noData,
  };
}
