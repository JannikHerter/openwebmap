import { type FlowSegment, flowLevel, type Position, type SourceId } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import type { Matcher } from "../matcher.ts";
import { distanceToLineM } from "../polyline.ts";
import type { MatchedEdge, MatchResult } from "../valhalla.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  flowCompactor,
  mapConcurrent,
  type SourceSnapshot,
} from "./types.ts";

/**
 * Point detectors (loops, magnetometers) on motorway carriageways: Meten-in-Vlaanderen and
 * CITA. Each feed gives a detector as a point, without the road it measures. This module
 * turns them into flow on the road, the same way for every feed:
 *
 * 1. The feed's parser gives each detector a driving direction (`heading`): from the lane
 *    positions (`laneHeading`) or from the opposite carriageway (`chainDirection`).
 * 2. `linkDetectors` links each detector to the next one downstream on its carriageway.
 * 3. `detectorSnapshot` map-matches each link as a two-point trace in driving direction and
 *    gives each detector the road from its position halfway to its neighbour, at most
 *    `REACH_M`. Going in driving direction usually keeps the match off the opposite
 *    carriageway, but not always: where a feed's lane numbering is reversed, a link can
 *    still snap there, 11–20 m beside its detectors. So a match that runs more than
 *    `MAX_SNAP_M` from either detector is dropped.
 *
 * Pure apart from the matcher; unit-tested with a fake one.
 */

/** Links longer than this are not matched (the stretch between is unknown road). */
export const MAX_LINK_M = 5000;
/** A detector's speed covers at most this much of the road after (and before) it. */
export const REACH_M = 1500;
/**
 * Older values are ignored: a feed that keeps answering but stops updating must not keep a
 * jam in routing (the state only drops a source after failed polls).
 */
export const MAX_VALUE_AGE_MS = 15 * 60_000;
/** Max new (uncached) map-matching requests per poll. */
const MATCH_BUDGET_PER_POLL = 1000;
/** Detector points are on a lane or carriageway; the opposite one is 15–40 m away. */
const MATCH_OPTIONS = { searchRadiusM: 20, breakageDistanceM: MAX_LINK_M + 1000 };
/**
 * A link's match must pass this close to both of its detectors. Measured 2026-12-09 on the
 * real feeds: median 1.2 m, 99th percentile 8.5 m (MIV) and 5.9 m (CITA); the one link known to
 * be on the wrong carriageway ran 13.8 m away (its reverse 0.7 m). 10 m drops 7 of 1,082 MIV
 * links and 1 of 165 CITA links, all of them wrong or ambiguous.
 */
export const MAX_SNAP_M = 10;

/** Unit vector `[east, north]`. */
export type Heading = [number, number];

export interface Detector {
  /** Unique within the source; part of the flow segment ids. */
  id: string;
  /** The carriageway: links only join detectors of the same chain. */
  chain: string;
  position: Position;
  heading: Heading;
  /** Missing when the detector has no valid value now (no vehicles, defect). */
  speedKph?: number;
  measuredAt?: string;
  /** How far a link's match may pass from this detector, when not `MAX_SNAP_M`. */
  maxSnapM?: number;
}

/** `b` relative to `a` in metres `[east, north]` (equirectangular, fine for a few km). */
export function offsetM(a: Position, b: Position): [number, number] {
  const kx = 111_320 * Math.cos((a[1] * Math.PI) / 180);
  return [(b[0] - a[0]) * kx, (b[1] - a[1]) * 110_540];
}

function unit([x, y]: [number, number]): Heading | undefined {
  const len = Math.hypot(x, y);
  return len > 0 ? [x / len, y / len] : undefined;
}

/**
 * The driving direction of a carriageway from the positions of its lanes at one cross-section,
 * ordered from the rightmost lane to the leftmost: the lanes run from right to left, so the
 * driving direction is that vector turned 90° clockwise. Undefined for fewer than two lanes or
 * when the lanes are implausibly close or far apart (not one cross-section).
 */
export function laneHeading(lanesRightToLeft: readonly Position[]): Heading | undefined {
  const first = lanesRightToLeft[0];
  const last = lanesRightToLeft[lanesRightToLeft.length - 1];
  if (!first || !last || lanesRightToLeft.length < 2) return undefined;
  const [x, y] = offsetM(first, last);
  const spacing = Math.hypot(x, y) / (lanesRightToLeft.length - 1);
  if (spacing < 1.5 || spacing > 8) return undefined;
  return unit([y, -x]);
}

export interface ChainPoint {
  position: Position;
  /** Distance along the road (the feed's kilometre point, in any unit). */
  along: number;
}

/**
 * Which way a carriageway drives, from the opposite carriageway: with right-hand traffic the
 * opposite one lies to the left. For each point with an opposite point within `withinM`, the
 * road's direction towards increasing `along` (from the point's neighbours) votes: +1 if the
 * opposite point is on its left (this carriageway drives towards increasing `along`), −1 if on
 * its right. Undefined without a clear majority.
 */
