import type { ChargeLocation } from "@openwebmap/shared";
import { decodePolyline, encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import { bboxOf, type LngLat } from "../lib/geo.ts";
import { inCountries } from "../lib/region.ts";

/** The ordinary /charging/along query for one stop. */
export const ALONG_M = 2000;
export const POINT_EVERY_M = 500;
/** Shorter than the service allows to stay below 300 sites in dense areas. */
const STRETCH_M = 180_000;
export const STRETCH_RADIUS_M = 2900;

/**
 * Ask for up to four overlapping stretches at once. One whole search window must
 * fit in the overlap: we never join answers (different live states, duplicates).
 * A stretch must cover at least two windows even if the car uses its whole range.
 *
 * Only the outer search is simplified. Over 180 km in our region (at most 1.62°
 * of latitude) longitude scale changes by <7%. A 500 m sample skips vertices
 * <500 m from its start, so its chord stays within 535 m of the road (compare
 * to the last segment before the next sample). Add 200 m simplification,
 * 2 m for rounding and 1.07 × 2000 m for the window. All candidates fit
 * within the 2900 m search.
 */
export function chargingStretches(shape: LngLat[], cum: number[], start: number, reach: number) {
  const stretches: { from: number; to: number; line: LngLat[] }[] = [];
  const width = 0.4 * reach;
  if (reach + width > STRETCH_M) return stretches;
  // Looking ahead trades a larger download for fewer round trips.
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData)
    return stretches;
  // The destination isn't a charging stop. Keep it out of the extra GETs.
  const last = cum.at(-2) ?? 0;
  let from = start;
  let first = 0;
  let end = 0;
  while (from < last && stretches.length < 4) {
    const to = Math.min(from + STRETCH_M, last);
    while (first < cum.length && (cum[first] as number) < from) first++;
    while (end < cum.length - 1 && (cum[end] as number) <= to) end++;
    const part = shape.slice(first, end);
    if (part.length < 2 || !part.every(inCountries)) break;
    const line = simplifyLine(part, 200);
    // Bound the upload and the service's distance checks on winding roads.
    if (line.length > 100) break;
    stretches.push({ from, to, line });
    if (to + width >= last) break;
    from = to - width;
  }
  return stretches;
}

/**
 * Reproduce ChargingStore.along on the *original* precision-5 query, including
 * nearest-first order. The picker can keep the first of two equally good sites.
 * Ask the service itself on truncation or where rounding or grid order can decide.
 */
export function chargersInWindow(locations: ChargeLocation[], window: LngLat[]) {
  if (locations.length >= 300) return undefined;
  const line = decodePolyline(encodePolyline(window, 5), 5);
  const kx = 111_320 * Math.cos(((line[0]?.[1] ?? 50) * Math.PI) / 180);
  const ky = 110_540;
  const [w, s, e, n] = bboxOf(line);
  const padX = (ALONG_M + 1) / kx;
  const padY = (ALONG_M + 1) / ky;
  const found: { loc: ChargeLocation; d: number }[] = [];
  for (const loc of locations) {
    const [lon, lat] = loc.lngLat;
    if (lon < w - padX || lon > e + padX || lat < s - padY || lat > n + padY) continue;
    let d = Number.POSITIVE_INFINITY;
    for (let i = 0; i < line.length; i++) {
      const a = line[i] as LngLat;
      const b = line[i + 1] ?? a;
      const ax = (a[0] - lon) * kx;
      const ay = (a[1] - lat) * ky;
      const dx = (b[0] - a[0]) * kx;
      const dy = (b[1] - a[1]) * ky;
      const len = dx * dx + dy * dy;
      const t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
      d = Math.min(d, Math.hypot(ax + t * dx, ay + t * dy));
    }
    if (Math.abs(d - ALONG_M) < 1e-6) return undefined;
    if (d <= ALONG_M) found.push({ loc, d });
  }
  found.sort((a, b) => a.d - b.d);
  for (const [i, a] of found.entries()) {
    const b = found[i + 1];
    if (!b || b.d - a.d >= 1e-6) continue;
    // Identical coordinates always visit the same grid cell in feed order.
    if (a.loc.lngLat[0] !== b.loc.lngLat[0] || a.loc.lngLat[1] !== b.loc.lngLat[1])
      return undefined;
  }
  return found.map(({ loc }) => loc);
}
