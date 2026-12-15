import { cumulative, type LngLat, pointAlong, snapToLine, snapWithin } from "../lib/geo.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";

/**
 * "Search along the route" (fuel, charging, food …): Photon's tag-filtered reverse search
 * around evenly spaced points of the route, then only places close to the line itself,
 * ordered by where they come along the route.
 */

export interface AlongPlace extends Place {
  /** Distance from the start of the route to the place's nearest route point. */
  alongM: number;
  /** Distance of the place from the route line. */
  offRouteM: number;
}

const MAX_QUERIES = 14;
const MAX_OFF_ROUTE_M = 1500;

/** Points to search around: every `spacingM`, at most MAX_QUERIES, start and end included. */
export function samplePoints(shape: LngLat[]): { points: LngLat[]; radiusKm: number } {
  const cum = cumulative(shape);
  const total = cum[cum.length - 1] ?? 0;
  const n = Math.max(2, Math.min(MAX_QUERIES, Math.ceil(total / 4000) + 1));
  const spacing = total / (n - 1);
  const points = Array.from({ length: n }, (_, i) => pointAlong(shape, cum, i * spacing).point);
  // circles must overlap along the line; capped so a long trip doesn't search whole regions
  const radiusKm = Math.min(6, Math.max(1.5, (spacing / 1000) * 0.6));
  return { points, radiusKm };
}

/** Keeps places near the line, deduplicated, in route order. */
export function alongTheLine(shape: LngLat[], places: Place[], maxOffM = MAX_OFF_ROUTE_M) {
  if (!places.length) return [];
  const near = snapWithin(shape, maxOffM);
  const seen = new Set<string>();
  const out: AlongPlace[] = [];
  for (const p of places) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const snap = near(p.lngLat);
    if (!snap) continue;
    out.push({ ...p, alongM: snap.alongM, offRouteM: snap.distanceM });
  }
  return out.sort((a, b) => a.alongM - b.alongM);
}

export async function searchAlongRoute(
  shape: LngLat[],
  osmTags: string[],
  signal?: AbortSignal,
): Promise<AlongPlace[]> {
  const { points, radiusKm } = samplePoints(shape);
  const results = await Promise.all(
    points.map((p) =>
      nearbyPlaces(p, osmTags, { radiusKm, limit: 30, ...(signal ? { signal } : {}) }).catch(
        (err: unknown) => {
          if ((err as Error).name === "AbortError") throw err;
          return [] as Place[];
        },
      ),
    ),
  );
  return alongTheLine(shape, results.flat()).slice(0, 40);
}

/**
 * Where a new stop goes so the trip still runs in route order: before the first existing
 * waypoint that comes later along the route.
 */
export function insertIndex(shape: LngLat[], waypoints: LngLat[], alongM: number): number {
  for (let i = 1; i < waypoints.length - 1; i++) {
    const w = waypoints[i];
    const snap = w ? snapToLine(shape, w) : undefined;
    if (snap && snap.alongM > alongM) return i;
  }
  return waypoints.length - 1;
}
