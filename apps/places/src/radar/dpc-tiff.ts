import { NO_VALUE, type RainClasses, rainClass } from "./composite.ts";
import { breathe } from "./lane.ts";
import { tiffTags } from "./tiff.ts";

export const COLS = 1200;
export const ROWS = 1400;

/**
 * One TIFF LZW strip per row. Dictionary entries point into the bytes already written:
 * the previous string plus the first byte of this one (which can itself be that entry).
 * TIFF 6.0 §13: most significant bits first, increase the code width one entry early.
 */
function rowReader() {
  const row = new Uint8Array(COLS * 4);
  const starts = new Uint16Array(4096);
  const lengths = new Uint16Array(4096);
  const floats = new DataView(row.buffer);
  return (strip: Uint8Array) => {
    let width = 9;
    let next = 258;
    let previous = -1;
    let out = 0;
    for (let bit = 0; bit + width <= strip.length * 8; ) {
      const i = bit >> 3;
      const word = ((strip[i] as number) << 16) | ((strip[i + 1] ?? 0) << 8) | (strip[i + 2] ?? 0);
      const code = (word >>> (24 - (bit & 7) - width)) & ((1 << width) - 1);
      bit += width;
      if (code === 256) {
        width = 9;
        next = 258;
        previous = -1;
        continue;
      }
      if (code === 257) break;
      if (previous >= 0 && next < 4096) {
        starts[next] = previous;
        lengths[next++] = out - previous + 1;
        if (width < 12 && next === (1 << width) - 1) width++;
      }
      previous = out;
      if (code >= next) break;
      if (code < 256) row[out++] = code;
      else {
        const from = starts[code] as number;
        const length = lengths[code] as number;
        if (out + length > row.length) break;
        // Copy forwards, including the first byte just written on an overlapping run.
        for (let j = 0; j < length; j++) row[out++] = row[from + j] as number;
      }
      // IDL sometimes writes the end code at the old width on a width boundary.
      if (out === row.length) return floats;
    }
    throw new Error("Radar-DPC: bad LZW row");
  };
}

export function dpcStamp(time: number): string {
  const iso = new Date(time).toISOString();
  return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}-${iso.slice(11, 13)}-${iso.slice(14, 16)}`;
}

/**
 * SRI (adjusted surface rain rate in mm/h). The DocumentName has the observation time,
 * DateTime is when the file was made. No GDAL no-data tag: the missing cells are −9999.
 */
export async function parseDpc(body: Uint8Array, time: number): Promise<RainClasses> {
  const { buf, one, numbers, ascii } = tiffTags(body);
  const stamp = dpcStamp(time).replace(/-(\d\d-\d\d)$/, "_$1");
  if (!ascii(269).endsWith(`/SRI_adj/SRI_adj_${stamp}.tif`))
    throw new Error("Radar-DPC: wrong product or time");
  // Pixel-is-area, WGS84, transverse Mercator in metres, lon/lat of natural origin.
  if (
    one(256) !== COLS ||
    one(257) !== ROWS ||
    numbers(33550).join() !== "1000,1000,0" ||
    numbers(33922).join() !== "0,0,0,-600000,650000,0" ||
    numbers(34735).join() !==
      "1,1,0,7,1024,0,1,1,1025,0,1,1,2048,0,1,4326,3075,0,1,1,3076,0,1,9001,3080,34736,1,0,3081,34736,1,1" ||
    numbers(34736).join() !== "12.5,42" ||
    one(274, 1) !== 1 ||
    one(258) !== 32 ||
    one(339) !== 3 ||
    one(259) !== 5 ||
    one(266, 1) !== 1 ||
    one(277, 1) !== 1 ||
    one(278) !== 1 ||
    one(317, 1) !== 1 ||
    ascii(42113)
  )
    throw new Error("Radar-DPC: unexpected grid");
  const offsets = numbers(273);
  const sizes = numbers(279);
  if (offsets.length !== ROWS || sizes.length !== ROWS) throw new Error("Radar-DPC: missing rows");
  const read = rowReader();
  const grid = new Uint8Array(COLS * ROWS);
  for (let y = 0; y < ROWS; y++) {
    const start = offsets[y] as number;
    const end = start + (sizes[y] as number);
    if (end > buf.length) throw new Error("Radar-DPC: truncated strip");
    const row = read(buf.subarray(start, end));
    for (let x = 0; x < COLS; x++) {
      const rate = row.getFloat32(x * 4, true);
      if (rate !== -9999 && !(rate >= 0 && rate <= 1000))
        throw new Error("Radar-DPC: unexpected rain rate");
      grid[y * COLS + x] = rate === -9999 ? NO_VALUE : rainClass(rate);
    }
    if (y % 64 === 0) await breathe();
  }
  return grid;
}
