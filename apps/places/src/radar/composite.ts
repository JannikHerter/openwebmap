import type { Rgba } from "../png.ts";
import { nowcastCell } from "./geosphere.ts";
import { rzcCell } from "./meteoswiss.ts";
import { wgs84ToAustriaLambert, wgs84ToLv95 } from "./projections.ts";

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

/** Writes the colour of a rain rate (mm/h) at `o`: DWD's, or transparent below 0.1 mm/h. */
export function paintRain(out: Uint8Array, o: number, mmh: number): void {
  let c: (typeof SCALE)[number] | undefined;
  for (const s of SCALE) {
    if (mmh >= s[0]) c = s;
    else break;
  }
  if (!c) {
    out.fill(0, o, o + 4);
    return;
  }
  out[o] = c[1];
  out[o + 1] = c[2];
  out[o + 2] = c[3];
  out[o + 3] = 255;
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

/** Per pixel of the frame image: its cell in each national grid (-1: outside) and its country. */
export interface Lookup {
  width: number;
  height: number;
  ch: Int32Array;
  at: Int32Array;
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
  const ch = new Int32Array(width * height).fill(-1);
  const at = new Int32Array(width * height).fill(-1);
  for (let y = 0; y < height; y++) {
    const lat = latOfRow[y] as number;
    // the grids reach 43.6–49.4° N (Swiss) and 45.5–49.4° N (Austrian): other rows stay -1
    if (lat < 43.5 || lat > 49.6) continue;
    for (let x = 0; x < width; x++) {
      const lon = lonOf(x);
      if (lon < 2.6 || lon > 17.8) continue;
      const i = y * width + x;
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
  return { width, height, ch, at, country };
}

/** The national data of one frame: rain rate in mm/h per grid cell (NaN: none). */
export interface ForeignLayers {
  /** MeteoSwiss's measured rate (only for measured frames). */
  ch?: Float32Array;
  /** GeoSphere's nowcast step. */
  at?: Float32Array;
  /**
   * `at` is a forecast for a measured frame (GeoSphere's analysis of its time isn't out yet):
   * only drawn where DWD has no data, never over DWD's measurement.
   */
  atGapsOnly?: boolean;
}

/**
 * The national products drawn into a DWD frame, in DWD's colours:
 * - in Switzerland and Liechtenstein MeteoSwiss's radar (the country's own, better than DWD's
 *   far edge), else GeoSphere's nowcast where its grid reaches (eastern Switzerland), else DWD;
 * - in Austria GeoSphere's nowcast, else DWD;
 * - elsewhere DWD, and where it has no data (its grey, its coverage line), MeteoSwiss's or
 *   GeoSphere's;
 * - GeoSphere's forecast in a measured frame (`atGapsOnly`) only where DWD has no data.
 * Returns the pixels changed (0: the frame stays DWD's image).
 */
export function composite(dwd: Rgba, lookup: Lookup, layers: ForeignLayers): number {
  if (dwd.width !== lookup.width || dwd.height !== lookup.height)
    throw new Error("radar frame and lookup differ in size");
  const d = dwd.data;
  let changed = 0;
  for (let i = 0; i < lookup.country.length; i++) {
    const ci = lookup.ch[i] as number;
    const ai = lookup.at[i] as number;
    if (ci < 0 && ai < 0) continue;
    const o = i * 4;
    const where = lookup.country[i];
    const gap = noData(d, o);
    if (where === ELSEWHERE && !gap) continue;
    const chv = layers.ch && ci >= 0 ? (layers.ch[ci] as number) : Number.NaN;
    const atv = layers.at && ai >= 0 ? (layers.at[ai] as number) : Number.NaN;
    const fromAt = where === AUSTRIA || !Number.isFinite(chv);
    const v = fromAt ? atv : chv;
    if (!Number.isFinite(v) || (fromAt && layers.atGapsOnly && !gap)) continue;
    paintRain(d, o, v);
    changed++;
  }
  return changed;
}
