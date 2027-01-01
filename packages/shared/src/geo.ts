import type { Position } from "./index.ts";

/** Mean Earth radius in metres (IUGG), the sphere all distances here are measured on. */
export const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;

/** Great-circle (haversine) distance in metres between two `[lon, lat]` points. */
export function distanceM(a: Position, b: Position): number {
  return distanceLonLatM(a[0], a[1], b[0], b[1]);
}

/**
 * `distanceM` without the arrays, for hot loops: the same arithmetic, so the same result to
 * the last bit. The arguments are in `[lon, lat]` order like a `Position`: longitude first.
 */
export function distanceLonLatM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The length of a line: `distanceM` from point to point, to the last bit, with one cosine for each point instead of two. */
export function lineLengthM(line: readonly Position[]): number {
  let total = 0;
  let before = line[0];
  if (!before) return 0;
  let cosBefore = Math.cos(before[1] * RAD);
  for (let i = 1; i < line.length; i++) {
    const p = line[i] as Position;
    const cos = Math.cos(p[1] * RAD);
    const dLat = (p[1] - before[1]) * RAD;
    const dLon = (p[0] - before[0]) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + cosBefore * cos * Math.sin(dLon / 2) ** 2;
    total += 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
    before = p;
    cosBefore = cos;
  }
  return total;
}
