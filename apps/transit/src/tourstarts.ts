import { distanceM, type LatLon } from "./geo.ts";
import type { Motis } from "./motis.ts";
import type { CarParks } from "./parkride.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Where a Tour to a goal (a peak, a hut, a viewpoint) can start and end: the stops and the
 * hikers' car parks within a few hours' hike of it, with the hiking time (GLOSSARY.md: a
 * designed Tour; #178). One Valhalla matrix from the goal with a hike's costing (the web
 * app's `hiking` options), not a shortest-path tree: a 3 h walking tree is hundreds of MB.
 * The clients rank the pairs of start and end by the whole Outing (ADR 0019).
 */

export interface TourStart {
  name: string;
  lat: number;
  lon: number;
  /** Hiking time from the goal (Valhalla's, not DIN 33466: there are no heights here). */
  timeS: number;
  distM: number;
  /** A stop: MOTIS' id; a car park: OSM's ("w123"). */
  id: string;
}

export interface TourStarts {
  stops: TourStart[];
  carParks: TourStart[];
}

/** At most this many of each are timed (the nearest in a straight line): one matrix each. */
const MAX_TIMED = 100;
/** At most this many of each are answered (the quickest). */
const MAX_ANSWERED = 20;
/** Straight-line speed a hike can't beat (m/s): farther ones aren't timed. */
const HIKE_SPEED = 1.5;

/** Valhalla's options for a hike up to SAC `sac` (web: directions/travelOptions.ts `hiking`). */
export function hikingOptions(sac: number, walkSpeedMs: number): Record<string, unknown> {
  return {
    pedestrian: {
      max_hiking_difficulty: Math.min(6, Math.max(1, Math.round(sac))),
      use_tracks: 0.8,
      use_hills: 0.8,
      walking_speed: walkSpeedMs * 3.6,
    },
  };
}

export async function tourStarts(
  deps: { motis: Motis; valhalla: Valhalla; carParks?: CarParks },
  goal: LatLon,
  maxS: number,
  sac: number,
  signal?: AbortSignal,
  /** Shorter hikes are left out before the quickest are chosen (a stop at the goal is no start). */
  minS = 0,
): Promise<TourStarts> {
  const radius = maxS * HIKE_SPEED;
  const options = hikingOptions(sac, deps.valhalla.walkSpeed);
  // a station's platforms are one place to start from: the nearest of each name
  const stops = new Map<string, { name: string; lat: number; lon: number; id: string }>();
  for (const s of (await deps.motis.stopsNear(goal, radius, signal)).sort(
    (a, b) => distanceM(goal, a) - distanceM(goal, b),
  ))
    if (!stops.has(s.name))
      stops.set(s.name, { name: s.name, lat: s.lat, lon: s.lon, id: s.stopId });
  const carParks = (deps.carParks?.near(goal, radius) ?? [])
    .filter((c) => c.hiking)
    .map((c) => ({ name: c.name, lat: c.lat, lon: c.lon, id: c.id }));
  const timed = async (places: Array<{ name: string; lat: number; lon: number; id: string }>) => {
    const near = places.slice(0, MAX_TIMED);
    if (!near.length) return [];
    const [row] = await deps.valhalla.matrix([goal], near, "pedestrian", signal, 100, options);
    return near
      .map((p, i) => ({ ...p, t: row?.[i] }))
      .filter((p) => !!p.t && p.t.timeS <= maxS && p.t.timeS >= minS)
      .map(({ t, ...p }) => ({
        ...p,
        timeS: Math.round(t?.timeS ?? 0),
        distM: Math.round(t?.distM ?? 0),
      }))
      .sort((a, b) => a.timeS - b.timeS)
      .slice(0, MAX_ANSWERED);
  };
  const [s, c] = await Promise.all([timed([...stops.values()]), timed(carParks)]);
  return { stops: s, carParks: c };
}
