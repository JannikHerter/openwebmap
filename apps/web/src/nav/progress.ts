import type { Route } from "../directions/valhalla.ts";
import {
  bearingDeg,
  cumulative,
  distanceM,
  type LngLat,
  pointAlong,
  type Snap,
  snapToLine,
} from "../lib/geo.ts";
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
/** … and one metre back along it (GPS jitter only): after turning round at a stop on the same
 * road, the way back ahead is the car's, not the way out behind it at the same distance. */
const BACK_WEIGHT = 0.1;
/** … and a stretch running against the direction the car moves: where the way out and the way
 * back of a stop share one road, the one the car drives along is the car's (also with no fix
 * at the turn itself). */
const AGAINST_M = 30;
/** Against: about the opposite way (the way out of a shared road is 180° from the way back; a
 * road just turned into is far less from the direction the car came in, also at a sharp turn). */
const AGAINST_DEG = 150;
/** The first position may be this far off, also when it promises to be better. */
const FIRST_ERROR_M = 10;
/** Within this of a stretch's direction the car drives along it (not across it, out of a car park). */
const WITH_DEG = 45;
const R = 6_371_000;
const rad = Math.PI / 180;

/**
 * Where on the route the car is when nothing is known yet (navigation starts). On
 * a road the route takes out and back, GPS noise decides which of the two is nearer, and
 * `snapAhead` stays on the one chosen here. So of the parts of the route that fit about equally
 * well (within the position's error) it is the first one: a route asked from where the car is
 * begins at the car. Beyond the route's start (a trip opened again on the way back) it is the
 * first one the car drives along, and `unsure` as long as there is none (standing, or still
 * turning into the road): ask again with the next position. After a gap in the positions
 * (`snapAhead`) the same goes for the parts from `fromM` on, before those behind it. The
 * Android app's `firstSnap` does the same.
 */
export function firstSnap(
  shape: LngLat[],
  p: LngLat,
  maxDistanceM: number,
  accuracyM = 0,
  headingDeg?: number,
  fromM = 0,
): { snap: Snap; unsure: boolean } | undefined {
  const nearest = snapToLine(shape, p);
  if (!nearest) return undefined;
  // off the route (also kilometres, from a cell tower): nothing to choose from
  if (nearest.distanceM > maxDistanceM) return { snap: nearest, unsure: false };
  const within = Math.min(nearest.distanceM + Math.max(accuracyM, FIRST_ERROR_M), maxDistanceM);
  // the nearest spot of each stretch that is so close, up to where the route leaves again
  const passes: Snap[] = [];
  let pass: Snap | undefined;
  let along = 0;
  for (let i = 0; i < shape.length - 1; i++) {
    const a = shape[i] as LngLat;
    const b = shape[i + 1] as LngLat;
    const s = snapToLine([a, b], p) as Snap;
    if (s.distanceM <= within && (!pass || s.distanceM < pass.distanceM))
      pass = { ...s, index: i, alongM: along + s.alongM };
    along += distanceM(a, b);
    if (pass && (distanceM(p, b) > within || i === shape.length - 2)) {
      passes.push(pass);
      pass = undefined;
    }
  }
  passes.sort((a, b) => Number(a.alongM < fromM) - Number(b.alongM < fromM));
  const first = passes[0] ?? nearest;
  if (passes.length < 2 || first.alongM <= maxDistanceM) return { snap: first, unsure: false };
  const driven = passes.find(({ index }) => drivesAlong(shape, index, headingDeg));
  return { snap: driven ?? first, unsure: !driven };
}

function drivesAlong(shape: LngLat[], index: number, headingDeg?: number) {
  if (headingDeg === undefined) return false;
  const turn = bearingDeg(shape[index] as LngLat, shape[index + 1] as LngLat) - headingDeg;
  return Math.abs(((turn + 540) % 360) - 180) <= WITH_DEG;
}

/**
 * Where the position is on the route, looking only near the last known spot along it, so a
 * route that passes near itself (out and back, a loop) doesn't make the position jump to the
 * other part. Falls back to the whole route when nothing near fits (e.g. after a long gap): to
 * the first part ahead, or the one the car drives along. `unsure` as in `firstSnap`: ask again
 * from the same last spot with the next position.
 */
