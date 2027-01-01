import { type Exit, type StationExits, throughExit } from "./exits.ts";
import type { LatLon } from "./geo.ts";
import type { Motis, MotisStop, PlanOffset } from "./motis.ts";
import type { ExpansionTree, Reach } from "./tree.ts";
import type { Costing, Valhalla } from "./valhalla.ts";

/** How a stop is reached on foot from a point (or the point from the stop). */
export interface StopWalk {
  stop: MotisStop;
  /** Exact seconds; offsets use whole minutes, rounded up like MOTIS. */
  timeS: number;
  distM: number;
  /** The stop's place among the walks, or that of its `exit`. */
  reach: Reach;
  /** The station's exit that the walk leads through, where the publisher says how long that takes. */
  exit?: Exit;
}

export interface WalkAccess {
  point: LatLon;
  /** forward: from the point to the stops; reverse: from the stops to the point */
  reverse: boolean;
  tree: ExpansionTree;
  stops: Map<string, StopWalk>;
  /** The exits the walks were made with. */
  exits?: StationExits;
}

/** Whole minutes, rounded up: what MOTIS does with its own street routing results. */
export const ceilMinutes = (s: number): number => Math.ceil(s / 60) * 60;

/** No walk longer than this where more stops than this are near (a city): the tree is ~10 MB. */
const CITY_WALK_S = 30 * 60;
const CITY_STOPS = 100;

/**
 * All stops within `maxS` on foot of a point (in a city 30 min at most): one shortest-path tree
 * from Valhalla, the stops from MOTIS, each stop placed on the nearest reached path.
 */
export async function walkAccess(
  motis: Motis,
  valhalla: Valhalla,
  point: LatLon,
  maxS: number,
  reverse: boolean,
  signal?: AbortSignal,
  /** "wheelchair": ways without steps (Valhalla's wheelchair pedestrian type). */
  costing: Extract<Costing, "pedestrian" | "wheelchair"> = "pedestrian",
  /** Not for a wheelchair: the times count stairs. */
  exits?: StationExits,
): Promise<WalkAccess | undefined> {
  // a stop can't be farther away (crow-fly) than one can walk in that time
  const near = motis.stopsNear(point, maxS * valhalla.walkSpeed, signal);
  const placed = valhalla.placements(point, signal);
  placed.catch(() => {}); // (awaited below, after the stops)
  const walkS = maxS > CITY_WALK_S && (await near).length > CITY_STOPS ? CITY_WALK_S : maxS;
  const [tree, stops] = await Promise.all([
    placed.then((p) => valhalla.expansion(point, costing, walkS, reverse, signal, p)),
    near,
  ]);
  if (!tree) return undefined;
  const out = new Map<string, StopWalk>();
  // (a station's platforms share its exits)
  const placedExits = new Map<string, Reach | undefined>();
  const place = ({ lat, lon }: Exit) => {
    const key = `${lat},${lon}`;
    if (!placedExits.has(key)) placedExits.set(key, tree.snap(lat, lon));
    return placedExits.get(key);
  };
  for (const stop of stops) {
    const way = throughExit(place, stop, exits?.get(stop.stopId), reverse, valhalla.walkSpeed);
    if (way !== "unknown") {
      if (way && way.timeS <= walkS) out.set(stop.stopId, { stop, ...way });
      continue;
    }
    const reach = tree.snap(stop.lat, stop.lon);
    if (!reach || reach.timeS > walkS) continue;
    out.set(stop.stopId, { stop, timeS: reach.timeS, distM: reach.distM, reach });
  }
  return { point, reverse, tree, stops: out, ...(exits ? { exits } : {}) };
}

export function walkOffsets(access: WalkAccess | undefined): PlanOffset[] {
  if (!access) return [];
  return [...access.stops.values()].map((w) => ({
    stopId: w.stop.stopId,
    duration: ceilMinutes(w.timeS),
    mode: "WALK" as const,
  }));
}
