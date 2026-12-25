import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { distanceToLineM, lineLengthM } from "./polyline.ts";
import type {
  MatchedEdge,
  MatchOptions,
  MatchResult,
  TracedEdge,
  TraceResult,
} from "./valhalla.ts";

/**
 * Placing a stretch of road that a feed describes by its two ends only (DATEX II
 * `tpegLinearLocation`: from, to, road number, direction), often kilometres apart.
 *
 * Valhalla finds the road between the ends as a two-point trace. Nothing in the trace says
 * which road is meant, so the answer is checked against everything else the feed gives, and a
 * stretch that fails one check isn't placed: a closure on the wrong road is worse than a
 * missing one. Pure apart from the tracer.
 */
export interface Stretch {
  /** Both ends, in driving direction. */
  from: Position;
  to: Position;
  /**
   * Points on the road in between, in driving direction, where the feed has them: the shortest
   * way between two ends can be another road alongside, and an end can lie on a ramp.
   */
  via?: Position[];
  /** Road number as the feed writes it ("A-7", "N12"). */
  road?: string;
  /** The direction the feed names, in degrees clockwise from north (southBound = 180). */
  compassDeg?: number;
  /** Length along the road (m), from the feed's kilometre points. */
  lengthM?: number;
}

export type Placement = { match: MatchResult } | { rejected: string };

/** What placing needs of Valhalla (lets tests use a fake). */
export interface Tracer {
  trace(coords: Position[], options?: MatchOptions): Promise<TraceResult | undefined>;
}

/** The ends are on or beside the road; the other carriageway of a wide motorway is ~40 m away. */
const SEARCH_RADIUS_M = 50;
/** … and the road found must pass this close to both. */
export const MAX_END_OFF_M = 40;
/** Longer ones (a whole mountain road's winter rule) aren't placed. */
export const MAX_STRETCH_M = 40_000;
const MIN_STRETCH_M = 15;
/** Share of the length that must carry the road's number (roundabouts often have none). */
export const MIN_ROAD_SHARE = 0.9;
/** … and the longest piece without it: beyond a junction, it's a way round on other roads. */
const MAX_OTHER_ROAD_M = 200;
/** Without kilometre points: how much longer than the straight line the road may be. */
const MAX_DETOUR = 1.6;
/**
 * … and a two-way road that carries the number all along: hairpins up a pass. Not on a dual
 * carriageway, where a trace can turn at the next junction and come back on the other side
 * under the same number.
 */
const MAX_WINDING = 4;
/**
 * An edge at either end counts only when the stretch covers at least this much of it, or half:
 * an end that lies on a junction otherwise takes the road before the junction with it.
 */
const MIN_END_COVER_M = 60;
/**
 * … or this much, when points in between make the rest certain. Such a stretch runs from
 * interchange to interchange, and the ramp behind its end joins the road within this distance.
 */
const INTERCHANGE_M = 300;

/** "A-7", "A 7", "a7" → "A7"; "N0012" → "N12". */
export function roadKey(ref: string): string {
  return ref
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/(?<=\p{L})0+(?=\d)/gu, "");
}

export function headingDeg(from: Position, to: Position): number {
  const x = (to[0] - from[0]) * Math.cos((from[1] * Math.PI) / 180);
  return (Math.atan2(x, to[1] - from[1]) * 180) / Math.PI;
}

/** The angle between two directions (degrees), 0 to 180. */
export const angleBetween = (a: number, b: number) =>
  Math.abs(((((a - b + 540) % 360) + 360) % 360) - 180);

/** Whether two directions (degrees) point clearly against each other. */
export const opposed = (a: number, b: number) => angleBetween(a, b) >= 112.5;

/** A cache key: everything the placement depends on. */
export const stretchKey = (s: Stretch): string =>
  [
    s.from.map((c) => c.toFixed(5)),
    s.to.map((c) => c.toFixed(5)),
    s.road && roadKey(s.road),
    s.compassDeg,
    s.lengthM && Math.round(s.lengthM),
    ...(s.via?.length ? [s.via.map((p) => p.map((c) => c.toFixed(5)))] : []),
  ].join("|");

const rejected = (reason: string): Placement => ({ rejected: reason });

