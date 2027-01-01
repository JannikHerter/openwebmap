import { bearingDeg, distanceM, type LngLat } from "../lib/geo.ts";
import { CUT_OFF_M } from "./trace.ts";
import type { StreetMode } from "./travelOptions.ts";
import type { Maneuver } from "./valhalla.ts";

/**
 * Our own extra route alternatives. Valhalla answers a request with `date_time` (live traffic)
 * without alternates below 500 km, and where it computes them, it only finds ways through the
 * spots where its two searches meet and drops one that shares more than 60–75 % of the best
 * (thor/alternates.cc). So a real choice that differs for a few kilometres in the middle of a
 * trip (B 312 over the Honauer Steige or L 387 over the Holzelfinger Steige, Geisingen →
 * Reutlingen) never comes up, whatever its limits. We ask again with a
 * spot of the best route excluded (`exclude_locations`), so the router has to leave it there,
 * and keep the answers that are a real choice: not much slower, another road for long enough,
 * and no silly loop round the spot. Pure functions; the requests are in valhalla.ts.
 *
 * Bikes and walking (no `date_time`, so Valhalla's own alternates where it finds them) use the
 * same rules on a finer scale: a walk of 3 km has no kilometre of its own to give. Their
 * candidates also come from the same trip weighed another way (main roads or quiet ones,
 * footpaths or streets: `reweighed`).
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

/** The limits that scale with how far one travels in a mode. */
interface Scale {
  /** Road of its own an alternative needs: this share of its length, within these bounds. */
  ownShare: number;
  ownMinM: number;
  ownMaxM: number;
  /** No spot closer than this to the start or destination (nor than a tenth of the route). */
  endM: number;
  /** A spot keeps this far from where a maneuver begins (a junction: it would close the side roads). */
  junctionM: number;
}

const SCALE: Record<AlternativeMode, Scale> = {
  auto: { ownShare: 0.15, ownMinM: 1_000, ownMaxM: 10_000, endM: 1_000, junctionM: 60 },
  // 15 % again, but half a kilometre is another way through town on a bike
  bicycle: { ownShare: 0.15, ownMinM: 500, ownMaxM: 10_000, endM: 500, junctionM: 30 },
  // a fifth of the walk (one parallel street for a block is no choice), at least 300 m
  pedestrian: { ownShare: 0.2, ownMinM: 300, ownMaxM: 2_000, endM: 200, junctionM: 20 },
};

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

/** At most this many routes in the list, Valhalla's own and ours (Valhalla: 1 + 2 alternates). */
export const MAX_ROUTES = 3;

/** Two route shapes this close run on the same road (both come from the same edges). */
const SAME_ROAD_M = 20;

/** A stretch of its own shorter than this is no other road (a slip road, a lane drawn apart). */
const MIN_RUN_M = 150;

/**
 * Slowest alternative still offered: Valhalla's stretch limit (25 % longer), with a little
 * more on short trips, where 25 % is a minute or two.
 */
export function maxAlternativeTimeS(fastestS: number): number {
  return Math.max(fastestS * 1.25, fastestS + 120);
}

/**
 * How much road of its own an alternative needs next to each route already listed. By car
 * 15 % of its length (Valhalla asks for at least 25 %; the Holzelfinger Steige has 19 %), at
 * least 1 km, and never more than 10 km (a long trip that differs for 10 km is still a
 * choice); by bike at least 500 m; on foot a fifth, 300 m to 2 km (SCALE).
 */
export function minOwnM(lengthM: number, mode: AlternativeMode = "auto"): number {
  const s = SCALE[mode];
  return Math.max(s.ownMinM, Math.min(lengthM * s.ownShare, s.ownMaxM));
}

/** A detour may take at most this many times the time of the stretch it replaces (Valhalla: 2). */
const MAX_LOCAL_STRETCH = 2;

/**
 * A stretch shorter than MIN_RUN_M may take this much longer still: where two shapes of one
 * road lie apart for a few metres (a junction drawn differently), both times are a few
 * seconds and their ratio is noise. A short exit-and-rejoin takes longer than that.
 */
const SHORT_STRETCH_SLACK_S = 20;

