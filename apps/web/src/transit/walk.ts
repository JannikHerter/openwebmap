import {
  DEFAULT_ROUTE_OPTIONS,
  fetchTrackRoute,
  type Route,
  type RouteOptions,
} from "../directions/valhalla.ts";
import {
  cumulative,
  distanceM,
  type LngLat,
  lineLength,
  pointAlong,
  snapWithin,
} from "../lib/geo.ts";
import { failureOf } from "./live.ts";
import type { TransitItinerary, TransitLeg } from "./motis.ts";

/**
 * The walks of a connection, turn by turn: the router follows the line the connection was
 * planned with, once somebody opens a walk. Kotlin port: core/api/TransitWalk.kt.
 */

/** The router follows points this far apart better than the line's own, which are close together at corners. */
const STEP_M = 25;
/** Further from the planned line, or longer or shorter than it, it is another way. */
const OFF_M = 20;
const OFF_SHARE = 0.1;
/** Steps and escalators, in Valhalla's maneuver types. */
const STAIRS = [40, 41];
/** What the plans walk with (km/h, apps/transit/src/valhalla.ts), unless the user has a speed of their own. */
const PLANNED_KMH = 4.3;

/** Whether there is a way to describe: a change of platform has only its minutes. */
export const hasWay = (leg: TransitLeg) =>
  leg.kind === "walk" && !!leg.distanceM && leg.shape.length > 1;

/**
 * A walk's line without its straight bits to the stop itself, where the map has no way (a
 * platform): the walk's distance leaves them out. `restM`: how long they are.
 */
export function mappedWay({ shape, distanceM: planned = 0 }: TransitLeg): {
  line: LngLat[];
  restM: number;
} {
  const extra = lineLength(shape) - planned;
  const first = lineLength(shape.slice(0, 2));
  const last = lineLength(shape.slice(-2));
  const is = (m: number) => m > 3 && Math.abs(extra - m) <= 3;
  if (shape.length > 3) {
    if (is(last)) return { line: shape.slice(0, -1), restM: last };
    if (is(first)) return { line: shape.slice(1), restM: first };
    if (is(first + last)) return { line: shape.slice(1, -1), restM: first + last };
  }
  return { line: shape, restM: 0 };
}

/** Whether the router followed the walk that was planned, not one beside it. */
export function isPlanned(leg: TransitLeg, route: Pick<Route, "shape" | "lengthM">): boolean {
  const planned = leg.distanceM ?? 0;
  if (Math.abs(route.lengthM - planned) > Math.max(OFF_M, OFF_SHARE * planned)) return false;
  const near = snapWithin(leg.shape, OFF_M);
  return route.shape.every((p) => near(p));
}

/** Options for the way on foot: the plan's walk, not a hike. */
export const walkOptions = (options: RouteOptions): RouteOptions => ({
  ...options,
  walkType: "walk",
  speeds: { ...options.speeds, pedestrian: options.speeds.pedestrian ?? PLANNED_KMH },
});

const known = new WeakMap<LngLat[], { kmh: number | undefined; route: Route | undefined }>();

/** What is known of a walk's steps already: asked for once, however often it is opened. */
export function knownSteps({ shape }: TransitLeg, options: RouteOptions) {
  const last = known.get(shape);
  return last?.kmh === options.speeds.pedestrian ? last : undefined;
}

/** The walk with its steps; undefined if the router can't follow it. Throws when it isn't there. */
export async function fetchSteps(
  leg: TransitLeg,
  options: RouteOptions,
  signal: AbortSignal,
): Promise<Route | undefined> {
  const { line } = mappedWay(leg);
  const cum = cumulative(line);
  const total = cum.at(-1) ?? 0;
  const n = Math.max(1, Math.round(total / STEP_M));
  const points = Array.from(
    { length: n + 1 },
    (_, i) => pointAlong(line, cum, (total * i) / n).point,
  );
  // (on foot also for a step-free walk: the way is the planned one, whatever it takes)
  const { speeds } = walkOptions(options);
  const found = await fetchTrackRoute(
    points,
    "pedestrian",
    { ...DEFAULT_ROUTE_OPTIONS, speeds },
    signal,
  ).catch((err) => {
    if ((err as { noRoute?: boolean }).noRoute) return undefined;
    throw err;
  });
  // a plan without steps mustn't get any here, from the stairs beside a ramp
  const stairs =
    options.wheelchair &&
    !leg.steps &&
    !leg.stepsUnchecked &&
    found?.maneuvers.some((m) => STAIRS.includes(m.type));
  const route = found && !stairs && isPlanned(leg, found) ? found : undefined;
  known.set(leg.shape, { kmh: options.speeds.pedestrian, route });
  return route;
}

/** The ride a walk leads to, for somebody who is at its stop `at` (epoch ms). */
export interface RideToCatch {
  leg: TransitLeg;
  /** Whole minutes left there; negative: too late by so many. */
  spareMin: number;
  why?: "cancelled" | "skipped" | "missed";
  /** The way on that was found with the trip, if they can still take that. */
  wayOn?: TransitItinerary;
}

/** … none for the last walk, or when a shared bike comes next. */
export function rideToCatch(
  trip: TransitItinerary,
  walk: number,
  at: number,
): RideToCatch | undefined {
  const leg = trip.legs[walk + 1];
  if (leg?.kind !== "transit") return undefined;
  const spareMin = Math.floor((leg.start - at) / 60_000);
  const why = leg.cancelled
    ? "cancelled"
    : leg.from.cancelled || leg.to.cancelled
      ? "skipped"
      : leg.start < at
        ? "missed"
        : undefined;
  if (!why) return { leg, spareMin };
  const way = leg.ifMissed?.trip;
  const first = way?.legs.find((l) => l.kind === "transit");
  const works =
    way &&
    first &&
    first.start >= at &&
    // (from another stop there is a walk first, for which `at` says nothing)
    distanceM(first.from.lngLat, leg.from.lngLat) < 200 &&
    !failureOf(way);
  return { leg, spareMin, why, ...(works ? { wayOn: way } : {}) };
}
