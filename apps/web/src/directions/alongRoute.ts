import { encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import {
  cumulative,
  distanceM,
  type LngLat,
  lineLength,
  pointAlong,
  type Snap,
  snapToLine,
  snapWithin,
} from "../lib/geo.ts";
import { type AlongQuery, nearbyStep, type Place, placesAlong, search } from "../search/photon.ts";

/**
 * "Search along the route" (fuel, charging, food, a chain …): one question to the geocoder for
 * the whole route (`/along`), and the places it answers in the order they come.
 */

export interface AlongPlace extends Place {
  /** Distance from the start of the route to the place's nearest route point. */
  alongM: number;
  /** Distance of the place from the route line. */
  offRouteM: number;
}

/** What was found; of `total` places the ones listed are spread over the whole route. */
export interface AlongAnswer {
  places: AlongPlace[];
  total: number;
  /** False: parts of the route weren't searched, or not for all of their places. */
  complete: boolean;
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

/** Longest line to put into the request's address: the geocoder reads at most 8 KB of it. */
const MAX_LINE_CHARS = 5500;

/** The line for the request, as exact as fits, and how far off the real one it may be. */
export function lineToSend(shape: LngLat[]): { line: string; offM: number } {
  for (let offM = 50; ; offM *= 2) {
    const line = encodePolyline(simplifyLine(shape, offM), 5);
    if (encodeURIComponent(line).length <= MAX_LINE_CHARS) return { line, offM };
  }
}

/** What the searches found that worked; an error only when all of them failed. */
async function whatWorked<T>(searches: Array<Promise<T>>, signal?: AbortSignal): Promise<T[]> {
  const results = await Promise.allSettled(searches);
  signal?.throwIfAborted();
  const found = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const failed = results.find((r) => r.status === "rejected");
  if (failed && !found.length) throw failed.reason;
  return found;
}

export async function searchAlongRoute(
  shape: LngLat[],
  query: AlongQuery,
  signal?: AbortSignal,
): Promise<AlongAnswer> {
  const { line, offM } = lineToSend(shape);
  const withinM = MAX_OFF_ROUTE_M + offM;
  const found = await placesAlong(line, withinM, query, signal);
  if (!found) return searchAroundPoints(shape, query, signal);
  // (twice: the line sent may be off to one side of the route, and the place to the other)
  return { ...found, places: alongTheLine(shape, found.places, withinM + offM) };
}

/**
 * For a search server without `/along`: its places around points of the route. On a long one the
 * circles leave gaps, and each only has the places nearest to its middle.
 */
async function searchAroundPoints(
  shape: LngLat[],
  { osmTags, extra = [], name }: AlongQuery,
  signal: AbortSignal = new AbortController().signal,
): Promise<AlongAnswer> {
  if (name) {
    const start = { index: 0, point: shape[0] as LngLat, distanceM: 0, alongM: 0 };
    const places = await namedStopsAhead(name, shape, start, [], signal);
    return { places, total: places.length, complete: false };
  }
  const { points, radiusKm } = samplePoints(shape);
  const found = await whatWorked(
    points.map((p) => nearbyStep(p, osmTags ?? [], { radiusKm, limit: 30, extra, signal })),
    signal,
  );
  const places = alongTheLine(
    shape,
    found.flatMap((a) => a.answer),
  );
  const gaps = lineLength(shape) / (points.length - 1) > 2000 * radiusKm;
  return {
    // (the first ones: of more, the end of the route is missing)
    places: places.slice(0, 40),
    total: places.length,
    complete:
      places.length <= 40 && !gaps && found.length === points.length && !found.some((a) => a.full),
  };
}

/** Same limits as Android's namedStopsAhead. Only a submitted name starts a search. */
export async function namedStopsAhead(
  query: string,
  shape: LngLat[],
  snap: Snap,
  waypoints: Array<Place | null>,
  signal: AbortSignal,
): Promise<AlongPlace[]> {
  const ahead = [snap.point, ...shape.slice(snap.index + 1)];
  const metres = cumulative(ahead);
  const left = metres.at(-1) ?? 0;
  if (!left) return [];
  const count = Math.min(3, Math.ceil(left / 50_000));
  const lists = await whatWorked(
    Array.from({ length: count }, (_, i) => {
      const near = pointAlong(ahead, metres, (left * (i + 0.5)) / count).point;
      return search(query, { near, zoom: 10, limit: 20, brands: true, signal }).then(
        (found) => found.places,
      );
    }),
    signal,
  );
  // Choose by the best rank in any section before sorting in route order. Otherwise nearby
  // matches (the restaurant at a store, for instance) can crowd out the store itself.
  const rank = new Map<string, number>();
  for (const list of lists) {
    for (const [i, p] of list.entries()) rank.set(p.id, Math.min(i, rank.get(p.id) ?? i));
  }
  return (
    alongTheLine(ahead, lists.flat(), 6000)
      .filter(
        (p) => !waypoints.some((w) => w && (w.id === p.id || distanceM(w.lngLat, p.lngLat) < 40)),
      )
      // On a straight road a place just passed would otherwise snap to the very start.
      .filter((p) => p.alongM > 1 || (snapToLine(shape, p.lngLat)?.alongM ?? 0) >= snap.alongM)
      .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
      .slice(0, 4)
      .sort((a, b) => a.alongM - b.alongM)
      .map((p) => ({ ...p, alongM: p.alongM + snap.alongM }))
  );
}

export const MAX_WAYPOINTS = 6;

/** The trip's stops with one more, where it comes along the route (without one: the last stop). */
export function withStop(
  waypoints: Array<Place | null>,
  place: Place,
  shape: LngLat[] | undefined,
  alongM = shape && snapToLine(shape, place.lngLat)?.alongM,
): Array<Place | null> {
  const points = waypoints.map((w) => w?.lngLat ?? place.lngLat);
  const at =
    shape && alongM !== undefined ? insertIndex(shape, points, alongM) : waypoints.length - 1;
  return waypoints.toSpliced(at, 0, place);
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