/** Cumulative metres and seconds at each shape point (time spread over each maneuver's length). */
export function progress(route: RouteGeometry): { metres: number[]; seconds: number[] } {
  const { shape } = route;
  const metres: number[] = [0];
  for (let i = 1; i < shape.length; i++)
    metres.push((metres[i - 1] ?? 0) + distanceM(shape[i - 1] as LngLat, shape[i] as LngLat));
  const seconds: number[] = new Array(shape.length).fill(Number.NaN);
  seconds[0] = 0;
  for (const m of route.maneuvers) {
    const b = Math.max(0, Math.min(shape.length - 1, m.beginShapeIndex));
    const e = Math.max(b, Math.min(shape.length - 1, m.endShapeIndex));
    const t0 = seconds[b] ?? 0;
    const len = (metres[e] ?? 0) - (metres[b] ?? 0);
    for (let i = b + 1; i <= e; i++) {
      const f = len > 0 ? ((metres[i] ?? 0) - (metres[b] ?? 0)) / len : (i - b) / (e - b);
      seconds[i] = t0 + m.timeS * f;
    }
  }
  // shape points no maneuver covers (shouldn't happen): carry the time on
  for (let i = 1; i < seconds.length; i++)
    if (Number.isNaN(seconds[i])) seconds[i] = seconds[i - 1] ?? 0;
  return { metres, seconds };
}

/** Linear interpolation of `values` at `x` on the ascending `xs`. */
function interpolate(xs: number[], values: number[], x: number): number {
  if (xs.length === 0) return 0;
  if (x <= (xs[0] ?? 0)) return values[0] ?? 0;
  let lo = 0;
  let hi = xs.length - 1;
  if (x >= (xs[hi] ?? 0)) return values[hi] ?? 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] ?? 0) <= x) lo = mid;
    else hi = mid;
  }
  const x0 = xs[lo] ?? 0;
  const x1 = xs[hi] ?? 0;
  const f = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
  return (values[lo] ?? 0) + ((values[hi] ?? 0) - (values[lo] ?? 0)) * f;
}

const KY = 110_540;
const kx = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);
/** Grid cell of the route index, in metres (larger than SAME_ROAD_M: neighbours suffice). */
const CELL_M = 250;

/**
 * Longest straight piece of the route index. A segment runs straight in longitude and latitude
 * (`samples`, `pointAt`), but the index is flat, each point scaled by its own latitude: there
 * the same segment is a curve. A ferry's 200 km lie a kilometre beside the straight line
 * between their ends, 2 km some centimetres.
 */
const MAX_PIECE_M = 2_000;

/** The shape with its long segments cut into pieces, and the metres along it at each point. */
function inPieces(shape: LngLat[], metres: number[]): { points: LngLat[]; along: number[] } {
  const points = shape.slice(0, 1);
  const along = metres.slice(0, 1);
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1] as LngLat;
    const b = shape[i] as LngLat;
    const m0 = metres[i - 1] ?? 0;
    const m1 = metres[i] ?? m0;
    const n = Math.ceil((m1 - m0) / MAX_PIECE_M);
    for (let k = 1; k < n; k++) {
      const f = k / n;
      points.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      along.push(m0 + (m1 - m0) * f);
    }
    points.push(b);
    along.push(m1);
  }
  return { points, along };
}

/** Where the line from `w` east to `e` is at `x`, or its nearer end. */
function yAt(w: readonly [number, number], e: readonly [number, number], x: number): number {
  if (x <= w[0]) return w[1];
  if (x >= e[0]) return e[1];
  return w[1] + ((e[1] - w[1]) * (x - w[0])) / (e[0] - w[0]);
}

/**
 * Nearest-point lookups on a long route shape: a grid of its segments, so comparing two
 * 800 km routes doesn't snap every sample against every segment.
 */
