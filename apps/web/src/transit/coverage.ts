import type { LngLat } from "../lib/geo.ts";

/**
 * Belgium, roughly (about 1–3 km off along the borders). No Belgian timetables are imported
 * yet (the feeds need a registration, docs/data-sources/transit.md), so a trip that starts or
 * ends there gets an explanation instead of a bare "no route".
 */
const BELGIUM: LngLat[] = [
  [2.54, 51.09],
  [3.37, 51.37],
  [3.83, 51.21],
  [4.24, 51.35],
  [4.38, 51.45],
  [4.84, 51.48],
  [5.1, 51.43],
  [5.24, 51.26],
  [5.5, 51.3],
  [5.84, 51.16],
  [5.64, 50.85],
  [5.7, 50.76],
  [6.02, 50.75],
  [6.27, 50.62],
  [6.4, 50.33],
  [6.13, 50.13],
  [5.75, 49.99],
  [5.9, 49.65],
  [5.82, 49.55],
  [5.47, 49.5],
  [4.86, 49.79],
  [4.8, 50.15],
  [4.23, 49.96],
  [4.14, 50.27],
  [3.71, 50.3],
  [3.29, 50.53],
  [3.02, 50.77],
  [2.63, 50.82],
];

/** Ray casting: whether a point is inside a ring (first vertex not repeated). */
export function insideRing([x, y]: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as LngLat;
    const [xj, yj] = ring[j] as LngLat;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a public transport trip touches an area without timetables. */
export function outsideTransitCoverage(points: LngLat[]): boolean {
  return points.some((p) => insideRing(p, BELGIUM));
}
