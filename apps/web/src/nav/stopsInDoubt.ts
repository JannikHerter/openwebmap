import { distanceM, type LngLat, pointAlong, type Snap, snapToLine } from "../lib/geo.ts";

/** So far from a stop, before it and after it, no position shows that the car was there. */
const UNSEEN_M = 100;
/** The way by the stop is this much longer than the direct one: the car may have taken that. */
const DETOUR = 1.5;
/** The way there passes the car's spot (also on the other carriageway). */
const SAME_ROAD_M = 40;
/** A longer time without a position: meanwhile the car may have been at a stop. */
const GAP_MS = 60_000;
/** So far from where the positions came back, a new route still has to do with the gap. */
const GAP_NEAR_M = 500;
/** Nobody drives faster (180 km/h), in a straight line. */
const MAX_MPS = 50;

/**
 * The trip's stops on the current route, in order: `n` are reached, and the route says that the
 * `held` ones after them are behind too, but the car may not have been there. The driver is
 * asked, and until the answer a new route still goes to them.
 */
export interface StopCount {
  n: number;
  held: number;
}

/**
 * The count with a new position. `found`: the stops reached by it (`stopsReached`, from
 * `before.n`); `close`: only those the car is really at, not by where it is along the route.
 */
export function countStops(
  before: StopCount,
  found: number,
  close: number,
  route: { shape: LngLat[]; cum: number[]; stops: Array<number | undefined> },
  /** Along the route: the last spot before this position, and the one of this position. */
  lastAlongM: number | undefined,
  to: Snap,
): StopCount {
  const { n, held } = before;
  const counted = n + held;
  const there = Math.min(found, close);
  if (found <= counted || there === found) return { n: there, held: Math.max(0, counted - there) };
  const sure = surelyReached(route, counted, found, lastAlongM, to);
  // (really at a later stop: the ones before it need no answer any more)
  const upTo = sure > counted ? sure : n;
  return { n: upTo, held: found - upTo };
}

/** How many stops are reached for sure, from `from` (none of the new ones) to `found` (all). */
function surelyReached(
  { shape, cum, stops }: { shape: LngLat[]; cum: number[]; stops: Array<number | undefined> },
  from: number,
  found: number,
  lastAlongM: number | undefined,
  to: Snap,
): number {
  const latest = stops[found - 1];
  // (near the latest one: the car got there)
  if (lastAlongM === undefined || latest === undefined || to.alongM - latest <= UNSEEN_M)
    return found;
  let sure = from;
  while (sure < found && (stops[sure] ?? 0) - lastAlongM <= UNSEEN_M) sure++;
  const stopM = stops[sure];
  if (sure === found || stopM === undefined) return found;
  const last = pointAlong(shape, cum, lastAlongM).point;
  const stop = pointAlong(shape, cum, stopM);
  const byStop = distanceM(last, stop.point) + distanceM(stop.point, to.point);
  if (byStop >= DETOUR * distanceM(last, to.point)) return sure;
  const wayThere = [...shape.slice(0, stop.index + 1), stop.point];
  const passed = snapToLine(wayThere, to.point, 0, lastAlongM);
  return passed && passed.distanceM <= SAME_ROAD_M ? sure : found;
}

/** The last position, and the gap in the positions that ended shortly before it, if any. */
export interface Signal {
  at: LngLat;
  ms: number;
  gap?: { from: LngLat; to: LngLat; ms: number };
}

/** With a new (precise) position. */
export function signalAt(before: Signal | undefined, at: LngLat, ms: number): Signal {
  const gap =
    before && ms - before.ms >= GAP_MS
      ? { from: before.at, to: at, ms: ms - before.ms }
      : before?.gap;
  return { at, ms, gap: gap && distanceM(gap.to, at) <= GAP_NEAR_M ? gap : undefined };
}

/** How many of these next stops the car may have been at, one after the other, in the gap. */
export function visitable(gap: Signal["gap"], stops: LngLat[]): number {
  if (!gap) return 0;
  const reachM = (gap.ms / 1000) * MAX_MPS;
  let at = gap.from;
  let m = 0;
  let n = 0;
  for (const stop of stops) {
    m += distanceM(at, stop);
    if (m + distanceM(stop, gap.to) > reachM) break;
    at = stop;
    n++;
  }
  return n;
}
