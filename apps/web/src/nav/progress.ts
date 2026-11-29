import type { Route } from "../directions/valhalla.ts";
import { cumulative, type LngLat, type Snap, snapToLine } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";

/** Within this of a stop counts as having reached it. */
export const STOP_REACHED_M = 40;
/** The next position may lie this far behind the last one (GPS jitter) … */
const SNAP_BACK_M = 100;
/** … or this far ahead (a gap between fixes at motorway speed). */
const SNAP_AHEAD_M = 2000;
/** Metres of distance from the line one metre along the route is worth: prefer the spot
 * the driver is most likely at when two parts of the route are both close. */
const ALONG_WEIGHT = 0.02;
const R = 6_371_000;
const rad = Math.PI / 180;

/**
 * Where the position is on the route, looking only near the last known spot along it, so a
 * route that passes near itself (out and back, a loop) doesn't make the position jump to the
 * other part. Falls back to the whole route when nothing near fits (e.g. after a long gap).
 */
export function snapAhead(
  shape: LngLat[],
  p: LngLat,
  lastAlongM: number | undefined,
  maxDistanceM: number,
): Snap | undefined {
  if (lastAlongM === undefined) return snapToLine(shape, p);
  const kx = Math.cos(p[1] * rad) * R * rad;
  const ky = R * rad;
  let best: Snap | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  let along = 0;
  for (let i = 0; i < shape.length - 1; i++) {
    const a = shape[i] as LngLat;
    const b = shape[i + 1] as LngLat;
    const ax = (a[0] - p[0]) * kx;
    const ay = (a[1] - p[1]) * ky;
    const dx = (b[0] - p[0]) * kx - ax;
    const dy = (b[1] - p[1]) * ky - ay;
    const len2 = dx * dx + dy * dy;
    const segLen = Math.sqrt(len2);
    // only the part of the segment inside the window along the route
    const lo = Math.max(0, (lastAlongM - SNAP_BACK_M - along) / (segLen || 1));
    const hi = Math.min(1, (lastAlongM + SNAP_AHEAD_M - along) / (segLen || 1));
    if (lo <= hi) {
      const tt = len2 === 0 ? lo : Math.max(lo, Math.min(hi, -(ax * dx + ay * dy) / len2));
      const px = ax + dx * tt;
      const py = ay + dy * tt;
      const d = Math.hypot(px, py);
      const alongM = along + segLen * tt;
      const score = d + Math.abs(alongM - lastAlongM) * ALONG_WEIGHT;
      if (score < bestScore) {
        bestScore = score;
        best = { index: i, point: [p[0] + px / kx, p[1] + py / ky], distanceM: d, alongM };
      }
    }
    along += segLen;
  }
  if (best && best.distanceM <= maxDistanceM) return best;
  return snapToLine(shape, p);
}

/**
 * How close a stop must be for a reroute to leave it out: reached, not only nearly (a stop
 * just past a junction, with a wrong turn 30 m before it, is still to be visited).
 */
export const STOP_LEFT_BEHIND_M = 15;

/**
 * The stops (indices into the waypoints) behind `alongM`, of their positions along the route:
 * each counts as reached from `toleranceM` before it, but never from before the middle between
 * it and the stop before it (stops a few metres apart are reached one after the other).
 */
function behind(along: Array<[number, number]>, alongM: number, toleranceM: number): number[] {
  const passed: number[] = [];
  let prev = 0;
  for (const [i, m] of along) {
    const tolerance = Math.min(toleranceM, Math.max(0, (m - prev) / 2));
    if (m <= alongM + tolerance) passed.push(i);
    prev = m;
  }
  return passed;
}

