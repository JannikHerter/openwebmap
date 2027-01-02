import type { ChargeLocation } from "@openwebmap/shared";
import { encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import { fetchChargingAlong, namesOperator, placeFromLocation } from "../charging/charging.ts";
import {
  cumulative,
  densify,
  distanceM,
  type LngLat,
  lineLength,
  pointAlong,
  type Snap,
  snapToLine,
  snapWithin,
} from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { fetchFacilities, withFacilities } from "../place/facilities.ts";
import { type AlongQuery, nearbyStep, type Place, placesAlong, search } from "../search/photon.ts";
import { chunkShape } from "./trace.ts";

/**
 * "Search along the route" (fuel, charging, food, a chain …): one question to the geocoder for
 * the whole route (`/along`), and the places it answers in the order they come. Public feeds add charging stations and toilets.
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
  /** Feed rows actually shown, for their credits. City feeds can share a national site's id. */
  charging?: ChargeLocation[];
}

const MAX_QUERIES = 14;
const MAX_ALONG = 40;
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
export function lineToSend(shape: LngLat[]) {
  for (let offM = 50; ; offM *= 2) {
    const points = simplifyLine(shape, offM);
    const line = encodePolyline(points, 5);
    if (points.length <= 2000 && encodeURIComponent(line).length <= MAX_LINE_CHARS)
      return { line, offM, points };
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
  const whole = lineToSend(shape);
  const fromIndex = async (limit = MAX_ALONG) => {
    const withinM = MAX_OFF_ROUTE_M + whole.offM;
    const found = await placesAlong(whole.line, withinM, query, signal, limit);
    if (!found) return searchAroundPoints(shape, query, signal);
    // The line sent may be off to one side of the route, and the place to the other.
    return { ...found, places: alongTheLine(shape, found.places, withinM + whole.offM) };
  };
  // Registers don't know names or OSM filters. A chip and a typed kind ask the same question.
  if (query.name || query.extra?.length || query.osmTags?.length !== 1) return fromIndex();
  if (query.osmTags[0] === "amenity:toilets") {
    // One circle covers the whole corridor up to the facilities service's 25 km limit.
    const metres = cumulative(shape);
    const length = metres.at(-1) ?? 0;
    const km = (length / 2 + MAX_OFF_ROUTE_M) / 1000;
    if (km > 25) return fromIndex();
    const center = pointAlong(shape, metres, length / 2).point;
    // Match against up to 100 OSM hits before choosing the 40 to show.
    const [known, rows] = await Promise.all([
      fromIndex(100),
      fetchFacilities(center, km, signal).catch(() => []),
    ]);
    signal?.throwIfAborted();
    const toilets = rows.filter((f) => f.kind === "toilets");
    const near = snapWithin(shape, MAX_OFF_ROUTE_M);
    const all = withFacilities(known.places, toilets, center, km, (p) => {
      const snap = near(p.lngLat);
      return snap && { ...p, alongM: snap.alongM, offRouteM: snap.distanceM };
    });
    const added = all.length - known.places.length;
    return {
      places: spreadPlaces(all, length),
      total: known.total + added,
      complete:
        known.complete && toilets.length < 100 && (!added || known.total <= known.places.length),
    };
  }
  if (query.osmTags[0] !== "amenity:charging_station") return fromIndex();

  // Cities can fill the 300-site reply before the stations between them get a chance.
  // Start with 25 km. On long trips allow 17 pieces plus one for rounding at vertices,
  // staying below the service's 300 km per request even on a 5,000 km route.
  const length = lineLength(shape);
  const pieceM = Math.min(290_000, Math.max(25_000, length / 17));
  const parts =
    length <= pieceM
      ? [whole]
      : chunkShape(densify(shape, 1000), pieceM).map(({ points }) => lineToSend(points));
  const [index, ...replies] = await Promise.allSettled([
    fromIndex(),
    ...parts
      .slice(0, 18)
      .map(({ points, offM }) => fetchChargingAlong(points, signal, 0, MAX_OFF_ROUTE_M + offM)),
  ] as const);
  signal?.throwIfAborted();
  const known =
    index.status === "fulfilled" ? index.value : { places: [], total: 0, complete: false };
  // As in Nearby, keep the mapped station when the feed describes the same site.
  const mapped = (loc: ChargeLocation) =>
    known.places.some((p) => {
      const d = distanceM(p.lngLat, loc.lngLat);
      return d < 40 || (d < 200 && namesOperator(p.name, loc));
    });
  let complete = known.complete && replies.length === parts.length;
  const sites = new Map<string, ChargeLocation>();
  const added: Place[] = [];
  for (const reply of replies) {
    if (reply.status === "rejected") {
      complete = false;
      continue;
    }
    // The service only returns the 300 nearest to the line.
    if (reply.value.locations.length >= 300) complete = false;
    for (const loc of reply.value.locations) {
      if (mapped(loc)) continue;
      const place = placeFromLocation(loc, t("charging"));
      if (sites.has(place.id)) continue;
      sites.set(place.id, loc);
      added.push(place);
    }
  }
  const near = alongTheLine(shape, added);
  if (!near.length) {
    if (index.status === "rejected") throw index.reason;
    return { ...known, complete };
  }
  const all = [...known.places, ...near];
  const places = spreadPlaces(all, length);
  return {
    places,
    charging: places.flatMap((p) => sites.get(p.id) ?? []),
    // Count distinct candidates. Unlisted geocoder hits can include the same sites.
    total: all.length,
    complete,
  };
}

/** As in the geocoder's along.rs: the nearest per stretch, then the next nearest, in route order. */
function spreadPlaces(places: AlongPlace[], length: number): AlongPlace[] {
  if (places.length > MAX_ALONG) {
    const taken = new Uint32Array(MAX_ALONG);
    places = places
      .sort((a, b) => a.offRouteM - b.offRouteM)
      .map((place) => {
        const stretch = Math.min(
          MAX_ALONG - 1,
          Math.floor((place.alongM / Math.max(1, length)) * MAX_ALONG),
        );
        const rank = taken[stretch] ?? 0;
        taken[stretch] = rank + 1;
        return { place, rank };
      })
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_ALONG)
      .map(({ place }) => place);
  }
  return places.sort((a, b) => a.alongM - b.alongM);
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
    places: places.slice(0, MAX_ALONG),
    total: places.length,
    complete:
      places.length <= MAX_ALONG &&
      !gaps &&
      found.length === points.length &&
      !found.some((a) => a.full),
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
