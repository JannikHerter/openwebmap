import type { Maneuver, Route } from "../directions/valhalla.ts";
import { cumulative, type LngLat, pointAlong, snapToLine } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { tripFrom } from "./progress.ts";

/** The route a faster one took the place of. The Android app has the same (core/nav/OldRoute.kt). */
export interface OldRoute {
  route: Route;
  waypoints: Array<Place | null>;
  /** How many of its stops were behind, and where along it the car was: there the new one begins. */
  reached: number;
  alongM: number;
  /** The line of the route that is driven instead of it. */
  instead: LngLat[];
}

/** Its turn-off must be further ahead than this, or this long: time to see that it holds again. */
const LEAD_M = 150;
const LEAD_S = 10;
/** Both go over the same road while they are this close: a ramp runs a few metres beside the motorway. */
const SAME_ROAD_M = 3;
const SAME_ROAD_STEP_M = 25;
/** The router draws a road it begins on a little shorter or longer than the route before did. */
const SLACK_M = 50;

/** Where along the old line the car is (about `expectedM`), if both run together for `leadM` from there. */
function placeOnOld(
  old: LngLat[],
  expectedM: number,
  now: LngLat[],
  alongM: number,
  leadM: number,
): number | undefined {
  const cumOld = cumulative(old);
  const cumNow = cumulative(now);
  // only the part around the car: elsewhere a route can come by on the same road again
  const fromM = Math.max(0, expectedM - SLACK_M);
  const from = pointAlong(old, cumOld, fromM);
  const to = pointAlong(old, cumOld, expectedM + leadM + SLACK_M);
  const part = [from.point, ...old.slice(from.index + 1, to.index + 1), to.point];
  const places: number[] = [];
  for (let d = 0; d <= leadM; d += SAME_ROAD_STEP_M) {
    const at = snapToLine(part, pointAlong(now, cumNow, alongM + d).point);
    // (and onwards: the faster way may turn round and come back on this road)
    if (!at || at.distanceM > SAME_ROAD_M || at.alongM < (places.at(-1) ?? 0)) return undefined;
    places.push(at.alongM);
  }
  return fromM + (places[0] ?? 0);
}

/**
 * What is left of a route from `alongM` on, as a route of its own that begins there and takes
 * `timeS`: the rules of a drive take any other route as one asked from where the car is.
 * `reached`: how many of its stops are behind.
 */
export function restOfRoute(
  route: Route,
  alongM: number,
  reached: number,
  timeS: number,
): Route | undefined {
  const cum = cumulative(route.shape);
  const totalM = cum.at(-1) ?? 0;
  if (!(alongM < totalM)) return undefined;
  const { point, index } = pointAlong(route.shape, cum, alongM);
  const metres = (i: number) => Math.max(alongM, cum[i] ?? totalM);
  const maneuvers: Maneuver[] = [];
  for (const m of route.maneuvers) {
    if (m.endShapeIndex <= index) continue;
    // a stop counts as reached a little before it: the route still goes by, but doesn't stop there
    if (m.stop !== undefined && m.stop <= reached) continue;
    const stop = m.stop === undefined ? undefined : m.stop - reached;
    const wholeM = (cum[m.endShapeIndex] ?? totalM) - (cum[m.beginShapeIndex] ?? 0);
    const share = wholeM > 0 ? (metres(m.endShapeIndex) - metres(m.beginShapeIndex)) / wholeM : 1;
    maneuvers.push({
      ...m,
      // counted anew, also in its text ("Arrive at stop 1")
      ...(stop !== undefined && {
        stop,
        instruction: route.maneuvers.find((o) => o.stop === stop)?.instruction ?? m.instruction,
      }),
      lengthM: m.lengthM * share,
      timeS: m.timeS * share,
      beginShapeIndex: Math.max(0, m.beginShapeIndex - index),
      endShapeIndex: m.endShapeIndex - index,
    });
  }
  // the planned times say nothing about the traffic of now: only their proportions hold
  const plannedS = maneuvers.reduce((sum, m) => sum + m.timeS, 0);
  const pace = plannedS > 0 ? timeS / plannedS : 1;
  for (const m of maneuvers) m.timeS *= pace;
  const laterS = route.legTimesS?.slice(reached + 1).map((s) => s && s * pace);
  return {
    ...route,
    id: `rest-${route.id}`,
    shape: [point, ...route.shape.slice(index + 1)],
    maneuvers,
    lengthM: route.lengthM * (1 - alongM / totalM),
    timeS,
    // (`timeS` is measured, however well the whole route could be timed)
    speedIncomplete: undefined,
    legTimesS: laterS && [
      Math.max(
        0,
        laterS.reduce<number>((left, s) => left - (s ?? 0), timeS),
      ),
      ...laterS,
    ],
    mph: route.mph?.flatMap(([from, to]) =>
      to > index ? [[Math.max(0, from - index), to - index] as [number, number]] : [],
    ),
    // these are of the whole route
    baselineTimeS: undefined,
    baselineShape: undefined,
    closureComparison: undefined,
    nearbyStops: undefined,
    elevation: undefined,
  };
}

/** What `takeRoute` needs for going back. */
export interface WayBack {
  waypoints: Array<Place | null>;
  route: Route;
  among: Route[];
}

/**
 * The way back to the route driven before the faster one, while the car is on the road both share.
 * The faster one stays among the routes: so the old one is the driver's own choice, and only a gain
 * beyond the time it costs changes it again.
 */
export function wayBack(
  old: OldRoute,
  savingS: number,
  now: {
    route: Route;
    alongM: number;
    remainingS: number;
    reached: number;
    here: Place;
    speedMps: number | undefined;
  },
): WayBack | undefined {
  // rerouted since, or another faster way
  if (now.route.shape !== old.instead) return undefined;
  const reached = old.reached + now.reached;
  const alongM = placeOnOld(
    old.route.shape,
    old.alongM + now.alongM,
    now.route.shape,
    now.alongM,
    Math.max(LEAD_M, (now.speedMps ?? 0) * LEAD_S),
  );
  if (alongM === undefined) return undefined;
  const route = restOfRoute(old.route, alongM, reached, now.remainingS + savingS);
  const faster = restOfRoute(now.route, now.alongM, now.reached, now.remainingS);
  if (!route || !faster) return undefined;
  return {
    waypoints: tripFrom(now.here, old.waypoints, reached),
    route,
    among: [route, faster],
  };
}