/** Where each intermediate stop lies along the line, each after the one before it. */
function stopsOnLine(shape: LngLat[], waypoints: Array<Place | null>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let from = 0;
  for (let i = 1; i < waypoints.length - 1; i++) {
    const stop = waypoints[i];
    if (!stop) continue;
    const at = snapToLine(shape, stop.lngLat, 0, from) ?? snapToLine(shape, stop.lngLat);
    if (!at) continue;
    out.push([i, at.alongM]);
    // the next stop comes after this one (a little after: not this visit again)
    from = at.alongM + STOP_REACHED_M;
  }
  return out;
}

/**
 * Indices of the intermediate stops that lie behind `alongM` on the route. Each stop is
 * looked for on the route after the one before it: a stop visited twice (A, B, C, B, D) is
 * passed once at the first visit, and its second visit is still ahead.
 */
export function passedStops(
  shape: LngLat[],
  waypoints: Array<Place | null>,
  alongM: number,
  toleranceM = STOP_REACHED_M,
) {
  return behind(stopsOnLine(shape, waypoints), alongM, toleranceM);
}

/**
 * Where on the route its intermediate stops are, from the router's own answer: the end of
 * each leg but the last (its arrival step). Undefined when the route is not one of these
 * stops (a route of a reroute, asked with fewer of them).
 */
export function stopsAlong(route: Route, stops: number): number[] | undefined {
  const ends = route.maneuvers
    .filter((m) => m.stop !== undefined)
    .sort((a, b) => (a.stop ?? 0) - (b.stop ?? 0));
  if (ends.length !== stops || ends.some((m, i) => m.stop !== i + 1)) return undefined;
  const cum = cumulative(route.shape);
  const along = ends.map((m) => cum[m.beginShapeIndex]);
  return along.every((m) => m !== undefined) ? (along as number[]) : undefined;
}

/**
 * The stops behind `alongM` on a route: by the router's leg ends when the route was asked
 * with these stops (exact, also for a stop visited twice a few metres apart), else by where
 * each stop lies on the line.
 */
export function passedStopsOf(
  route: Route,
  waypoints: Array<Place | null>,
  alongM: number,
  toleranceM = STOP_REACHED_M,
) {
  const along = stopsAlong(route, waypoints.length - 2);
  if (!along) return passedStops(route.shape, waypoints, alongM, toleranceM);
  return behind(
    along.map((m, i): [number, number] => [i + 1, m]),
    alongM,
    toleranceM,
  );
}

/** The trip from here: the stops still ahead and the destination. */
export function rerouteWaypoints(
  here: Place,
  shapeOrRoute: LngLat[] | Route,
  waypoints: Array<Place | null>,
  alongM: number,
): Array<Place | null> {
  // only the stops reached: one nearly reached (a wrong turn just before it) is still ahead
  const passed = new Set(
    Array.isArray(shapeOrRoute)
      ? passedStops(shapeOrRoute, waypoints, alongM, STOP_LEFT_BEHIND_M)
      : passedStopsOf(shapeOrRoute, waypoints, alongM, STOP_LEFT_BEHIND_M),
  );
  const ahead = waypoints.slice(1, -1).filter((_, i) => !passed.has(i + 1));
  return [here, ...ahead, waypoints[waypoints.length - 1] ?? null];
}

/**
 * Time left from Valhalla's time per maneuver (motorway and town stretches differ), not
 * from the distance: what is left of the current maneuver plus all later ones.
 */
export function remainingTime(
  route: Route,
  nextIndex: number,
  distanceToNextM: number,
  remainingM: number,
  totalM: number,
): number {
  const byDistance = route.timeS * (remainingM / Math.max(1, totalM));
  if (nextIndex < 1) return byDistance;
  const current = route.maneuvers[nextIndex - 1];
  if (!current || current.lengthM <= 0) return byDistance;
  const share = Math.min(1, distanceToNextM / current.lengthM);
  let seconds = current.timeS * share;
  for (let i = nextIndex; i < route.maneuvers.length; i++)
    seconds += route.maneuvers[i]?.timeS ?? 0;
  return seconds;
}
