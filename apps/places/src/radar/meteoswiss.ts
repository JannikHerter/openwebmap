import { type Dataset, File } from "jsfive";

/**
 * MeteoSwiss's radar composite (Open Government Data, "Source: MeteoSwiss"): the precipitation
 * rate RZC of the five Swiss radars, every 5 minutes, ~2 minutes after the time, one ODIM HDF5
 * file each (~90 kB), 1 km cells in LV95 over Switzerland and its surroundings. Measurements
 * only, no nowcast. STAC collection `ch.meteoschweiz.ogd-radar-precip`; the files' names follow
 * from the time, so no catalogue request is needed.
 */
export const METEOSWISS_RADAR = "https://data.geo.admin.ch/ch.meteoschweiz.ogd-radar-precip";

/** The grid: 710 × 640 cells of 1 km, the first row the northern one. */
export const RZC_COLS = 710;
export const RZC_ROWS = 640;
const RZC_WEST = 2_255_000;
const RZC_NORTH = 1_480_000;

/** The RZC file of a time (UTC, on 5 minutes): ".../20261211-ch/rzc263451530vl.001.h5". */
export function rzcUrl(time: number): string {
  const d = new Date(time);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const day = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
  const doy = Math.floor((time - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
  const name = `rzc${p(d.getUTCFullYear() % 100)}${p(doy, 3)}${p(d.getUTCHours())}${p(d.getUTCMinutes())}vl.001.h5`;
  return `${METEOSWISS_RADAR}/${day}-ch/${name}`;
}

/** The cell of an LV95 point, or -1 outside the grid. */
export function rzcCell(east: number, north: number): number {
  const c = Math.floor((east - RZC_WEST) / 1000);
  const r = Math.floor((RZC_NORTH - north) / 1000);
  return c >= 0 && c < RZC_COLS && r >= 0 && r < RZC_ROWS ? r * RZC_COLS + c : -1;
}

/** The rain rate in mm/h per cell (NaN: no measurement there), from an RZC file. */
export function parseRzc(h5: Uint8Array): Float32Array {
  const file = new File(
    h5.buffer.slice(h5.byteOffset, h5.byteOffset + h5.byteLength) as ArrayBuffer,
  );
  const data = file.get("dataset1/data1/data") as Dataset | undefined;
  const what = (file.get("dataset1/data1/what") as { attrs?: Record<string, unknown> } | undefined)
    ?.attrs;
  if (!data || data.shape[0] !== RZC_ROWS || data.shape[1] !== RZC_COLS)
    throw new Error(`RZC: unexpected grid ${data?.shape}`);
  if (String(what?.quantity ?? "").replace(/\0/g, "") !== "RATE")
    throw new Error(`RZC: not a rain rate (${String(what?.quantity)})`);
  const gain = Number(what?.gain ?? 1);
  const offset = Number(what?.offset ?? 0);
  const nodata = what?.nodata;
  const out = new Float32Array(RZC_ROWS * RZC_COLS);
  const v = data.value;
  for (let i = 0; i < out.length; i++) {
    const x = v[i] ?? Number.NaN;
    out[i] = Number.isFinite(x) && x !== nodata ? x * gain + offset : Number.NaN;
  }
  return out;
}
