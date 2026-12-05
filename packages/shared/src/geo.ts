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