export function routeIndex(shape: LngLat[], metres: number[]) {
  const cells = new Map<number, number[]>();
  const key = (cx: number, cy: number) => cx * 1_000_000 + cy;
  const { points, along } = inPieces(shape, metres);
  const xy = points.map(([lon, lat]) => [lon * kx(lat), lat * KY] as const);
  for (let i = 0; i < xy.length - 1; i++) {
    const a = xy[i] as readonly [number, number];
    const b = xy[i + 1] as readonly [number, number];
    const x0 = Math.floor(Math.min(a[0], b[0]) / CELL_M);
    const x1 = Math.floor(Math.max(a[0], b[0]) / CELL_M);
    const slanted = Math.floor(a[1] / CELL_M) !== Math.floor(b[1] / CELL_M) && x1 > x0;
    // Of the box around it only the cells the line runs through: around a ferry of 180 km it
    // has half a million. West to east, so a road driven back gets the same ones.
    const [w, e] = a[0] <= b[0] ? [a, b] : [b, a];
    for (let cx = x0; cx <= x1; cx++) {
      const from = slanted ? yAt(w, e, cx * CELL_M) : a[1];
      const to = slanted ? yAt(w, e, (cx + 1) * CELL_M) : b[1];
      const top = Math.floor(Math.max(from, to) / CELL_M);
      for (let cy = Math.floor(Math.min(from, to) / CELL_M); cy <= top; cy++) {
        const k = key(cx, cy);
        const list = cells.get(k);
        if (list) list.push(i);
        else cells.set(k, [i]);
      }
    }
  }
  /** The nearest point within `maxM`: its distance and how far along the route it is. */
  return (p: LngLat, maxM = SAME_ROAD_M): { distanceM: number; alongM: number } | undefined => {
    const px = p[0] * kx(p[1]);
    const py = p[1] * KY;
    const cx = Math.floor(px / CELL_M);
    const cy = Math.floor(py / CELL_M);
    let best: { distanceM: number; alongM: number } | undefined;
    // A segment in several cells gives the same distance each time. Keeping the first
    // match on ties also handles repeats, without allocating a Set for every sample.
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const i of cells.get(key(cx + dx, cy + dy)) ?? []) {
          const a = xy[i] as readonly [number, number];
          const b = xy[i + 1] as readonly [number, number];
          const vx = b[0] - a[0];
          const vy = b[1] - a[1];
          const len2 = vx * vx + vy * vy;
          const t =
            len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / len2));
          const x = a[0] + vx * t - px;
          const y = a[1] + vy * t - py;
          if (Math.abs(x) > maxM || Math.abs(y) > maxM) continue;
          const d = Math.hypot(x, y);
          if (d > maxM || (best && d >= best.distanceM)) continue;
          const m0 = along[i] ?? 0;
          best = { distanceM: d, alongM: m0 + ((along[i + 1] ?? m0) - m0) * t };
        }
    return best;
  };
}

interface Sample {
  p: LngLat;
  alongM: number;
}

/**
 * A point every `stepM` metres along a line, and every point of the line itself and the
 * middle of each of its segments (a short stretch apart between two of the regular points
 * has its corners there, and its ramps' direction in their middle), in order.
 */
function samples(shape: LngLat[], metres: number[], stepM: number): Sample[] {
  const out: Sample[] = [];
  const total = metres[metres.length - 1] ?? 0;
  let i = 0;
  for (let at = 0; at < total; at += stepM) {
    while (i < shape.length - 2 && (metres[i + 1] ?? 0) < at) i++;
    const a = shape[i] as LngLat;
    const b = (shape[i + 1] ?? a) as LngLat;
    const m0 = metres[i] ?? 0;
    const seg = (metres[i + 1] ?? m0) - m0;
    const f = seg > 0 ? (at - m0) / seg : 0;
    out.push({ p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], alongM: at });
  }
  for (let k = 1; k < shape.length; k++) {
    const a = shape[k - 1] as LngLat;
    const b = shape[k] as LngLat;
    const m0 = metres[k - 1] ?? 0;
    const m1 = metres[k] ?? total;
    if (m1 > m0) out.push({ p: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], alongM: (m0 + m1) / 2 });
    out.push({ p: b, alongM: m1 });
  }
  return out.sort((a, b) => a.alongM - b.alongM);
}

/** A stretch where a route leaves another and comes back to it. */
export interface Detour {
  /** Metres along the route where it leaves the other one, and where it is back. */
  fromM: number;
  toM: number;
  /** Seconds the route takes from there to there. */
  timeS: number;
  /** Seconds the other route takes between the same two points. */
  replacedS: number;
  /** Metres of road the route has of its own here. */
  ownM: number;
  /**
   * The stretches apart it was joined from (with only a few metres of the other route
   * between them), when more than one: each must pass the detour check as well.
   */
  parts?: Detour[];
}

