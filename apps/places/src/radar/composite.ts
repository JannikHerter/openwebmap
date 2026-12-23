import type { Rgba } from "../png.ts";
import { nowcastCell } from "./geosphere.ts";
import { rzcCell } from "./meteoswiss.ts";
import { beyondDwdGrid, wgs84ToAustriaLambert, wgs84ToLv95 } from "./projections.ts";

/**
 * DWD's colours for the rain rate (the WMS legend of `dwd:Niederschlagsradar`, given there in
 * mm per 5 minutes), so Swiss and Austrian rain looks like German rain: the lower bound in
 * mm/h of each colour. Below 0.1 mm/h: no rain (transparent).
 */
const SCALE: Array<[number, number, number, number]> = [
  [0.1, 0x33, 0xff, 0xff],
  [0.2, 0x1a, 0xcc, 0x9a],
  [0.4, 0x01, 0x99, 0x34],
  [1, 0x4d, 0xb3, 0x1b],
  [2, 0x99, 0xcc, 0x01],
  [3, 0xcc, 0xe6, 0x01],
  [5, 0xff, 0xff, 0x01],
  [7.5, 0xff, 0xc4, 0x01],
  [10, 0xff, 0x89, 0x01],
  [15, 0xff, 0x45, 0x01],
  [30, 0xfe, 0x00, 0x00],
  [45, 0xe5, 0x00, 0x4c],
  [75, 0xcc, 0x00, 0x98],
  [100, 0x66, 0x00, 0xcb],
  [150, 0x00, 0x00, 0xfe],
];

/** A cell without a value (in `RainClasses`). */
export const NO_VALUE = 255;

/**
 * A grid as the colour each cell gets: 0 dry (below 0.1 mm/h), 1… the colours of `SCALE`,
 * NO_VALUE none. A byte a cell: only the colour is drawn, and a quarter of a rate's memory.
 */
export type RainClasses = Uint8Array;

/** The colour class of a rain rate (mm/h; NaN: NO_VALUE). */
export function rainClass(mmh: number): number {
  if (!Number.isFinite(mmh)) return NO_VALUE;
  let c = 0;
  for (const s of SCALE) {
    if (mmh >= s[0]) c++;
    else break;
  }
  return c;
}

export function rainClasses(grid: Float32Array): RainClasses {
  const out = new Uint8Array(grid.length);
  for (let i = 0; i < grid.length; i++) out[i] = rainClass(grid[i] as number);
  return out;
}

/** DWD's grey where nothing is measured (30 %). */
const GREY = [126, 126, 126, 77];

/**
 * The classes as the palette of an indexed image, four bytes each: dry (transparent), the
 * colours of `SCALE`, and last the grey of NO_VALUE.
 */
export const RAIN_PALETTE = Uint8Array.from([
  ...[0, 0, 0, 0],
  ...SCALE.flatMap(([, r, g, b]) => [r, g, b, 255]),
  ...GREY,
]);
/** The grey's place in RAIN_PALETTE. */
export const GREY_INDEX = SCALE.length + 1;

/** Writes the colour of a class at `o`: DWD's, or transparent for dry. */
function paintClass(out: Uint8Array, o: number, cls: number): void {
  const c = cls > 0 ? SCALE[cls - 1] : undefined;
  if (!c) {
    out.fill(0, o, o + 4);
    return;
  }
  out[o] = c[1];
  out[o + 1] = c[2];
  out[o + 2] = c[3];
  out[o + 3] = 255;
}

/** Writes the colour of a rain rate (mm/h) at `o`: DWD's, or transparent below 0.1 mm/h. */
export function paintRain(out: Uint8Array, o: number, mmh: number): void {
  paintClass(out, o, rainClass(mmh));
}

/**
 * DWD's "no data" pixel: grey at 30 % (126, 126, 126, 77), and the magenta line DWD draws
 * along the edge of its coverage (251, 0, 255, antialiased into the grey: r ≈ b, less green,
 * down to the grey's alpha). None of the rain colours (all opaque) has r ≈ b with little green.
 */
