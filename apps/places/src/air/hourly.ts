export const MAX_STATION_DISTANCE_M = 15_000;
export const POLL_MS = 60 * 60_000;
export const MAX_AGE_MS = 4 * 3600_000;

/** Phenomenon id → component, and the upper bounds of UBA's levels 0–3 (µg/m³). */
export const PHENOMENA: Record<string, { code: string; bounds: [number, number, number, number] }> =
  {
    "8": { code: "NO2", bounds: [20, 40, 100, 200] },
    "7": { code: "O3", bounds: [60, 120, 180, 240] },
    "5": { code: "PM10", bounds: [20, 35, 50, 100] },
    "6001": { code: "PM2.5", bounds: [10, 20, 25, 50] },
  };

/** UBA level (0 very good … 4 very poor) of one value. */
export function levelOf(code: string, value: number): number | undefined {
  const p = Object.values(PHENOMENA).find((x) => x.code === code);
  if (!p || !Number.isFinite(value) || value < 0) return undefined;
  const i = p.bounds.findIndex((b) => value <= b);
  return i === -1 ? 4 : i;
}
