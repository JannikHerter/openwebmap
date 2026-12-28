import type { TrafficEvent } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import {
  bboxOf,
  bearingDeg,
  cumulative,
  densify,
  distanceM,
  type LngLat,
  lineLength,
  pointAlong,
  type Snap,
  snapWithin,
} from "../lib/geo.ts";

const MAX_DISTANCE_M = 40;

/**
 * Where the route turns into a reported road, the road before the turn is as near to the line's
 * first point. This far along the line, only the road after it is.
 */
const PAST_TURN_M = 100;

/**
 * A route on a closed road has the same shape there, from the same road network. Other roads run
 * as near as 4 m to it (a slip road behind its barrier).
 */
const SAME_ROAD_M = 3;
/** On the closed road for this long, or for half of a shorter one: not where two roads fork. */
const SHARED_M = 50;
/** More than `SAME_ROAD_M`, in degrees. */
const PAD = 1e-4;

function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Whether the route drives along a closed road (`closedRoads`), in its direction. Follows the
 * route, not the road: a route can use the same road there and back.
 */
function drivesAlong(route: LngLat[], road: LngLat[]): boolean {
  const near = snapWithin(road, SAME_ROAD_M);
  const needed = Math.min(SHARED_M, lineLength(road) / 2);
  const [w, s, e, n] = bboxOf(road);
  // where the route came onto the road, and how far it has driven since
  let from: number | undefined;
  let driven = 0;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1] as LngLat;
    const b = route[i] as LngLat;
    if (
      Math.max(a[0], b[0]) < w - PAD ||
      Math.min(a[0], b[0]) > e + PAD ||
      Math.max(a[1], b[1]) < s - PAD ||
      Math.min(a[1], b[1]) > n + PAD
    ) {
      from = undefined;
      continue;
    }
    const steps = Math.max(1, Math.ceil(distanceM(a, b) / 5));
    const step = distanceM(a, b) / steps;
    for (let k = 0; k <= steps; k++) {
      const at = near([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]);
      if (k > 0) driven += step;
      const along = at && from !== undefined ? at.alongM - from : undefined;
      if (along === undefined || Math.abs(along - driven) > driven * 0.2 + 1) {
        from = at?.alongM;
        driven = 0;
      } else if (driven > 0 && driven >= needed) return true;
    }
  }
  return false;
}

/**
 * Whether an event lies on the route and points in the same direction. A closure the route
 * only partly uses (it joins or leaves the closed road midway) counts too: at least two of its
 * points on the route, in driving order. That alone can't tell the closed road from an open one
 * beside it, so where the traffic service names the road (`closedRoads`) the route has to drive
 * along it. That proves the direction too.
 */
export function routeEventMatcher(route: LngLat[]) {
  // Build once per batch, only if there are reports to check.
  let near: Near | undefined;
  const sameDirection = (from: LngLat, to: LngLat, { index }: Snap): boolean =>
    angleDiff(
      bearingDeg(from, to),
      bearingDeg(route[index] as LngLat, route[index + 1] as LngLat),
    ) < 60;
  const sameDirectionPastTurn = (line: LngLat[], near: Near): boolean => {
    const cum = cumulative(line);
    if ((cum[cum.length - 1] as number) < PAST_TURN_M) return false;
    const { point, index } = pointAlong(line, cum, PAST_TURN_M);
    const snap = near(point);
    return !!snap && sameDirection(line[index] as LngLat, line[index + 1] as LngLat, snap);
  };
  const nearLine = ({
    geometry,
    closedRoads,
  }: Pick<TrafficEvent, "geometry" | "closedRoads">): boolean => {
    near ??= snapWithin(route, MAX_DISTANCE_M);
    if (geometry.type === "Point") return !!near(geometry.coordinates);
    const coords = geometry.coordinates;
    if (coords.length === 1) return !!near(coords[0] as LngLat);
    // Only the first and last points on the route determine the direction.
    for (let i = 0; i < coords.length - 1; i++) {
      const a = near(coords[i] as LngLat);
      if (!a) continue;
      if (
        !closedRoads?.length &&
        !sameDirection(coords[i] as LngLat, coords[i + 1] as LngLat, a) &&
        !sameDirectionPastTurn(coords.slice(i), near)
      )
        return false;
      for (let j = coords.length - 1; j > i; j--) {
        const b = near(coords[j] as LngLat);
        if (b) return b.alongM > a.alongM;
      }
      return false;
    }
    return false;
  };
  // (`kind`: a GeoJSON feature has its `closedRoads` in the properties, and isn't an event)
  return (event: Pick<TrafficEvent, "kind" | "geometry" | "closedRoads">): boolean =>
    nearLine(event) &&
    (!event.closedRoads?.length ||
      event.closedRoads.some((road) => drivesAlong(route, decodePolyline(road, 6))));
}

type Near = ReturnType<typeof snapWithin>;

/** Same test as Android Router.hasAvoidedStretch. A ramp can run beside the closed road.
 * Look for a stretch clear of the drive, including between junctions when the feed gives
 * just the ends. Both comparisons must follow it in the same direction, which can be the
 * reverse of a two-way closure's one published line. */
function hasAvoidedStretch(event: TrafficEvent, baseline: Near, driven: Near, probe?: Near) {
  if (event.geometry.type !== "LineString") return false;
  const points = densify(event.geometry.coordinates, 20);
  const clear = points.map((p) => !driven(p));
  // Half the length clear of the drive, so a fork's first few metres don't qualify
  // and a short city block can still match between the two junctions.
  let clearLength = 0;
  for (const [i, p] of points.entries()) {
    const previous = points[i - 1];
    if (previous && clear[i - 1] && clear[i]) clearLength += distanceM(previous, p);
  }
  const needed = Math.max(16, Math.min(100, clearLength / 2));
  let start: { point: LngLat; along: number; probeAlong: number } | undefined;
  for (const [i, point] of points.entries()) {
    const snap = baseline(point);
    const other = probe ? probe(point) : snap;
    if (!clear[i] || !snap || !other) {
      start = undefined;
      continue;
    }
    if (start) {
      const distance = distanceM(start.point, point);
      if (distance < needed) continue;
      const a = (snap.alongM - start.along) / distance;
      const b = (other.alongM - start.probeAlong) / distance;
      if (
        Math.abs(a) >= 0.8 &&
        Math.abs(a) <= 1.2 &&
        Math.abs(b) >= 0.8 &&
        Math.abs(b) <= 1.2 &&
        a * b > 0
      )
        return true;
    }
    start = { point, along: snap.alongM, probeAlong: other.alongM };
  }
  return false;
}

/** A jam could also explain a different route. Only name closures that the drive
 * goes back through when we lift closures and keep live speeds. */
export async function avoidedClosures(
  events: TrafficEvent[],
  shape: LngLat[],
  usual: LngLat[],
  probe: () => Promise<LngLat[] | undefined>,
): Promise<TrafficEvent[]> {
  const closures = events.filter(
    (e) => e.active && e.blocking && e.kind === "closure" && !e.advisory,
  );
  if (!closures.length) return [];
  const baseline = snapWithin(usual, 8);
  const driven = snapWithin(shape, MAX_DISTANCE_M);
  const candidates = closures.filter((e) => hasAvoidedStretch(e, baseline, driven));
  if (!candidates.length) return [];
  const line = await probe();
  if (!line) return [];
  const unblocked = snapWithin(line, 8);
  return candidates
    .filter((e) => hasAvoidedStretch(e, baseline, driven, unblocked))
    .sort((a, b) => Number(!!a.rampOnly) - Number(!!b.rampOnly));
}