export function snapAhead(
  shape: LngLat[],
  p: LngLat,
  lastAlongM: number | undefined,
  maxDistanceM: number,
  headingDeg?: number,
  /**
   * Where along the route the trip's stops are: only within a stop's reach (`STOP_REACHED_M`,
   * but not from before the middle to the stop before it; see `behind`: where the route may
   * turn back, and the stop counts as reached anyway) does the direction change the score, and
   * positions are matched only up to where the next stop's reach begins. A car that turns
   * round long before its stop stays on the way out (and gets a new route to the stop), not
   * on the way back beyond the stop. The Android app's `snapAhead` does the same.
   */
  turnsAlongM: Array<number | undefined> = [],
  /** Distances already measured along this shape, reused between position fixes. */
  cum?: number[],
  /** How many of these stops are reached: the way back from them may be the car's. */
  reached = 0,
  accuracyM = 0,
  /** Set by `snapAhead` itself: not beyond here (see `comesBack`). */
  limitM = Number.POSITIVE_INFINITY,
): (Snap & { unsure?: boolean }) | undefined {
  if (lastAlongM === undefined) return firstSnap(shape, p, maxDistanceM, 0, headingDeg)?.snap;
  // (from as far before a stop as it counts as reached: 40 m, but not from before the middle
  // between it and the stop before it, or the start; see `behind`)
  let prev = 0;
  const known = turnsAlongM.filter((t): t is number => t !== undefined);
  const open = known.map((t) => {
    const before = Math.min(STOP_REACHED_M, Math.max(0, (t - prev) / 2));
    prev = t;
    return lastAlongM >= t - before && lastAlongM <= t + STOP_REACHED_M;
  });
  // (of two stops close together, the later one whose reach the car is in)
  const at = open.lastIndexOf(true);
  const near = at >= 0;
  // … and then only up to the next stop ahead: the way back beyond a later stop on the same
  // road is no turn at this one (that stop would be passed unvisited)
  const next = near ? known.slice(at + 1).find((t) => t > lastAlongM) : undefined;
  // (to where that stop's reach begins: the way back from it counts once the car got there)
  const untilM =
    next === undefined
      ? limitM
      : next - Math.min(STOP_REACHED_M, Math.max(0, (next - (known[at] ?? 0)) / 2));
  const heading = near ? headingDeg : undefined;
  // a step back costs more only there too: elsewhere a car that turns round 45 m short of a
  // stop is behind on the way out, not beyond the stop on the way back
  const backWeight = near ? BACK_WEIGHT : ALONG_WEIGHT;
  const kx = Math.cos(p[1] * rad) * R * rad;
  const ky = R * rad;
  let best: (Snap & { unsure?: boolean }) | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  // not back before a stop it has reached (which may lie a little ahead: reached from 40 m before)
  const reachedM = turnsAlongM.slice(0, reached).findLast((t) => t !== undefined) ?? 0;
  const fromM = Math.max(lastAlongM - SNAP_BACK_M, Math.min(reachedM, lastAlongM));
  const toM = Math.min(lastAlongM + SNAP_AHEAD_M, untilM);
  // Only project segments in the window. Keep one extra metre before it because a
  // zero-length segment uses a denominator of 1 in the boundary test below.
  let start = 0;
  if (cum) while ((cum[start + 1] ?? Infinity) < fromM - 1) start++;
  let along = cum?.[start] ?? 0;
  for (let i = start; i < shape.length - 1 && along <= toM; i++) {
    const a = shape[i] as LngLat;
    const b = shape[i + 1] as LngLat;
    const ax = (a[0] - p[0]) * kx;
    const ay = (a[1] - p[1]) * ky;
    const dx = (b[0] - p[0]) * kx - ax;
    const dy = (b[1] - p[1]) * ky - ay;
    const len2 = dx * dx + dy * dy;
    const segLen = Math.sqrt(len2);
    // along the route in the same metres as the stops and turns (`cumulative`): the flat
    // projection around the fix is only for the nearest point and its distance (on a long
    // route it would put a stop kilometres off)
    const segM = distanceM(a, b);
    // only the part of the segment inside the window along the route
    const lo = Math.max(0, (fromM - along) / (segM || 1));
    const hi = Math.min(1, (toM - along) / (segM || 1));
    // (not one that only ends where the window begins: the next one begins there)
    if (lo <= hi && (lo < 1 - 1e-9 || segM === 0)) {
      const tt = len2 === 0 ? lo : Math.max(lo, Math.min(hi, -(ax * dx + ay * dy) / len2));
      const px = ax + dx * tt;
      const py = ay + dy * tt;
      const d = Math.hypot(px, py);
      const alongM = along + segM * tt;
      const turn =
        heading === undefined || segLen === 0
          ? 0
          : Math.abs(((Math.atan2(dx, dy) / rad - heading) % 360) + 360) % 360;
      const against = Math.min(turn, 360 - turn) > AGAINST_DEG;
      const score =
        d +
        (alongM >= lastAlongM
          ? (alongM - lastAlongM) * ALONG_WEIGHT
          : (lastAlongM - alongM) * backWeight) +
        (against ? AGAINST_M : 0);
      if (score < bestScore) {
        bestScore = score;
        best = { index: i, point: [p[0] + px / kx, p[1] + py / ky], distanceM: d, alongM };
      }
    }
    along += segM;
  }
  if (!best || best.distanceM > maxDistanceM) {
    // nothing near in the window: the whole line, but near a stop not beyond the next one when
    // the route comes back from it (a car turned round early, after a gap, is off the route
    // then, not past a stop it never got to); nor before a stop it has reached: on a street the
    // route used on the way there, the car is off the route
    const first = firstSnap(shape, p, maxDistanceM, accuracyM, headingDeg, fromM);
    const anywhere = first && { ...first.snap, unsure: first.unsure };
    if (
      !anywhere ||
      !best ||
      (anywhere.alongM >= reachedM &&
        (anywhere.alongM <= untilM ||
          (next !== undefined &&
            !comesBack(shape, cum ?? cumulative(shape), lastAlongM, next, anywhere, headingDeg))))
    )
      best = anywhere;
  }
  if (!best || near || Number.isFinite(limitM)) return best;
  const stop = turnsAlongM.slice(reached).find((t) => t !== undefined && t > lastAlongM);
  if (
    stop === undefined ||
    !comesBack(shape, cum ?? cumulative(shape), lastAlongM, stop, best, headingDeg)
  )
    return best;
  const limit = Math.max(lastAlongM, stop - STOP_REACHED_M);
  return snapAhead(
    shape,
    p,
    lastAlongM,
    maxDistanceM,
    headingDeg,
    turnsAlongM,
    cum,
    reached,
    accuracyM,
    limit,
  );
}