export async function placeStretch(tracer: Tracer, s: Stretch): Promise<Placement> {
  const chord = distanceM(s.from, s.to);
  if (!s.road) return rejected("no road number");
  if (chord < MIN_STRETCH_M) return rejected("no extent");
  if (chord > MAX_STRETCH_M) return rejected("too long");
  // the feed contradicts itself (ends swapped, or the wrong direction picked): no telling which
  if (s.compassDeg !== undefined && opposed(headingDeg(s.from, s.to), s.compassDeg))
    return rejected("direction contradicts the ends");

  let trace = await tracer.trace([s.from, ...(s.via ?? []), s.to], {
    searchRadiusM: SEARCH_RADIUS_M,
    breakageDistanceM: Math.max(6000, chord * 2),
  });
  if (!trace?.edges.length) return rejected("no match");
  if (hasJump(trace)) return rejected("gap");
  const passes = (line: Position[], limitM: number) => (p: Position) =>
    distanceToLineM(p, line) <= limitM;
  if (![s.from, s.to].every(passes(trace.shape, s.via?.length ? SEARCH_RADIUS_M : MAX_END_OFF_M)))
    return rejected("ends off the road");

  const wanted = roadKey(s.road);
  const named = (e: TracedEdge) => e.names.some((n) => roadKey(n) === wanted);
  if (s.via?.length) {
    trace = withoutRamps(trace, named);
    if (!s.via.every(passes(trace.shape, MAX_END_OFF_M))) return rejected("another road");
  }
  let onRoad = 0;
  let twoWay = 0;
  let total = 0;
  let otherRoad = 0;
  let longestOther = 0;
  for (const e of trace.edges) {
    total += e.lengthM;
    if (named(e)) onRoad += e.lengthM;
    otherRoad = named(e) ? 0 : otherRoad + e.lengthM;
    longestOther = Math.max(longestOther, otherRoad);
    if (e.twoWay) twoWay += e.lengthM;
  }
  if (!(onRoad >= total * MIN_ROAD_SHARE) || longestOther > MAX_OTHER_ROAD_M)
    return rejected("another road");

  // (a two-way road is split around traffic islands)
  const winding = onRoad >= total * 0.99 && twoWay >= total * 0.9;
  const lengthM = lineLengthM(trace.shape);
  if (!plausibleLength(lengthM, chord, s.lengthM, winding ? MAX_WINDING : MAX_DETOUR))
    return rejected("length");
  if (doublesBack(trace.edges)) return rejected("doubles back");

  return { match: trimmed(trace, named, s.via?.length ? INTERCHANGE_M : MIN_END_COVER_M) };
}

/**
 * Kilometre points give the length along the road, to about 100 m at either end; posts keep
 * their numbers when a road is straightened, so 15 % on top. Without them the straight line is
 * all there is to compare with.
 */
export function plausibleLength(
  lengthM: number,
  chordM: number,
  statedM?: number,
  maxDetour = MAX_DETOUR,
): boolean {
  if (statedM === undefined) return lengthM <= chordM * maxDetour + 100;
  return Math.abs(lengthM - statedM) <= 250 + 0.15 * statedM;
}

/**
 * The trace from the first to the last edge with the road's number. An end at an interchange lies
 * on its ramp as often as on the road; the points in between tell that the rest is the road.
 */
function withoutRamps(trace: TraceResult, named: (e: TracedEdge) => boolean): TraceResult {
  const edges = trace.edges.slice(
    Math.max(0, trace.edges.findIndex(named)),
    trace.edges.findLastIndex(named) + 1,
  );
  const [first, last] = [edges[0], edges.at(-1)];
  if (!first || !last) return { ...trace, edges: [], shape: [] };
  const start = first.beginShapeIndex;
  const shape = trace.shape.slice(start, last.endShapeIndex + 1);
  return {
    shape,
    lengthM: lineLengthM(shape),
    edges: edges.map((e) => ({
      ...e,
      beginShapeIndex: e.beginShapeIndex - start,
      endShapeIndex: e.endShapeIndex - start,
    })),
  };
}

/** Consecutive edges that don't meet: Valhalla gave up in between. */
function hasJump(trace: TraceResult): boolean {
  return trace.edges.some((e, i) => {
    const next = trace.edges[i + 1];
    return next !== undefined && next.beginShapeIndex > e.endShapeIndex;
  });
}

/** An edge driven twice: the trace turned round somewhere to reach the other end. */
function doublesBack(edges: readonly TracedEdge[]): boolean {
  return new Set(edges.map((e) => e.id)).size !== edges.length;
}

/**
 * The edges that carry the road's number, so that a closure can't close a crossing road, without
 * the end ones the stretch barely touches; keeps the most covered one of all.
 */
function trimmed(
  trace: TraceResult,
  named: (e: TracedEdge) => boolean,
  minCoverM: number,
): MatchResult {
  const onRoad = trace.edges.filter(named);
  let kept = onRoad.filter((e) => e.toAlong - e.fromAlong >= 0.5 || e.lengthM >= minCoverM);
  if (!kept.length) kept = [onRoad.reduce((a, b) => (b.lengthM > a.lengthM ? b : a))];
  const edges = kept.map(
    ({ names: _n, fromAlong: _f, toAlong: _t, twoWay: _w, ...e }): MatchedEdge => e,
  );
  return { edges, shape: trace.shape, lengthM: lineLengthM(trace.shape) };
}
