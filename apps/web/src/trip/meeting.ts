import {
  costingFor,
  costingOptions,
  type RouteOptions,
  type StreetMode,
} from "../directions/valhalla.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";

/** A place to meet and how long each person needs to get there. */
export interface MeetingPlace {
  place: Place;
  timesS: number[];
}

const MEETING_TAGS = ["amenity:cafe", "amenity:restaurant", "amenity:pub"];
/** Router limit for one matrix request (scripts/data/valhalla-limits.sh). */
const MAX_MATRIX_PAIRS = 100;
const MAX_CANDIDATES = 12;

export function meetingCentre(people: LngLat[]): LngLat {
  const lon = people.reduce((sum, p) => sum + p[0], 0) / people.length;
  const lat = people.reduce((sum, p) => sum + p[1], 0) / people.length;
  return [lon, lat];
}

/** Wider when people are far apart, so the search still finds somewhere central. */
export function meetingRadiusKm(people: LngLat[], centre: LngLat): number {
  const farthest = Math.max(...people.map((p) => distanceM(p, centre)));
  return Math.min(12, Math.max(1.5, (farthest / 1000) * 0.3));
}

/**
 * Fair first: the place where the person with the longest trip has the shortest one, then the
 * lowest total. Places someone can't reach are dropped. `times[person][place]` in seconds.
 */
export function rankMeetingPlaces(
  places: Place[],
  times: Array<Array<number | null | undefined>>,
): MeetingPlace[] {
  const ranked: Array<MeetingPlace & { longest: number; total: number }> = [];
  places.forEach((place, column) => {
    const timesS = times.map((row) => row[column]);
    if (timesS.some((v) => typeof v !== "number")) return;
    const known = timesS as number[];
    ranked.push({
      place,
      timesS: known,
      longest: Math.max(...known),
      total: known.reduce((sum, v) => sum + v, 0),
    });
  });
  return ranked
    .sort((a, b) => a.longest - b.longest || a.total - b.total)
    .map(({ place, timesS }) => ({ place, timesS }));
}

async function travelTimes(
  people: LngLat[],
  places: Place[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<Array<Array<number | null>>> {
  const at = ([lon, lat]: LngLat) => ({ lon, lat });
  const res = await fetch("/api/route/sources_to_targets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sources: people.map(at),
      targets: places.map((p) => at(p.lngLat)),
      costing: costingFor(mode, options),
      costing_options: costingOptions(mode, options, true),
    }),
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`meeting point: HTTP ${res.status}`);
  const data = (await res.json()) as {
    sources_to_targets: Array<Array<{ time?: number | null }>>;
  };
  return data.sources_to_targets.map((row) => row.map((cell) => cell.time ?? null));
}

/** Cafés and restaurants around the middle, best for everyone first. */
export async function findMeetingPlaces(
  people: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<MeetingPlace[]> {
  const centre = meetingCentre(people);
  const radiusKm = meetingRadiusKm(people, centre);
  const search = (km: number) =>
    nearbyPlaces(centre, MEETING_TAGS, { radiusKm: km, limit: 40, ...(signal ? { signal } : {}) });
  let found = await search(radiusKm);
  // the middle of two towns is often a field
  if (!found.length) found = await search(Math.min(25, radiusKm * 3));
  if (!found.length) return [];
  const limit = Math.min(MAX_CANDIDATES, Math.floor(MAX_MATRIX_PAIRS / people.length));
  const candidates = [...found]
    .sort((a, b) => distanceM(a.lngLat, centre) - distanceM(b.lngLat, centre))
    .slice(0, limit);
  const times = await travelTimes(people, candidates, mode, options, signal);
  return rankMeetingPlaces(candidates, times).slice(0, 3);
}
