/** Small geometry helpers (WGS84, distances in metres). */

import { distanceLonLatM } from "@openwebmap/shared/geo";

export interface LatLon {
  lat: number;
  lon: number;
}

const RAD = Math.PI / 180;

/** Great-circle distance in metres (the shared haversine, for `{ lat, lon }` objects). */
export function distanceM(a: LatLon, b: LatLon): number {
  return distanceLonLatM(a.lon, a.lat, b.lon, b.lat);
}

/**
 * Swaps the two values of a pair. The shared polyline functions (`@openwebmap/shared/polyline`)
 * take and return `[lon, lat]`; this service's shapes are `[lat, lon]` (MOTIS' order). The same
 * swap converts both ways: `decodePolyline(s, 6).map(swapLatLon)` gives `[lat, lon]`,
 * `encodePolyline(shape.map(swapLatLon), 6)` encodes a `[lat, lon]` shape.
 */
export const swapLatLon = ([a, b]: readonly [number, number]): [number, number] => [b, a];

/**
 * Distance in metres for points a few km apart (local equirectangular projection, < 0.1 %
 * off at that range): for the hot loops.
 */
export function nearDistanceM(a: LatLon, b: LatLon): number {
  const kx = 111_320 * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const dx = (b.lon - a.lon) * kx;
  const dy = (b.lat - a.lat) * 110_574;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Metres per degree of longitude at a latitude (local equirectangular projection). */
export function metresPerDegLon(lat: number): number {
  return 111_320 * Math.cos(lat * RAD);
}
export const METRES_PER_DEG_LAT = 110_574;

/** Bounding box around a point: [minLat, minLon, maxLat, maxLon]. */
export function boxAround(p: LatLon, radiusM: number): [number, number, number, number] {
  const dLat = radiusM / METRES_PER_DEG_LAT;
  const dLon = radiusM / metresPerDegLon(p.lat);
  return [p.lat - dLat, p.lon - dLon, p.lat + dLat, p.lon + dLon];
}

/**
 * Closest point on segment a→b to p, in a local projection around p. Returns the fraction
 * along the segment (0..1) and the distance in metres.
 */
export function projectOnSegment(
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
  kx: number,
): { t: number; distM: number } {
  const ky = METRES_PER_DEG_LAT;
  const ax = (aLon - pLon) * kx;
  const ay = (aLat - pLat) * ky;
  const bx = (bLon - pLon) * kx;
  const by = (bLat - pLat) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const x = ax + t * dx;
  const y = ay + t * dy;
  return { t, distM: Math.sqrt(x * x + y * y) };
}