export function chainDirection(
  chain: readonly ChainPoint[],
  opposite: readonly ChainPoint[],
  withinM = 100,
): 1 | -1 | undefined {
  const sorted = [...chain].sort((a, b) => a.along - b.along);
  let votes = 0;
  let cast = 0;
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i] as ChainPoint;
    const prev = sorted[Math.max(0, i - 1)] as ChainPoint;
    const next = sorted[Math.min(sorted.length - 1, i + 1)] as ChainPoint;
    if (prev === next) continue;
    let nearest: Position | undefined;
    let best = withinM;
    for (const o of opposite) {
      const d = distanceM(p.position, o.position);
      if (d <= best) {
        best = d;
        nearest = o.position;
      }
    }
    if (!nearest) continue;
    const [tx, ty] = offsetM(prev.position, next.position);
    const [ox, oy] = offsetM(p.position, nearest);
    const cross = tx * oy - ty * ox;
    if (cross === 0) continue;
    votes += Math.sign(cross);
    cast++;
  }
  if (cast === 0 || Math.abs(votes) * 3 < cast) return undefined;
  return votes > 0 ? 1 : -1;
}

/**
 * The heading of each point of a chain that drives in `direction` (see `chainDirection`): the
 * road's direction at the point, from its neighbours.
 */
export function chainHeadings(
  chain: readonly ChainPoint[],
  direction: 1 | -1,
): Map<ChainPoint, Heading> {
  const sorted = [...chain].sort((a, b) => a.along - b.along);
  const out = new Map<ChainPoint, Heading>();
  for (let i = 0; i < sorted.length; i++) {
    const prev = sorted[Math.max(0, i - 1)] as ChainPoint;
    const next = sorted[Math.min(sorted.length - 1, i + 1)] as ChainPoint;
    const [x, y] = offsetM(prev.position, next.position);
    const h = unit([x * direction, y * direction]);
    if (h) out.set(sorted[i] as ChainPoint, h);
  }
  return out;
}

export interface Link {
  from: Detector;
  to: Detector;
  distanceM: number;
}

/**
 * Each detector's next detector downstream on the same chain: the nearest one ahead (within
 * 60° of the heading), heading the same way, at most `MAX_LINK_M` away. The map matching
 * checks the rest (a link across an interchange to the wrong road doesn't match plausibly).
 */
export function linkDetectors(detectors: readonly Detector[]): Link[] {
  const chains = new Map<string, Detector[]>();
  for (const d of detectors) {
    const list = chains.get(d.chain);
    if (list) list.push(d);
    else chains.set(d.chain, [d]);
  }
  const links: Link[] = [];
  for (const list of chains.values()) {
    for (const a of list) {
      let best: Link | undefined;
      for (const b of list) {
        if (b === a) continue;
        const [x, y] = offsetM(a.position, b.position);
        const dist = Math.hypot(x, y);
        if (dist < 1 || dist > MAX_LINK_M || (best && dist >= best.distanceM)) continue;
        if (x * a.heading[0] + y * a.heading[1] < 0.5 * dist) continue;
        if (a.heading[0] * b.heading[0] + a.heading[1] * b.heading[1] <= 0) continue;
        best = { from: a, to: b, distanceM: dist };
      }
      if (best) links.push(best);
    }
  }
  return links;
}

/** The shape between `fromM` and `toM` along it, cut at exactly those distances. */
export function cutLine(shape: readonly Position[], fromM: number, toM: number): Position[] {
  const out: Position[] = [];
  let pos = 0;
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1] as Position;
    const b = shape[i] as Position;
    const len = distanceM(a, b);
    const start = pos;
    pos += len;
    if (pos < fromM || start > toM || len === 0) continue;
    const at = (m: number): Position => {
      const t = Math.max(0, Math.min(1, (m - start) / len));
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
    if (!out.length) out.push(at(fromM));
    out.push(pos <= toM ? b : at(toM));
    if (pos >= toM) break;
  }
  return out.length >= 2 ? out : [];
}

/**
 * The two halves of a matched link: the edges each detector covers (an edge across the
 * middle is in both; the slower detector wins) and the shape, at most `REACH_M` from each end.
 */
export function splitLink(match: MatchResult) {
  const total = match.edges.reduce((sum, e) => sum + e.lengthM, 0);
  const reach = Math.min(total / 2, REACH_M);
  const from: MatchedEdge[] = [];
  const to: MatchedEdge[] = [];
  let pos = 0;
  for (const edge of match.edges) {
    const start = pos;
    pos += edge.lengthM;
    if (start < reach) from.push(edge);
    if (pos > total - reach) to.push(edge);
  }
  const shapeLength = match.shape.reduce(
    (sum, p, i) => (i ? sum + distanceM(match.shape[i - 1] as Position, p) : 0),
    0,
  );
  const shapeReach = Math.min(shapeLength / 2, REACH_M);
  return {
    from: { edges: from, shape: cutLine(match.shape, 0, shapeReach) },
    to: { edges: to, shape: cutLine(match.shape, shapeLength - shapeReach, shapeLength) },
  };
}

/**
 * An edge's speed without a jam: its limit, or the free-flow speed the feed knows when that is
 * lower (a winter speed limit).
 */
