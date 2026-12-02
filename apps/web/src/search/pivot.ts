/**
 * Where a search looks when no place is open (the rule CoMaps uses): the device's position
 * while it is on the visible map, else the middle of the map. Someone who moved the map to
 * another city means that city; someone looking at the area around them means where they are,
 * not wherever the map's middle happens to be. The Android app has the same rule
 * (core/geo/Geo.kt `searchPivot`).
 */

/** A position older than this says nothing about where the user is now. */
export const PIVOT_POSITION_MAX_AGE_MS = 5 * 60_000;

/** west, south, east, north */
export type Bounds = [number, number, number, number];

export interface Fix {
  lngLat: [number, number];
  /** When it was taken (ms since the epoch). */
  at: number;
}

export function searchPivot(
  center: [number, number],
  bounds: Bounds | null,
  position: Fix | null,
  now: number,
): [number, number] {
  if (!position || !bounds || now - position.at > PIVOT_POSITION_MAX_AGE_MS) return center;
  const [lon, lat] = position.lngLat;
  const [w, s, e, n] = bounds;
  return lon >= w && lon <= e && lat >= s && lat <= n ? position.lngLat : center;
}

let lastFix: Fix | null = null;

/** The newest position the map's location button got (the blue dot). */
export function notePosition(lngLat: [number, number], at: number): void {
  lastFix = { lngLat, at };
}

export function lastPosition(): Fix | null {
  return lastFix;
}
