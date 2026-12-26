import {
  MAX_MATRIX_PAIRS,
  type RouteOptions,
  type StreetMode,
  travelTimes,
} from "../directions/valhalla.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";

/** A place to meet and how long each person needs to get there. */
export interface MeetingPlace {
  place: Place;
  timesS: number[];
}

const MEETING_TAGS = ["amenity:cafe", "amenity:restaurant", "amenity:pub"];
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
  const targets = candidates.map((p) => p.lngLat);
  const times = await travelTimes(people, targets, mode, options, true, signal);
  return rankMeetingPlaces(candidates, times).slice(0, 3);
}