export function referenceSpeed(
  edge: { speedKph: number; speedLimitKph?: number },
  feedKph?: number,
) {
  const limit = edge.speedLimitKph ?? edge.speedKph;
  return feedKph !== undefined && feedKph < limit ? feedKph : limit;
}

/**
 * Whether a measured speed is a slow-down for the router: below 85% of `freeFlowKph`, and below
 * the speed Valhalla already plans with. That one is often far below the limit (a link road, a
 * street in town), and a "slow-down" above it would make the road faster than without traffic.
 */
export function isSlowDown(
  speedKph: number,
  freeFlowKph: number,
  edge: { speedKph: number },
): boolean {
  return speedKph < freeFlowKph * 0.85 && speedKph < edge.speedKph;
}

/** Writes a measured speed onto an edge if it `isSlowDown`. The slowest measurement wins. */
export function addSlowEdge(
  edgeSpeeds: Map<number, EdgeSpeed>,
  edge: { id: number; speedKph: number },
  speedKph: number,
  freeFlowKph: number,
  origin: string,
): void {
  if (!isSlowDown(speedKph, freeFlowKph, edge)) return;
  const known = edgeSpeeds.get(edge.id);
  if (known && known.speedKph <= speedKph) return;
  edgeSpeeds.set(edge.id, { speedKph: Math.max(3, speedKph), freeFlowKph, origin });
}

type MatchLike = Pick<Matcher, "cached" | "match">;

/**
 * Map-matches the links and turns each detector's speed into flow segments and slow edges.
 * Only slow-downs are written to the router (`isSlowDown`); free flow keeps Valhalla's own
 * speeds. `itemCount` counts detectors with a current value,
 * `matchedCount` those drawn on at least one matched link.
 */
export async function detectorSnapshot(
  source: SourceId,
  all: readonly Detector[],
  matcher: MatchLike,
  now: number,
  budget = { remaining: MATCH_BUDGET_PER_POLL },
): Promise<SourceSnapshot & { matchErrors: number; pending: number }> {
  const snapshot = { ...emptySnapshot(), matchErrors: 0, pending: 0 };
  const compactFlow = flowCompactor();
  const detectors = all.map((d): Detector => {
    const age = now - Date.parse(d.measuredAt ?? "");
    if (d.speedKph === undefined || age <= MAX_VALUE_AGE_MS) return d;
    const { speedKph: _speed, measuredAt: _at, ...rest } = d;
    return rest;
  });
  snapshot.itemCount = detectors.filter((d) => d.speedKph !== undefined).length;
  const drawn = new Set<Detector>();
  const links = linkDetectors(detectors).filter(
    (l) => l.from.speedKph !== undefined || l.to.speedKph !== undefined,
  );

  const add = (d: Detector, part: { edges: MatchedEdge[]; shape: Position[] }, id: string) => {
    if (d.speedKph === undefined || !d.measuredAt || part.shape.length < 2) return;
    drawn.add(d);
    const first = part.edges[0];
    const freeFlowKph = first ? (first.speedLimitKph ?? first.speedKph) : undefined;
    const segment: FlowSegment = {
      id,
      source,
      speedKph: Math.round(d.speedKph),
      level: flowLevel(d.speedKph, freeFlowKph),
      measuredAt: d.measuredAt,
      geometry: { type: "LineString", coordinates: part.shape },
    };
    if (freeFlowKph) segment.freeFlowKph = freeFlowKph;
    if (first?.roadClass) segment.roadClass = first.roadClass;
    snapshot.flow.push(compactFlow(segment));
    for (const edge of part.edges)
      addSlowEdge(snapshot.edgeSpeeds, edge, d.speedKph, referenceSpeed(edge), segment.id);
  };

  await mapConcurrent(links, 8, async (link) => {
    const req = {
      coords: [link.from.position, link.to.position],
      options: MATCH_OPTIONS,
      expectedLengthM: link.distanceM,
    };
    let match: MatchResult | undefined | null = matcher.cached(req);
    if (match === null) {
      if (budget.remaining <= 0) {
        snapshot.pending++;
        return;
      }
      budget.remaining--;
      try {
        match = await matcher.match(req);
      } catch {
        snapshot.matchErrors++;
        return;
      }
    }
    // A link that doesn't match (across an interchange, a gap in the chain) is not an error:
    // its detectors may still be drawn on their other link.
    if (!match?.edges.length) return;
    // a match beside the detectors is on another road or the opposite carriageway
    if (
      distanceToLineM(link.from.position, match.shape) > (link.from.maxSnapM ?? MAX_SNAP_M) ||
      distanceToLineM(link.to.position, match.shape) > (link.to.maxSnapM ?? MAX_SNAP_M)
    )
      return;
    const halves = splitLink(match);
    // ids per link and end: two links can end at the same detector
    const id = `${source}:${link.from.id}>${link.to.id}`;
    add(link.from, halves.from, `${id}:from`);
    add(link.to, halves.to, `${id}:to`);
  });
  snapshot.matchedCount = drawn.size;
  return snapshot;
}
