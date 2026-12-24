import type { Position } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { cutLine, lineLengthM } from "./polyline.ts";
import type { LocatedEdge, MatchResult, ValhallaClient } from "./valhalla.ts";

/**
 * Placing a point that a feed gives with its exact driving direction (NDW's detectors): the
 * nearest edge that heads the same way. The heading tells the two carriageways and the two
 * directions of a road apart, however close they are, so no neighbouring point is needed.
 */
export interface RoadPoint {
  position: Position;
  /** Driving direction in degrees clockwise from north. */
  bearing: number;
}

/**
 * NDW's points lie on the road's axis (2026-12-24, 20,770 detectors: 0.3 m from the edge in the
 * median, 5.3 m at the 99th percentile) …
 */
export const POINT_RADIUS_M = 15;
/** … and their bearing is the edge's (0.6° off in the median, 12° at the 99th percentile). */
export const MAX_POINT_TURN_DEG = 30;
/** The line drawn for a point follows its edge at most this far before and after it. */
export const POINT_REACH_M = 400;

export const roadPointKey = ({ position: [lon, lat], bearing }: RoadPoint): string =>
  `${POINT_RADIUS_M}|${MAX_POINT_TURN_DEG}|${POINT_REACH_M}|${lon.toFixed(6)},${lat.toFixed(6)}|${bearing}`;

/** An edge's line in driving direction, at most `reachM` each way from where the point is. */
export function lineAround(
  edge: Pick<LocatedEdge, "polyline" | "forward" | "percentAlong">,
  reachM: number,
): Position[] {
  const way = decodePolyline(edge.polyline ?? "", 6);
  const line = edge.forward ? way : way.toReversed();
  const total = lineLengthM(line);
  const at = total * edge.percentAlong;
  return cutLine(line, Math.max(0, at - reachM), Math.min(total, at + reachM));
}

/** Six decimals, Valhalla's own precision: `packMatch` stores only those. */
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The point's edge as a match: one edge, with the road's line around the point as its shape.
 * Undefined when no edge nearby heads that way.
 */
export function edgeOfPoint(
  { bearing }: RoadPoint,
  near: readonly LocatedEdge[],
): MatchResult | undefined {
  const edge = near.find((e) => {
    if (e.heading === undefined || e.distanceM > POINT_RADIUS_M) return false;
    const turn = Math.abs(((((e.heading - bearing) % 360) + 540) % 360) - 180);
    return turn <= MAX_POINT_TURN_DEG;
  });
  if (!edge?.speedKph || !edge.lengthM) return undefined;
  const shape = lineAround(edge, POINT_REACH_M).map(([x, y]): Position => [round6(x), round6(y)]);
  if (shape.length < 2) return undefined;
  const { id, wayId, lengthM, speedKph, speedLimitKph, roadClass, use } = edge;
  return {
    edges: [
      {
        id,
        wayId,
        lengthM,
        speedKph,
        ...(speedLimitKph ? { speedLimitKph } : {}),
        ...(roadClass ? { roadClass } : {}),
        ...(use ? { use } : {}),
        beginShapeIndex: 0,
        endShapeIndex: shape.length - 1,
      },
    ],
    shape,
    lengthM,
  };
}

export async function placePoint(
  valhalla: Pick<ValhallaClient, "locate">,
  point: RoadPoint,
): Promise<MatchResult | undefined> {
  return edgeOfPoint(point, await valhalla.locate(point.position, POINT_RADIUS_M));
}
