import { MAX_MATRIX_PAIRS, travelTimes } from "../directions/stopPlanning.ts";
import type { RouteOptions, StreetMode } from "../directions/travelOptions.ts";
import { fetchPlaceDuration } from "../directions/valhalla.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";

/** A place to meet and how long each person needs to get there. */
export interface MeetingPlace {
  place: Place;
  timesS: number[];
}

const MEETING_TAGS = ["amenity:cafe", "amenity:restaurant", "amenity:pub"];
const MAX_CANDIDATES = 12;
const MAX_DIRECT_ROUTES = 3;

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

/**
 * The driving matrix can miss every way out of a street with restricted access, even when
 * Directions can leave it. Try only a few direct routes, without moving or omitting anyone.
 * Prefer places needing the fewest checks, breaking ties by the longest known trip.
 */
async function checkMissingDrives(
  people: LngLat[],
  targets: LngLat[],
  times: (number | null)[][],
  options: RouteOptions,
  signal?: AbortSignal,
) {
  const places = targets.map((to, column) => ({
    to,
    column,
    missing: people.flatMap((from, i) => {
      const row = times[i];
      return row && row[column] === null ? [{ from, row }] : [];
    }),
    longest: Math.max(...times.map((row) => row[column] ?? 0)),
  }));
  places.sort((a, b) => a.missing.length - b.missing.length || a.longest - b.longest);
  // As for detours, time all drives at the matrix's usual motorway speed.
  const usual = { ...options, speeds: {} };
  const checks: Promise<void>[] = [];
  for (const { to, column, missing } of places) {
    if (checks.length + missing.length > MAX_DIRECT_ROUTES) break;
    for (const { from, row } of missing) {
      checks.push(
        fetchPlaceDuration(from, to, "auto", usual, signal, true)
          .then((time) => {
            row[column] = time;
          })
          .catch(() => signal?.throwIfAborted()),
      );
    }
  }
  await Promise.all(checks);
}

/** Empty if the search found no venues, null if no venue has a route for everyone. */
export async function findMeetingPlaces(
  people: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<MeetingPlace[] | null> {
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
  let ranked = rankMeetingPlaces(candidates, times);
  if (!ranked.length && mode === "auto") {
    signal?.throwIfAborted();
    await checkMissingDrives(people, targets, times, options, signal);
    ranked = rankMeetingPlaces(candidates, times);
  }
  return ranked.length ? ranked.slice(0, 3) : null;
}