export function noData(d: Uint8Array, o: number): boolean {
  const r = d[o] ?? 0;
  const g = d[o + 1] ?? 0;
  const b = d[o + 2] ?? 0;
  const a = d[o + 3] ?? 0;
  if (a > 60 && a < 95 && Math.abs(r - 126) < 4 && r === g && r === b) return true;
  return a > 0 && r > 120 && Math.abs(r - b) < 12 && (g < r - 25 || (a < 95 && g <= r));
}

/** Where a map pixel is: elsewhere, Switzerland or Liechtenstein, Austria. */
export const ELSEWHERE = 0;
export const SWISS = 1;
export const AUSTRIA = 2;
/** Added to those outside DWD's grid, where its image is transparent: not measured, not dry. */
export const BEYOND = 4;

/** Per pixel of the frame image: its cell in each national grid (-1: outside) and its country. */
export interface Lookup {
  width: number;
  height: number;
  /** Only from pixel `first` on, the first row the two grids reach (a third of the image). */
  ch: Int32Array;
  at: Int32Array;
  first: number;
  country: Uint8Array;
}

type Ring = Array<[number, number]>;

/**
 * Fills the pixels inside a country's outline (rings of lon/lat, even-odd) row by row: the
 * image is Web Mercator, so a row is one latitude and columns are linear in longitude.
 */
function fillCountry(
  country: Uint8Array,
  value: number,
  rings: Ring[],
  width: number,
  lonOf: (x: number) => number,
  latOfRow: number[],
): void {
  const west = lonOf(0);
  const perPx = lonOf(1) - west;
  latOfRow.forEach((lat, y) => {
    const xs: number[] = [];
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[i] as [number, number];
        const [x2, y2] = ring[j] as [number, number];
        if (y1 > lat !== y2 > lat) xs.push(x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1));
      }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // (`west` is the centre of column 0: a column is inside when its centre is)
      const from = Math.max(0, Math.ceil(((xs[k] as number) - west) / perPx));
      const to = Math.min(width - 1, Math.floor(((xs[k + 1] as number) - west) / perPx));
      for (let x = from; x <= to; x++) country[y * width + x] = value;
    }
  });
}

/**
 * The lookup for a frame image of `width` × `height` over `bounds` (west, south, east, north)
 * in Web Mercator, as DWD's frames are drawn. ~1.4 M pixels: built once (well under a second).
 */
export function buildLookup(
  width: number,
  height: number,
  bounds: [number, number, number, number],
  outlines: { CH?: Ring[]; LI?: Ring[]; AT?: Ring[] },
): Lookup {
  const [w, s, e, n] = bounds;
  const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const y0 = merc(n);
  const y1 = merc(s);
  const lonOf = (x: number) => w + ((x + 0.5) / width) * (e - w);
  const latOfRow = Array.from(
    { length: height },
    (_, y) =>
      (2 * Math.atan(Math.exp(y0 + ((y + 0.5) / height) * (y1 - y0))) - Math.PI / 2) *
      (180 / Math.PI),
  );
  // the grids reach 43.6–49.4° N (Swiss) and 45.5–49.4° N (Austrian): rows south of that stay -1
  const north = latOfRow.findIndex((lat) => lat <= 49.6);
  const first = (north < 0 ? height : north) * width;
  const ch = new Int32Array(width * height - first).fill(-1);
  const at = new Int32Array(width * height - first).fill(-1);
  for (let y = first / width; y < height; y++) {
    const lat = latOfRow[y] as number;
    if (lat < 43.5) break;
    for (let x = 0; x < width; x++) {
      const lon = lonOf(x);
      if (lon < 2.6 || lon > 17.8) continue;
      const i = y * width + x - first;
      const [ce, cn] = wgs84ToLv95(lon, lat);
      ch[i] = rzcCell(ce, cn);
      if (lon > 8) {
        const [ax, ay] = wgs84ToAustriaLambert(lon, lat);
        at[i] = nowcastCell(ax, ay);
      }
    }
  }
  const country = new Uint8Array(width * height);
  fillCountry(
    country,
    SWISS,
    [...(outlines.CH ?? []), ...(outlines.LI ?? [])],
    width,
    lonOf,
    latOfRow,
  );
  fillCountry(country, AUSTRIA, outlines.AT ?? [], width, lonOf, latOfRow);
  const lons = Array.from({ length: width }, (_, x) => lonOf(x));
  beyondDwdGrid(lons, latOfRow, (i) => {
    country[i] = (country[i] as number) + BEYOND;
  });
  return { width, height, ch, at, first, country };
}