export interface Comparison {
  /** Metres of the route that don't run along the other one. */
  ownM: number;
  detours: Detour[];
}

/** Precomputed lookups of a route, so it is compared with several others cheaply. */
export interface Prepared {
  route: RouteGeometry;
  metres: number[];
  seconds: number[];
  nearest: ReturnType<typeof routeIndex>;
}

export function prepare(route: RouteGeometry): Prepared {
  const { metres, seconds } = progress(route);
  return { route, metres, seconds, nearest: routeIndex(route.shape, metres) };
}

/** Sample spacing (besides the shape's own points): below MIN_RUN_M. */
const STEP_M = 100;
/** The points where two routes part and meet again are found to this precision. */
const EDGE_M = 5;
/** Stretches apart with less than this of `other` between them are one. */
const JOIN_M = 30;
/**
 * On the same road, two routes run the same way: a road across it, or the same road driven
 * back (a turn round and back), is not shared.
 */
const SAME_WAY_DEG = 10;

/** The direction of a route `at` metres along it (over 20 m). */
function headingAt(route: Prepared, at: number): number {
  return bearingDeg(pointAt(route, at - 10), pointAt(route, at + 10));
}

/** Whether two directions are the same, within SAME_WAY_DEG. */
function sameWay(a: number, b: number): boolean {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d) <= SAME_WAY_DEG;
}

/** The point `at` metres along a route. */
function pointAt(route: Prepared, at: number): LngLat {
  const { shape } = route.route;
  const { metres } = route;
  let lo = 0;
  let hi = shape.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((metres[mid] ?? 0) <= at) lo = mid;
    else hi = mid;
  }
  const a = shape[lo] as LngLat;
  const b = (shape[hi] ?? a) as LngLat;
  const m0 = metres[lo] ?? 0;
  const seg = (metres[hi] ?? m0) - m0;
  const f = seg > 0 ? Math.max(0, Math.min(1, (at - m0) / seg)) : 0;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/**
 * Where `candidate` runs on roads of its own, apart from `other`: each stretch with the time
 * it takes and the time `other` takes between the points where the two part and meet again
 * (found between the samples to a few metres, so neither length nor time takes in shared road).
 */
export function compare(candidate: Prepared, other: Prepared): Comparison {
  const total = candidate.metres[candidate.metres.length - 1] ?? 0;
  /**
   * Where the candidate `at` metres along it is on `other`: close to it and going the same
   * way (not across it at a bridge or a shallow angle, not back along it).
   */
  const onOther = (p: LngLat, at: number) => {
    const hit = other.nearest(p);
    return hit && sameWay(headingAt(candidate, at), headingAt(other, hit.alongM)) ? hit : undefined;
  };
  const points = samples(candidate.route.shape, candidate.metres, STEP_M).map((s) => ({
    ...s,
    on: onOther(s.p, s.alongM),
  }));
  const otherTotal = other.metres[other.metres.length - 1] ?? 0;
  /** The last point on `other` between `onM` (on it) and `offM` (off it), along candidate. */
  const edge = (onM: number, offM: number) => {
    let on = onM;
    let off = offM;
    let at = onOther(pointAt(candidate, onM), onM);
    while (Math.abs(off - on) > EDGE_M) {
      const mid = (on + off) / 2;
      const hit = onOther(pointAt(candidate, mid), mid);
      if (hit) {
        on = mid;
        at = hit;
      } else off = mid;
    }
    return { m: on, otherM: at?.alongM ?? 0 };
  };
  type Ends = { from: { m: number; otherM: number }; to: { m: number; otherM: number } };
  // the stretches apart, from where the candidate parts from `other` to where it is back,
  // with the pieces each was joined from
  const stretches: Array<Ends & { pieces: Ends[] }> = [];
  let i = 0;
  while (i < points.length) {
    if (points[i]?.on) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < points.length && !points[j + 1]?.on) j++;
    const before = points[i - 1];
    const after = points[j + 1];
    // both routes start and end at the same place: off at an end = parting from the end
    const from = before
      ? edge(before.alongM, points[i]?.alongM ?? before.alongM)
      : { m: 0, otherM: 0 };
    const to = after
      ? edge(after.alongM, points[j]?.alongM ?? after.alongM)
      : { m: total, otherM: otherTotal };
    const last = stretches[stretches.length - 1];
    // back on `other` for a few metres only (the tip of a shallow loop, where the direction
    // over 20 m evens out): one stretch
    // but each piece is checked too: a genuine rejoin there must not hide a short loop after
    // a good stretch apart in the good stretch's time
    if (last && from.m - last.to.m < JOIN_M) {
      last.to = to;
      last.pieces.push({ from, to });
    } else stretches.push({ from, to, pieces: [{ from, to }] });
    i = j + 1;
  }
  const detour = ({ from, to }: Ends): Detour => ({
    fromM: from.m,
    toM: to.m,
    ownM: Math.max(0, to.m - from.m),
    timeS:
      interpolate(candidate.metres, candidate.seconds, to.m) -
      interpolate(candidate.metres, candidate.seconds, from.m),
    replacedS:
      interpolate(other.metres, other.seconds, to.otherM) -
      interpolate(other.metres, other.seconds, from.otherM),
  });
  const detours: Detour[] = [];
  let ownM = 0;
  for (const stretch of stretches) {
    const d = detour(stretch);
    // every stretch apart counts for the detour check, only longer ones as road of its own
    if (d.ownM >= MIN_RUN_M) ownM += d.ownM;
    if (d.ownM <= 0) continue;
    if (stretch.pieces.length > 1)
      d.parts = stretch.pieces.map(detour).filter((part) => part.ownM > 0);
    detours.push(d);
  }
  return { ownM, detours };
}

