import { type Dataset, File } from "jsfive";

/**
 * GeoSphere Austria's precipitation nowcast (CC BY 4.0, "GeoSphere Austria"): a new run every
 * 15 minutes, its first step valid at its own time (the analysis of the 15 minutes before, from
 * radar and stations: INCA), then ~3 hours ahead in 15-minute steps; 1 km cells in Austria
 * Lambert (EPSG:31287) over Austria and its surroundings (8.1–17.7° E, 45.5–49.5° N). The last
 * six runs can be asked for (`forecast_offset`), so past frames get the analysis of the run of
 * their time. Without `start` the API leaves out the steps already past (the newest run's
 * analysis too): always ask with a time range. Limits: 5 requests a second, 240 an hour.
 */
export const GEOSPHERE_NOWCAST =
  "https://dataset.api.hub.geosphere.at/v1/grid/forecast/nowcast-v1-15min-1km";

/** The grid: 701 × 431 cells, cell centres from (20 km, 190 km), the first row the southern one. */
export const NOWCAST_COLS = 701;
export const NOWCAST_ROWS = 431;
const X0 = 20_000;
const Y0 = 190_000;
/** Runs the API keeps: the newest and five before it. */
export const NOWCAST_MAX_OFFSET = 5;
const STEP_MS = 15 * 60_000;

/** A run's precipitation from `start` to `end` (valid times; equal: one step). */
export function nowcastUrl(offset: number, start: number, end = start): string {
  const q = new URLSearchParams({
    parameters: "rr",
    bbox: "45.5,8.1,49.48,17.74",
    output_format: "netcdf",
    forecast_offset: String(offset),
  });
  q.set("start", new Date(start).toISOString().slice(0, 16));
  q.set("end", new Date(end).toISOString().slice(0, 16));
  return `${GEOSPHERE_NOWCAST}?${q}`;
}

/** The metadata: when the newest run started. */
export const NOWCAST_META = `${GEOSPHERE_NOWCAST}/metadata`;

export function parseNowcastRef(meta: { last_forecast_reftime?: string }): number | undefined {
  const t = Date.parse(meta.last_forecast_reftime ?? "");
  return Number.isFinite(t) ? t : undefined;
}

/** The runs the API has, newest first ("available_forecast_reftimes"): their offsets. */
export function parseNowcastRuns(meta: { available_forecast_reftimes?: unknown }): number[] {
  const list = Array.isArray(meta.available_forecast_reftimes)
    ? meta.available_forecast_reftimes
    : [];
  return list
    .map((v) => Date.parse(String(v)))
    .filter(Number.isFinite)
    .sort((a, b) => b - a);
}

/** The cell of an Austria Lambert point, or -1 outside the grid. */
export function nowcastCell(x: number, y: number): number {
  const c = Math.round((x - X0) / 1000);
  const r = Math.round((y - Y0) / 1000);
  return c >= 0 && c < NOWCAST_COLS && r >= 0 && r < NOWCAST_ROWS ? r * NOWCAST_COLS + c : -1;
}

/**
 * The steps of a nowcast file: valid time → rain rate in mm/h per cell. `rr` is the sum of the
 * 15 minutes before, int16 in units of 0.01 kg m⁻² (0.01 mm; checked against the API's point
 * series: 35 ↔ 0.35 kg m⁻²), negative where there is no value. The file says so in rr's
 * scale_factor and missing_value, but jsfive shows no attributes of it (2026-12): the values
 * are assumed, a scale_factor it does show is used.
 */
export function parseNowcast(
  nc: Uint8Array,
): Map<number, { rain: Float32Array; run: number | undefined }> {
  const file = new File(
    nc.buffer.slice(nc.byteOffset, nc.byteOffset + nc.byteLength) as ArrayBuffer,
  );
  const rr = file.get("rr") as Dataset | undefined;
  const time = file.get("time") as Dataset | undefined;
  // no steps (a run the API doesn't have yet answers with an empty file): the caller reads the
  // metadata again
  if (rr && rr.shape[0] === 0) return new Map();
  if (!rr || rr.shape[1] !== NOWCAST_ROWS || rr.shape[2] !== NOWCAST_COLS || !time)
    throw new Error(`nowcast: unexpected grid ${rr?.shape}`);
  // "minutes since 2026-12-11 15:45:00" (or days, for a single step)
  const units = /^(minutes|hours|days) since (\d{4}-\d\d-\d\d) (\d\d:\d\d(?::\d\d)?)/.exec(
    String(time.attrs.units ?? ""),
  );
  if (!units?.[1]) throw new Error(`nowcast: time units ${String(time.attrs.units)}`);
  const origin = Date.parse(`${units[2]}T${units[3]}Z`);
  const unit = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[units[1]] ?? 60_000;
  // 0.01 kg m⁻² per unit, 15 minutes → an hour
  const sf = rr.attrs.scale_factor;
  const perHour = (Number(Array.isArray(sf) ? sf[0] : (sf ?? 0.01)) || 0.01) * 4;
  const cells = NOWCAST_ROWS * NOWCAST_COLS;
  // the run a step is from: its time less its leadtime (hours; 0 for a run's analysis)
  const lead = file.get("leadtime") as Dataset | undefined;
  const leadUnit = /^hours/.test(String(lead?.attrs.units ?? "")) ? 3_600_000 : undefined;
  const v = rr.value;
  const out = new Map<number, { rain: Float32Array; run: number | undefined }>();
  for (let s = 0; s < (rr.shape[0] ?? 0); s++) {
    const t = origin + Number(time.value[s]) * unit;
    if (!Number.isFinite(t) || t % STEP_MS !== 0) continue;
    const l = leadUnit && lead ? Math.round(Number(lead.value[s]) * leadUnit) : Number.NaN;
    const run = Number.isFinite(l) ? t - l : undefined;
    const step = new Float32Array(cells);
    for (let i = 0; i < cells; i++) {
      const x = v[s * cells + i] ?? Number.NaN;
      // negative: no value (missing_value -999)
      step[i] = x >= 0 ? x * perHour : Number.NaN;
    }
    out.set(t, { rain: step, run });
  }
  return out;
}