/**
 * Whether the route comes back to the last spot or close to it after the stop. A car there
 * got there from the last spot, not by way of the stop: it turned back before it, or drives
 * away from it behind the start of a new route.
 */
function comesBack(
  shape: LngLat[],
  cum: number[],
  lastAlongM: number,
  stopM: number,
  to: Snap,
  headingDeg?: number,
) {
  if (to.alongM <= stopM) return false;
  const last = pointAlong(shape, cum, lastAlongM).point;
  const halfway = distanceM(last, pointAlong(shape, cum, stopM).point) / 2;
  // A loop may come back on another street. A short move even in the right direction
  // can just be a corrected wrong start. Further out, require a heading along that street.
  const awayM = distanceM(last, to.point);
  if (awayM < halfway && (awayM <= SNAP_BACK_M || !drivesAlong(shape, to.index, headingDeg)))
    return true;
  // (also on the other carriageway; and less than to the stop, so that a road straight on
  // past the stop doesn't count)
  const nearM = Math.min(STOP_REACHED_M, halfway);
  const back = snapToLine(shape.slice(0, to.index + 2), last, 0, stopM);
  return back !== undefined && back.distanceM <= nearM && to.alongM >= back.alongM - nearM;
}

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
export function stopsAlong(
  route: Pick<Route, "shape" | "maneuvers">,
  stops: number,
): number[] | undefined {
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

/**
 * Within this straight-line distance of the next stop it counts as reached: a car park's or a
 * driveway's entrance often lies short of where the router put the stop on the road.
 */
export const STOP_NEAR_M = 40;

/**
 * On the route, the next stop counts as reached by being close to it in a straight line only
 * this far before it along the route: not from a road the route takes earlier past it (the
 * other carriageway, before the turning loop back to it).
 */
export const STOP_APPROACH_M = 150;

/** How many stops lead the list 1, 2, … of these indices. */
function leadingRun(indices: number[]): number {
  const set = new Set(indices);
  let k = 0;
  while (set.has(k + 1)) k++;
  return k;
}

/** Where along the route each intermediate stop is: by the router's leg ends, else on the line. */
export function stopPositions(
  route: Pick<Route, "shape" | "maneuvers">,
  waypoints: Array<Place | null>,
): Array<number | undefined> {
  const legs = stopsAlong(route, waypoints.length - 2);
  if (legs) return legs;
  const out: Array<number | undefined> = waypoints.slice(1, -1).map(() => undefined);
  for (const [i, m] of stopsOnLine(route.shape, waypoints)) out[i - 1] = m;
  return out;
}

/**
 * How many of the trip's intermediate stops are reached, in order, with this position: the
 * ones the car got to on the route (`onRouteAlongM`: how far along it; only while the car
 * follows the route), and the next one when the car came close to it in a straight line
 * (`at`): off the route (a car park, a driveway), or on it shortly before the stop. Reached
 * stays reached. Close is at most half the way from the stop before. As the Android app's.
 */
export function stopsReached(
  along: Array<number | undefined>,
  waypoints: Array<Place | null>,
  reached: number,
  onRouteAlongM: number | undefined,
  at: LngLat | undefined,
  /** The trip starts where the car was when a new route was asked: no stop lies before it. */
  fromHere = false,
): number {
  const stops = waypoints.length - 2;
  if (stops <= 0) return 0;
  let n = reached;
  if (onRouteAlongM !== undefined) {
    const known = along.flatMap(
      (m, k): Array<[number, number]> => (m === undefined ? [] : [[k + 1, m]]),
    );
    n = Math.max(n, leadingRun(behind(known, onRouteAlongM, STOP_REACHED_M)));
  }
  while (n < stops && at) {
    const ahead = along[n];
    if (
      onRouteAlongM !== undefined &&
      ahead !== undefined &&
      ahead - onRouteAlongM > STOP_APPROACH_M
    )
      break;
    const next = waypoints[n + 1]?.lngLat;
    const before = waypoints[n]?.lngLat;
    if (!next || !before) break;
    // (from the trip's start too: a shop 35 m from it is not reached before the car moves;
    // after a reroute that start is only where the car was, and the full radius holds)
    const radius =
      n === 0 && fromHere ? STOP_NEAR_M : Math.min(STOP_NEAR_M, distanceM(before, next) / 2);
    if (distanceM(at, next) > radius) break;
    n++;
  }
  return Math.min(n, stops);
}

/** On a road taken more than once, only the last pass can turn it grey. Index
 * the later segments at both ends, once per shape. A stop can cut the same
 * road at a different point, so keep the part outside the overlap. */
function lastPasses(shape: LngLat[]) {
  const later = new Map<string, LngLat[]>();
  // No entry means the whole segment, null means none of it.
  const cuts = new Map<number, [LngLat, LngLat] | null>();
  function ends(at: LngLat) {
    const key = String(at);
    let list = later.get(key);
    if (!list) {
      list = [];
      later.set(key, list);
    }
    return list;
  }
  function trim(a: LngLat, b: LngLat) {
    const adjacent = ends(a);
    let from = a;
    // Stops can divide just one pass. Follow the later pass through them,
    // always getting closer to b, or record where it continues past b.
    let at: LngLat;
    do {
      at = from;
      for (const c of at === a ? adjacent : ends(at)) {
        if (c[0] === b[0] && c[1] === b[1]) return b;
        // Same ray from at, within the rounding of the router's six decimal places.
        if ((b[0] - at[0]) * (c[0] - at[0]) + (b[1] - at[1]) * (c[1] - at[1]) <= 0) continue;
        const shorter = distanceM(at, c) < distanceM(at, b);
        const hit = shorter ? snapToLine([at, b], c) : snapToLine([at, c], b);
        if (!hit || hit.distanceM > 0.15) continue;
        if (!shorter) {
          ends(b).push(c);
          return b;
        }
        if (distanceM(c, b) < distanceM(from, b)) from = c;
      }
    } while (from !== at);
    adjacent.push(b);
    return from;
  }
  const start = shape[0] as LngLat;
  for (let i = shape.length - 2; i >= 0; i--) {
    const a = shape[i] as LngLat;
    const b = shape[i + 1] as LngLat;
    const from = trim(a, b);
    const to = trim(b, a);
    if (from === b || to === a) cuts.set(i, null);
    else if (from !== a || to !== b) cuts.set(i, [from, to]);
    // A loop may pass the parked car mid-segment, sharing neither endpoint with the way out.
    if (
      (a[0] - start[0]) * (b[0] - start[0]) + (a[1] - start[1]) * (b[1] - start[1]) < 0 &&
      (snapToLine([a, b], start)?.distanceM ?? Infinity) <= 0.15
    )
      ends(start).push(a, b);
  }
  return cuts;
}

export interface TraveledLine {
  prefix: LngLat[][] | undefined;
  end: LngLat[][];
  split: number;
  cuts: ReturnType<typeof lastPasses>;
}

const TRAVELED_STEP = 128;

/** From the start of this shape to the snapped position. As on Android, the two map
 * sources split at a route vertex. Each holds separate lines across gaps where
 * the route comes back. Reuse the prefix so only the short end needs
 * retiling on most fixes. Pass the previous line only for the same shape. */
export function traveledLine(
  shape: LngLat[],
  snap: Pick<Snap, "index" | "point">,
  previous?: TraveledLine,
): TraveledLine {
  const cuts = previous?.cuts ?? lastPasses(shape);
  function parts(start: number, end: number, point?: LngLat) {
    const lines: LngLat[][] = [];
    let line: LngLat[] | undefined;
    for (let i = start; i < end + (point ? 1 : 0); i++) {
      const cut = cuts.get(i);
      if (cut === null) {
        line = undefined;
        continue;
      }
      const a = shape[i] as LngLat;
      const b = shape[i + 1] as LngLat;
      const from = cut?.[0] ?? a;
      let to = i === end && point ? point : b;
      if (cut) {
        if (from !== a) line = undefined;
        if (distanceM(a, cut[1]) < distanceM(a, to)) to = cut[1];
        if (distanceM(a, from) >= distanceM(a, to)) {
          line = undefined;
          continue;
        }
      }
      if (!line) {
        line = [from];
        lines.push(line);
      }
      line.push(to);
      if (to !== b) line = undefined;
    }
    return lines;
  }
  let prefix = previous?.prefix;
  let split = previous?.split ?? 0;
  if (!previous || snap.index < split || snap.index >= split + 2 * TRAVELED_STEP) {
    // Leave room on both sides so GPS jitter across the boundary doesn't move it back.
    split = Math.max(0, snap.index - TRAVELED_STEP);
    prefix = split ? parts(0, split) : undefined;
  }
  return { prefix, end: parts(split, snap.index, snap.point), split, cuts };
}

/** The trip from here when `reached` of its stops are behind: those still ahead and the destination. */
export function tripFrom(
  here: Place,
  waypoints: Array<Place | null>,
  reached: number,
): Array<Place | null> {
  if (waypoints.length < 2) return [here, waypoints[waypoints.length - 1] ?? null];
  return [here, ...waypoints.slice(1, -1).slice(reached), waypoints[waypoints.length - 1] ?? null];
}

/** The trip from here: the stops still ahead and the destination. */
export function rerouteWaypoints(
  here: Place,
  shapeOrRoute: LngLat[] | Route,
  waypoints: Array<Place | null>,
  alongM: number,
): Array<Place | null> {
  // the same rule as "stop reached": a stop told as reached is not driven back to
  const passed = new Set(
    Array.isArray(shapeOrRoute)
      ? passedStops(shapeOrRoute, waypoints, alongM)
      : passedStopsOf(shapeOrRoute, waypoints, alongM),
  );
  const ahead = waypoints.slice(1, -1).filter((_, i) => !passed.has(i + 1));
  return [here, ...ahead, waypoints[waypoints.length - 1] ?? null];
}

/**
 * Time left from Valhalla's time per maneuver (motorway and town stretches differ), not
 * from the distance: what is left of the current maneuver plus all later ones.
 */
export function remainingTime(
  route: Pick<Route, "maneuvers" | "timeS">,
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