/** Why a candidate isn't offered (for tests and the comparison script), or undefined: it is. */
export type Rejection = "elsewhere" | "slow" | "detour" | "similar";

/**
 * Whether a candidate is an alternative to offer next to the routes already listed (the
 * router's best first): from and to where the best goes (with a spot excluded the router may
 * move an end to another road), not much slower than the quickest, each stretch apart from the best
 * at most twice the time of the stretch it replaces (no loop round the excluded spot, no
 * leaving the motorway at one exit to rejoin it at the same one), and enough road of its own
 * next to every listed route.
 */
export function rejection(
  candidate: Prepared,
  listed: Prepared[],
  mode: AlternativeMode = "auto",
): Rejection | undefined {
  const best = listed[0];
  if (!best) return undefined;
  for (const end of [0, -1]) {
    const [at, bestAt] = [candidate.route.shape.at(end), best.route.shape.at(end)];
    if (at && bestAt && distanceM(at, bestAt) >= CUT_OFF_M) return "elsewhere";
  }
  // the router ranks by cost: another listed route can be quicker than its first
  const quickestS = Math.min(...listed.map((r) => r.route.timeS));
  if (candidate.route.timeS > maxAlternativeTimeS(quickestS)) return "slow";
  const vsBest = compare(candidate, best);
  for (const d of vsBest.detours.flatMap((d) => [d, ...(d.parts ?? [])])) {
    // parting and meeting at the same spot (replacedS ~ 0) is a loop
    const slack = d.ownM < MIN_RUN_M ? SHORT_STRETCH_SLACK_S : 0;
    if (d.timeS > MAX_LOCAL_STRETCH * Math.max(d.replacedS, 0) + slack) return "detour";
  }
  const need = minOwnM(candidate.route.lengthM, mode);
  for (const [i, other] of listed.entries()) {
    const own = i === 0 ? vsBest.ownM : compare(candidate, other).ownM;
    if (own < need) return "similar";
  }
  return undefined;
}

/**
 * The candidates to add, in the order of their time, until the list holds MAX_ROUTES.
 * `listed`: the routes Valhalla gave, its best first.
 */
