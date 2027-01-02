import type { Core } from "../engine/core.ts";
import { type Reader, Writer } from "../engine/wire.ts";
import type { LngLat } from "../lib/geo.ts";
import type { Maneuver, StreetMode } from "./valhalla.ts";

/**
 * Our own extra route alternatives: which spots of the best route to exclude when asking again, and
 * which answers are a real choice. engine/crates/owm-core/src/alternatives.rs has the rules and the
 * reasons for them; the requests are in valhalla.ts (`moreAlternatives`).
 */

/** The travel modes alternatives are looked for in. */
export type AlternativeMode = StreetMode;

/** If any stretch kept the router's speed instead of the driver's, the times can't
 * decide a winner, even to break a distance tie. Keep router order on ties. */
export function routeChoices(
  routes: Array<{ timeS: number; lengthM: number; speedIncomplete?: boolean }>,
) {
  const comparable = !routes.some((r) => r.speedIncomplete);
  let fastest = 0;
  let shortest = 0;
  routes.forEach(({ timeS, lengthM }, i) => {
    const quick = routes[fastest];
    const short = routes[shortest];
    if (
      comparable &&
      quick &&
      (timeS < quick.timeS || (timeS === quick.timeS && lengthM < quick.lengthM))
    )
      fastest = i;
    if (
      short &&
      (lengthM < short.lengthM || (comparable && lengthM === short.lengthM && timeS < short.timeS))
    )
      shortest = i;
  });
  return { fastest: comparable ? fastest : undefined, shortest };
}

/** What the comparison needs of a route. */
export interface RouteGeometry {
  shape: LngLat[];
  lengthM: number;
  timeS: number;
  maneuvers: Array<
    Pick<Maneuver, "type" | "beginShapeIndex" | "endShapeIndex" | "timeS" | "lengthM" | "highway">
  >;
}

/** A spot for Valhalla's `exclude_locations`. */
export interface ExcludedSpot {
  lon: number;
  lat: number;
  /** Only this driving direction (a closure often leaves the other carriageway open). */
  heading?: number;
  heading_tolerance?: number;
}

/**
 * Slowest of the router's own alternatives still offered: Valhalla's stretch limit (25 % longer),
 * with a little more on short trips, where 25 % is a minute or two. (`max_time_s` in the shared code
 * has the same for ours.)
 */
export function maxAlternativeTimeS(fastestS: number): number {
  return Math.max(fastestS * 1.25, fastestS + 120);
}

const MODES: AlternativeMode[] = ["auto", "bicycle", "pedestrian"];

function ask(
  core: Core,
  kind: string,
  mode: AlternativeMode,
  write: (w: Writer, route: (r: RouteGeometry) => void) => void,
): Reader {
  const w = new Writer();
  w.u8(MODES.indexOf(mode));
  write(w, (r) => {
    w.list(r.shape, (p) => w.point(p));
    w.f64(r.lengthM);
    w.f64(r.timeS);
    w.list(r.maneuvers, (m) => {
      w.i32(m.type);
      w.i32(m.beginShapeIndex);
      w.i32(m.endShapeIndex);
      w.f64(m.timeS);
      w.u8(m.highway ? 1 : 0);
    });
  });
  return core.call(kind, w.bytes());
}

/** Spots of the best route to exclude, one per request: up to three, off motorways and junctions. */
export function exclusionSpots(
  core: Core,
  route: RouteGeometry,
  mode: AlternativeMode = "auto",
): ExcludedSpot[] {
  const r = ask(core, "spots", mode, (_, write) => write(route));
  return r.list(() => ({
    lon: r.f64(),
    lat: r.f64(),
    // only our carriageway: on a dual carriageway the other one may be nearer the point
    heading: r.f64(),
    heading_tolerance: 45,
  }));
}

/**
 * The candidates to add, in the order of their time, until the list is full (three routes): not much
 * slower, enough road of their own, no loop round the spot. `listed`: the router's, its best first.
 */
export function pickAlternatives<T extends RouteGeometry>(
  core: Core,
  listed: RouteGeometry[],
  candidates: T[],
  mode: AlternativeMode = "auto",
): T[] {
  const r = ask(core, "pick", mode, (w, write) => {
    w.list(listed, write);
    w.list(candidates, write);
  });
  return r.list(() => candidates[r.i32()] as T);
}

/**
 * The same trip weighed another way, for bike and walking alternatives Valhalla didn't give
 * (valhalla.ts moreAlternatives): by bike along main roads (often the quickest, "via B1" from Berlin to
 * Potsdam) and on quiet ways only; on foot favouring footpaths or sidewalks more strongly.
 * Merged over the costing options of the bike or walk chosen. Their times are comparable:
 * these weigh the cost of a way, not the speed on it. Weights tried without effect on the
 * test trips (scripts/alternatives-compare.ts --mode=…): `use_hills` 0 and `use_living_streets` 1.
 */
export function reweighed(mode: AlternativeMode): Array<Record<string, unknown>> {
  if (mode === "bicycle") return [{ use_roads: 1 }, { use_roads: 0 }];
  if (mode === "pedestrian")
    return [
      { walkway_factor: 0.6, sidewalk_factor: 0.6, alley_factor: 3 },
      { sidewalk_factor: 0.6 },
    ];
  return [];
}
