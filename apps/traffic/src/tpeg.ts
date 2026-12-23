import type { Position } from "@openwebmap/shared";
import type { Stretch } from "./stretch.ts";
import { child, childrenNamed, descendants, numberOf, path, textOf, type XmlNode } from "./xml.ts";

/**
 * DATEX II `tpegLinearLocation` (v2 and v3): a stretch of road given by the coordinates of its
 * two ends, `from` and `to` in driving direction, with a compass direction and, depending on
 * the publisher, the road number and kilometre points. There is no line between the ends:
 * `stretch.ts` finds the road.
 */
export interface TpegStretch extends Stretch {
  /** The record is about both directions (`from` → `to` is then one of them). */
  both: boolean;
  /** Which way the road's kilometres run in the affected direction (Spanish extension). */
  side?: "positive" | "negative";
  /** Kilometre points of the ends, as published. */
  km?: [from: number, to: number];
}

const COMPASS: Record<string, number> = {
  northBound: 0,
  northEastBound: 45,
  eastBound: 90,
  southEastBound: 135,
  southBound: 180,
  southWestBound: 225,
  westBound: 270,
  northWestBound: 315,
};

export function coordinatesOf(node: XmlNode | undefined): Position | undefined {
  const at = child(node, "pointCoordinates");
  const lat = numberOf(child(at, "latitude"));
  const lon = numberOf(child(at, "longitude"));
  if (lat === undefined || lon === undefined || (!lat && !lon)) return undefined;
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : undefined;
}

/** The road number of a TPEG point: its descriptor of type `linkName`. */
export function linkName(point: XmlNode | undefined): string | undefined {
  const name = childrenNamed(point, "name").find(
    (n) => textOf(child(n, "tpegOtherPointDescriptorType")) === "linkName",
  );
  return textOf(path(name, "descriptor", "values", "value"));
}

/** The stretch of a record's location, if it is given that way. Pure. */
export function parseTpegStretch(location: XmlNode | undefined): TpegStretch | undefined {
  const linear = descendants(location, "tpegLinearLocation")[0];
  const [fromNode, toNode] = [child(linear, "from"), child(linear, "to")];
  const [from, to] = [coordinatesOf(fromNode), coordinatesOf(toNode)];
  if (!from || !to) return undefined;

  const direction = textOf(child(linear, "tpegDirection")) ?? "";
  const side = textOf(descendants(linear, "tpegDirectionRoad")[0]);
  const both =
    side === "both" ||
    direction === "bothWays" ||
    textOf(descendants(location, "directionRelativeOnLinearSection")[0]) === "both";
  const out: TpegStretch = { from, to, both };
  const compass = COMPASS[direction];
  if (compass !== undefined && !both) out.compassDeg = compass;
  if (side === "positive" || side === "negative") out.side = side;

  // both ends must be on the same road: a stretch over two roads can't be checked
  const [a, b] = [linkName(fromNode), linkName(toNode)];
  const road =
    textOf(child(descendants(location, "roadInformation")[0], "roadName")) ??
    (a === b ? a : undefined);
  if (road) out.road = road;

  const kmA = numberOf(descendants(fromNode, "kilometerPoint")[0]);
  const kmB = numberOf(descendants(toNode, "kilometerPoint")[0]);
  if (kmA !== undefined && kmB !== undefined && kmA !== kmB) {
    out.km = [kmA, kmB];
    out.lengthM = Math.abs(kmB - kmA) * 1000;
  }
  return out;
}
