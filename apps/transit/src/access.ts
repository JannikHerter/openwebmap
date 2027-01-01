import { encodePolyline } from "@openwebmap/shared/polyline";
import { type Exit, nearbyExit, type StationExits, throughExit } from "./exits.ts";
import { type LatLon, swapLatLon } from "./geo.ts";
import type { Motis, MotisLeg, MotisPlace, PlanOffset } from "./motis.ts";
import type { ExpansionTree, Reach } from "./tree.ts";
import type { Costing, Valhalla } from "./valhalla.ts";

/** One side of the trip (start or destination) for one kind of access (walking, sharing). */
export interface AccessSide {
  offsets: PlanOffset[];
  /**
   * The legs that replace MOTIS' leg for an offset (START → stop or stop → END, without a
   * geometry), or undefined if this side didn't make that offset.
   */
  legsFor(leg: MotisLeg): MotisLeg[] | undefined | Promise<MotisLeg[] | undefined>;
}

function streetGeometry(shape: Array<[number, number]>) {
  return { points: encodePolyline(shape.map(swapLatLon), 6), precision: 6, length: shape.length };
}

const iso = (ms: number) =>
  new Date(Math.floor(ms / 60_000) * 60_000).toISOString().replace(".000Z", "Z");

/** A MOTIS street leg (WALK, RENTAL …) with a geometry. */
export function streetLeg(
  mode: string,
  from: MotisPlace,
  to: MotisPlace,
  startMs: number,
  durationS: number,
  distM: number,
  shape: Array<[number, number]>,
): MotisLeg {
  const endMs = startMs + durationS * 1000;
  const start = iso(startMs);
  const end = iso(endMs);
  return {
    mode,
    from: { ...from, departure: start, scheduledDeparture: start },
    to: { ...to, arrival: end, scheduledArrival: end },
    duration: Math.round(durationS),
    startTime: start,
    endTime: end,
    scheduledStartTime: start,
    scheduledEndTime: end,
    realTime: false,
    scheduled: false,
    distance: Math.round(distM),
    legGeometry: streetGeometry(shape),
  };
}

/** How a stop is reached on foot from a point (or the point from the stop). */
interface StopWalk {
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
  /** "wheelchair": ways without steps (Valhalla's wheelchair pedestrian type). */
  costing: Extract<Costing, "pedestrian" | "wheelchair"> = "pedestrian",
  /** Not for a wheelchair: the times count stairs. */
  exits?: StationExits,
): Promise<WalkAccess | undefined> {
  // a stop can't be farther away (crow-fly) than one can walk in that time
  const near = motis.stopsNear(point, maxS * valhalla.walkSpeed);
  const placed = valhalla.placements(point);
  placed.catch(() => {}); // (awaited below, after the stops)
  const walkS = maxS > CITY_WALK_S && (await near).length > CITY_STOPS ? CITY_WALK_S : maxS;
  const [tree, stops] = await Promise.all([
    placed.then((p) => valhalla.expansion(point, costing, walkS, reverse, undefined, p)),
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
      if (way && way.timeS <= walkS) out.set(stop.stopId, way);
      continue;
    }
    const reach = tree.snap(stop.lat, stop.lon);
    if (!reach || reach.timeS > walkS) continue;
    out.set(stop.stopId, { timeS: reach.timeS, distM: reach.distM, reach });
  }
  return { point, reverse, tree, stops: out, ...(exits ? { exits } : {}) };
}

function walkOffsets(access: WalkAccess | undefined): PlanOffset[] {
  if (!access) return [];
  return [...access.stops].map(([stopId, w]) => ({
    stopId,
    duration: ceilMinutes(w.timeS),
    mode: "WALK" as const,
  }));
}

/** The walking side: offsets to every stop in reach, and the walk legs from the tree. */
export function walkSide(access: WalkAccess | undefined, exits?: StationExits): AccessSide {
  return {
    offsets: walkOffsets(access),
    legsFor(leg) {
      if (!access || leg.mode !== "WALK") return undefined;
      const stopPlace = access.reverse ? leg.from : leg.to;
      const known = stopPlace.stopId ? access.stops.get(stopPlace.stopId) : undefined;
      // MOTIS hands parent stations on to their platforms: those we place on the tree here
      const reach = known?.reach ?? access.tree.snap(stopPlace.lat, stopPlace.lon);
      if (!reach) return [leg];
      const shape = access.tree.path(reach, known?.exit ?? stopPlace);
      // (the line has no floors: from the exit straight to the platform)
      if (known?.exit) shape[access.reverse ? "unshift" : "push"]([stopPlace.lat, stopPlace.lon]);
      const exit =
        exits &&
        stopPlace.stopId &&
        (known?.exit ? known.exit.label : nearbyExit(exits.get(stopPlace.stopId), shape));
      return [
        {
          ...leg,
          ...(exit ? { nearbyExit: exit } : {}),
          distance: Math.round(known?.distM ?? reach.distM),
          legGeometry: streetGeometry(shape),
        },
      ];
    },
  };
}