export function pickAlternatives<T extends RouteGeometry>(
  listed: RouteGeometry[],
  candidates: T[],
  mode: AlternativeMode = "auto",
): T[] {
  const kept = listed.map(prepare);
  const out: T[] = [];
  const sorted = [...candidates].sort((a, b) => a.timeS - b.timeS);
  for (const candidate of sorted) {
    if (kept.length >= MAX_ROUTES) break;
    const prepared = prepare(candidate);
    if (rejection(prepared, kept, mode)) continue;
    kept.push(prepared);
    out.push(candidate);
  }
  return out;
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

/** Valhalla maneuver types on motorway-like roads where a spot would make a silly detour. */
const RAMP = new Set([17, 18, 19, 20, 21, 22, 23, 24, 25, 37, 38]);
/**
 * Entering a roundabout, a ferry: no spot there (it would close the whole roundabout, or the
 * ferry). The maneuver out of one goes on along the road after it: a spot may lie there.
 */
const NO_SPOT = new Set([26, 28]);
/** Parts of the route a spot may lie in, and the spots we try (as fractions of its length). */
const TARGETS = [0.5, 0.3, 0.7];

/**
 * Spots of the best route to exclude, one per request: around the middle, a third and two
 * thirds in. A spot is moved to the nearest stretch that isn't motorway (closing a motorway
 * makes the router leave it at one exit and rejoin it at the next: no alternative) and isn't
 * at a junction (a spot there closes the crossing roads too); a route that is motorway all the
 * way gets spots on it anyway. Spots closer to each other than 15 % of the route are one.
 * Bikes and walks keep closer to the ends and to junctions (SCALE).
 */
export function exclusionSpots(
  route: RouteGeometry,
  max = TARGETS.length,
  mode: AlternativeMode = "auto",
): ExcludedSpot[] {
  const { endM, junctionM } = SCALE[mode];
  const { shape } = route;
  if (shape.length < 2) return [];
  const { metres } = progress(route);
  const total = metres[metres.length - 1] ?? 0;
  // not near the start or destination: there the router has few other ways
  const lo = Math.max(total * 0.1, endM);
  const hi = Math.min(total * 0.9, total - endM);
  if (hi <= lo) return [];
  // stretches a spot may lie on, best first: ordinary roads, then motorways
  const stretches: Array<{ from: number; to: number; motorway: boolean }> = [];
  for (const m of route.maneuvers) {
    if (NO_SPOT.has(m.type)) continue;
    const from = Math.max(lo, (metres[m.beginShapeIndex] ?? 0) + junctionM);
    const to = Math.min(hi, (metres[m.endShapeIndex] ?? 0) - junctionM);
    if (to <= from) continue;
    stretches.push({ from, to, motorway: !!m.highway || RAMP.has(m.type) });
  }
  const picked: number[] = [];
  for (const f of TARGETS) {
    if (picked.length >= max) break;
    const target = total * f;
    const nearest = (motorway: boolean) => {
      let best: number | undefined;
      for (const s of stretches) {
        if (s.motorway !== motorway) continue;
        const at = Math.min(s.to, Math.max(s.from, target));
        if (best === undefined || Math.abs(at - target) < Math.abs(best - target)) best = at;
      }
      return best;
    };
    // an ordinary road within a fifth of the route, else the motorway at the target
    const road = nearest(false);
    const at =
      road !== undefined && Math.abs(road - target) <= total * 0.2 ? road : (nearest(true) ?? road);
    if (at === undefined || picked.some((p) => Math.abs(p - at) < total * 0.15)) continue;
    picked.push(at);
  }
  return picked.map((at) => spotAt(shape, metres, at));
}

/** The point `at` metres along the shape, with the direction of travel there. */
function spotAt(shape: LngLat[], metres: number[], at: number): ExcludedSpot {
  let i = 0;
  while (i < shape.length - 2 && (metres[i + 1] ?? 0) < at) i++;
  const a = shape[i] as LngLat;
  const b = (shape[i + 1] ?? a) as LngLat;
  const m0 = metres[i] ?? 0;
  const seg = (metres[i + 1] ?? m0) - m0;
  const f = seg > 0 ? (at - m0) / seg : 0;
  const lon = a[0] + (b[0] - a[0]) * f;
  const lat = a[1] + (b[1] - a[1]) * f;
  return {
    lon: Math.round(lon * 1e6) / 1e6,
    lat: Math.round(lat * 1e6) / 1e6,
    // only our carriageway: on a dual carriageway the other one may be nearer the point
    heading: Math.round(bearingDeg(a, b)),
    heading_tolerance: 45,
  };
}
