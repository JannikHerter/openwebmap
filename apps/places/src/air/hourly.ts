export const MAX_STATION_DISTANCE_M = 15_000;
export const POLL_MS = 60 * 60_000;
export const MAX_AGE_MS = 4 * 3600_000;

/** EEA pollutant → UBA hourly levels 0–3, in whole µg/m³ (v4/thresholds/json?use=airquality). */
export const PHENOMENA: Record<string, { code: string; bounds: [number, number, number, number] }> =
  {
    "8": { code: "NO2", bounds: [10, 30, 60, 100] },
    "7": { code: "O3", bounds: [24, 72, 144, 240] },
    "5": { code: "PM10", bounds: [9, 27, 54, 90] },
    "6001": { code: "PM2.5", bounds: [5, 15, 30, 50] },
  };

/** UBA level (0 very good … 4 very poor) of one value. */
export function levelOf(code: string, value: number): number | undefined {
  const p = Object.values(PHENOMENA).find((x) => x.code === code);
  if (!p || !Number.isFinite(value) || value < 0) return undefined;
  const i = p.bounds.findIndex((b) => Math.round(value) <= b);
  return i === -1 ? 4 : i;
}