/** The other products of one frame: the national ones' colour class per grid cell, OPERA's. */
export interface ForeignLayers {
  /** MeteoSwiss's measured rate (only for measured frames). */
  ch?: RainClasses;
  /** GeoSphere's nowcast step. */
  at?: RainClasses;
  /**
   * `at` is a forecast for a measured frame (GeoSphere's analysis of its time isn't out yet):
   * only drawn where DWD has no data, never over DWD's measurement.
   */
  atGapsOnly?: boolean;
  /**
   * Set for clients that credit OPERA: its class per pixel (none: no composite of that time, or
   * a forecast). What nobody measured is then grey everywhere, beyond DWD's grid too.
   */
  opera?: { pixels?: RainClasses };
}

/**
 * The national products drawn into a DWD frame, in DWD's colours:
 * - in Switzerland and Liechtenstein MeteoSwiss's radar (the country's own, better than DWD's
 *   far edge), else GeoSphere's nowcast where its grid reaches (eastern Switzerland), else DWD;
 * - in Austria GeoSphere's nowcast, else DWD;
 * - elsewhere DWD, and where it has no data (its grey, its coverage line), MeteoSwiss's or
 *   GeoSphere's;
 * - GeoSphere's forecast in a measured frame (`atGapsOnly`) only where DWD has no data;
 * - with `opera`: OPERA's where none of them has data, and beyond DWD's grid.
 * Returns the pixels changed (0: the frame stays DWD's image).
 */
export function composite(dwd: Rgba, lookup: Lookup, layers: ForeignLayers): number {
  if (dwd.width !== lookup.width || dwd.height !== lookup.height)
    throw new Error("radar frame and lookup differ in size");
  const { opera } = layers;
  if (opera?.pixels && opera.pixels.length !== lookup.country.length)
    throw new Error("radar frame and OPERA's pixels differ in size");
  const d = dwd.data;
  let changed = 0;
  for (let i = 0; i < lookup.country.length; i++) {
    const ci = lookup.ch[i - lookup.first] ?? -1;
    const ai = lookup.at[i - lookup.first] ?? -1;
    if (!opera && ci < 0 && ai < 0) continue;
    const o = i * 4;
    const place = lookup.country[i] as number;
    const where = place % BEYOND;
    const beyond = opera !== undefined && place >= BEYOND;
    const gap = beyond || noData(d, o);
    if (where === ELSEWHERE && !gap) continue;
    const chv = layers.ch && ci >= 0 ? (layers.ch[ci] as number) : NO_VALUE;
    const atv = layers.at && ai >= 0 ? (layers.at[ai] as number) : NO_VALUE;
    const fromAt = where === AUSTRIA || chv === NO_VALUE;
    let v = fromAt ? atv : chv;
    if (fromAt && layers.atGapsOnly && !gap) v = NO_VALUE;
    if (v === NO_VALUE && gap && opera?.pixels) v = opera.pixels[i] as number;
    if (v !== NO_VALUE) paintClass(d, o, v);
    else if (beyond) d.set(GREY, o);
    else continue;
    changed++;
  }
  return changed;
}
