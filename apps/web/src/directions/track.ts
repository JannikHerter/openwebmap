import { decodePolyline } from "@openwebmap/shared/polyline";
import { cumulative, distanceM, type LngLat } from "../lib/geo.ts";
import { MAX_GAP_M, MISSED_STOP_M } from "./trace.ts";
import { joinTrips } from "./trackParts.ts";
import type { ValhallaTrip } from "./valhalla.ts";

const MAX_TRACK_POINTS = 1500;

/**
 * Taking every nth point can turn a straight motorway into a gap over 2 km. Keep the
 * last point before each kilometre would be exceeded, then sample the rest evenly.
 * A longer step in the file keeps both ends. Unlike a known route, an imported track
 * can have real gaps, so never invent points between them.
 */
export function trackShape(track: LngLat[]): LngLat[] {
  if (track.length <= MAX_TRACK_POINTS) return track;
  const keep = new Set([0, track.length - 1]);
  const metres = cumulative(track);
  let start = 0;
  for (const [i, m] of metres.entries()) {
    if (m - (metres[start] as number) > MAX_GAP_M) {
      start = i - 1;
      keep.add(start);
    }
  }
  // Every two stretches span over a kilometre: at most 390 on a 195 km track.
  const step = Math.ceil(track.length / Math.max(1, MAX_TRACK_POINTS - keep.size));
  return track.filter((_, i) => i % step === 0 || keep.has(i));
}

/** Even a single, successful match can silently leave out one end of the track. */
export function coversTrack(track: LngLat[], matched: LngLat[]): boolean {
  if (matched.length < 2) return false;
  for (const i of [0, -1]) {
    const stop = track.at(i);
    const at = matched.at(i);
    if (!stop || !at || distanceM(stop, at) >= MISSED_STOP_M) return false;
  }
  return true;
}

/**
 * A split trace puts the rest of the track in "alternates", in travel order. Route
 * short gaps between the matched ends. Bound the work and refuse a partial trip if
 * the router cannot connect them, or moves either end away from the matched road.
 */
export async function connectTrace(
  shape: LngLat[],
  first: ValhallaTrip,
  rest: { trip: ValhallaTrip }[],
  routeGap: (ends: LngLat[]) => Promise<ValhallaTrip | undefined>,
): Promise<ValhallaTrip | undefined> {
  if (rest.length > 4) return;
  // Longer steps in the file may be straight roads. Account for each in order:
  // Valhalla can also silently drop an isolated point, even the destination.
  const straight: LngLat[][] = [];
  for (const [i, to] of shape.entries()) {
    const from = shape[i - 1];
    if (from && distanceM(from, to) > 2000) straight.push([from, to]);
  }
  if (straight.length > rest.length) return;
  if (!rest.length) return first;
  const trips = [first];
  let previous = first;
  for (const { trip } of rest) {
    const from = decodePolyline(previous.legs.at(-1)?.shape ?? "", 6).at(-1);
    const to = decodePolyline(trip.legs[0]?.shape ?? "", 6)[0];
    if (!from || !to) return;
    const gap = distanceM(from, to);
    // Allow rounding and repeated endpoints, in order. No bend or backtracking.
    const sameStep = (line: LngLat[]) => {
      const end = line.findIndex((p) => distanceM(from, p) > 1);
      return end > 0 && line.slice(end).every((p) => distanceM(to, p) <= 1);
    };
    if (gap > 5000 || (gap > 2000 && !sameStep(straight.shift() ?? []))) return;
    const link = await routeGap([from, to]);
    if (!link || (gap > 2000 && !sameStep(decodePolyline(link.legs[0]?.shape ?? "", 6)))) return;
    trips.push(link, trip);
    previous = trip;
  }
  if (straight.length) return;
  return joinTrips(trips);
}
