import type { WeatherMapResponse } from "@openwebmap/shared";
import type { LngLat } from "../lib/geo.ts";

/**
 * Reads the pictures of the wind and temperature map (`WeatherMapResponse`): their pixels'
 * palette indices are the values. Ported to Android, core/model/ForecastMap.kt, tested with the same
 * cases (packages/shared/src/fixtures/forecast-map.json).
 */

export type ForecastField = "temperature" | "wind";
type Bounds = WeatherMapResponse["bounds"];

/** A picture's palette indices, row by row from the north-west. */
export interface Values {
  width: number;
  height: number;
  indices: Uint8Array;
}

/** What an hour's files say: the field's values, and where the wind comes from. */
export interface HourValues {
  field: ForecastField;
  bounds: Bounds;
  values: Values;
  direction?: Values;
}

/** Larger than any of ours: a broken answer mustn't take the memory. */
const MAX_PIXELS = 4_000_000;

/** `inflate`: zlib's format, as PNG has it. Only our own PNGs: 8-bit palette, rows unfiltered. */
export async function readValues(
  png: Uint8Array,
  inflate: (zlib: Uint8Array[]) => Promise<Uint8Array> = inflated,
): Promise<Values> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (png.length < 33 || view.getUint32(0) !== 0x89504e47) throw new Error("not a PNG");
  const [width, height] = [view.getUint32(16), view.getUint32(20)];
  // depth 8, a palette, not interlaced
  if (view.getUint16(24) !== 0x0803 || png[28] !== 0 || width * height > MAX_PIXELS)
    throw new Error("not a picture of values");
  const data: Uint8Array[] = [];
  for (let at = 33; at + 12 <= png.length; ) {
    const length = view.getUint32(at);
    // "IDAT"
    if (view.getUint32(at + 4) === 0x49444154) data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const rows = await inflate(data);
  if (rows.length < (width + 1) * height) throw new Error("the picture ends early");
  const indices = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    if (rows[y * (width + 1)] !== 0) throw new Error("a filtered row");
    indices.set(rows.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  }
  return { width, height, indices };
}

async function inflated(zlib: Uint8Array[]): Promise<Uint8Array> {
  const stream = new Blob(zlib as BlobPart[])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const northing = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const latOf = (y: number) => (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;

/** A value at a place. Temperature in °C; wind in m/s, `from` in degrees (none: calm). */
export interface ForecastValue {
  value: number;
  from?: number;
}

function valueIn(hour: HourValues, x: number, y: number): ForecastValue | undefined {
  const { width, height, indices } = hour.values;
  if (x < 0 || y < 0 || x >= width || y >= height) return undefined;
  const index = indices[y * width + x];
  // 0: no data
  if (!index) return undefined;
  if (hour.field === "temperature") return { value: index - 100 };
  const speed = { value: index - 1 };
  const { direction } = hour;
  if (!direction || speed.value === 0) return speed;
  const coarser = width / direction.width;
  const from =
    direction.indices[Math.floor(y / coarser) * direction.width + Math.floor(x / coarser)];
  return from ? { ...speed, from: (from - 1) * 10 } : speed;
}

/** The value at a place; undefined where the model has none. */
export function valueAt(hour: HourValues, [lng, lat]: LngLat): ForecastValue | undefined {
  const [west, south, east, north] = hour.bounds;
  const { width, height } = hour.values;
  const [top, bottom] = [northing(north), northing(south)];
  return valueIn(
    hour,
    Math.floor(((lng - west) / (east - west)) * width),
    Math.floor(((top - northing(lat)) / (top - bottom)) * height),
  );
}

/** Numbers on the map are at least this far apart (CSS pixels). */
const APART = 64;

/**
 * The values to write on the map in a view: at the pixels of a grid that stays where it is while
 * the map moves, twice as fine with each zoom until every pixel has its number.
 */
export function valuesIn(
  hour: HourValues,
  [viewWest, viewSouth, viewEast, viewNorth]: Bounds,
  zoom: number,
): Array<ForecastValue & { at: LngLat }> {
  const [west, south, east, north] = hour.bounds;
  const { width, height } = hour.values;
  const [top, bottom] = [northing(north), northing(south)];
  const pixel = (east - west) / width;
  const onScreen = ((512 * 2 ** zoom) / 360) * pixel;
  const step = 2 ** Math.max(0, Math.ceil(Math.log2(APART / onScreen)));
  const column = (lng: number) => (lng - west) / pixel / step;
  const row = (lat: number) => ((top - northing(lat)) / (top - bottom)) * (height / step);
  const found: Array<ForecastValue & { at: LngLat }> = [];
  for (let r = Math.max(0, Math.floor(row(viewNorth))); r <= row(viewSouth); r++) {
    const y = r * step + (step >> 1);
    if (y >= height) break;
    for (let c = Math.max(0, Math.floor(column(viewWest))); c <= column(viewEast); c++) {
      const x = c * step + (step >> 1);
      if (x >= width) break;
      const value = valueIn(hour, x, y);
      if (value)
        found.push({
          ...value,
          at: [west + (x + 0.5) * pixel, latOf(top - ((y + 0.5) / height) * (top - bottom))],
        });
    }
  }
  return found;
}

/** The hour shown: the chosen one by its time, also from a newer run, else the first. */
export function hourOf(
  hours: WeatherMapResponse["hours"],
  chosen: string | undefined,
): WeatherMapResponse["hours"][number] | undefined {
  return hours.find((h) => h.time === chosen) ?? hours[0];
}

/** An arrow to the north for the map's images: dark with a white edge, to be seen on any colour. */
export function arrow(size = 40): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(size * size * 4);
  const [middle, top, bottom, wing] = [size / 2, size * 0.14, size * 0.86, size * 0.24];
  const strokes = [
    [middle, bottom, middle, top],
    [middle - wing, top + wing, middle, top],
    [middle + wing, top + wing, middle, top],
  ] as const;
  const thick = size * 0.05;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const distance = Math.min(
        ...strokes.map(([x1, y1, x2, y2]) => {
          const [dx, dy] = [x2 - x1, y2 - y1];
          const along = ((x + 0.5 - x1) * dx + (y + 0.5 - y1) * dy) / (dx * dx + dy * dy);
          const t = Math.max(0, Math.min(1, along));
          return Math.hypot(x + 0.5 - x1 - t * dx, y + 0.5 - y1 - t * dy);
        }),
      );
      const cover = (width: number) => Math.max(0, Math.min(1, width + 0.5 - distance));
      const dark = cover(thick);
      const shade = Math.round(255 - dark * 224);
      data.set([shade, shade, shade, Math.round(cover(thick * 2.2) * 255)], 4 * (y * size + x));
    }
  return { width: size, height: size, data };
}
