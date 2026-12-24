import type { TrafficEvent } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { bearingDeg, densify, distanceM, type LngLat, lineLength, snapWithin } from "../lib/geo.ts";

const MAX_DISTANCE_M = 40;

/**
 * A route on a closed road has the same shape there, from the same road network. Other roads run
 * as near as 4 m to it (a slip road behind its barrier).
 */
const SAME_ROAD_M = 3;
/** On the closed road for this long, or for half of a shorter one: not where two roads fork. */
const SHARED_M = 50;

function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Whether the route drives along a closed road (`closedRoads`), in its direction. */
function drivesAlong(road: LngLat[], near: Near): boolean {
  const points = densify(road, 20);
  const needed = Math.min(SHARED_M, lineLength(road) / 2);
  let shared = 0;
  let last: { point: LngLat; alongM: number } | undefined;
  for (const point of points) {
    const snap = near(point);
    const step = last ? distanceM(last.point, point) : 0;
    const driven = snap && last ? snap.alongM - last.alongM : 0;
    shared = snap && last && driven > step * 0.8 && driven < step * 1.2 + 1 ? shared + step : 0;
    if (shared > 0 && shared >= needed) return true;
    last = snap && { point, alongM: snap.alongM };
  }
  return false;
}

/**
 * Whether an event lies on the route and points in the same direction. A closure the route
 * only partly uses (it joins or leaves the closed road midway) counts too: at least two of its
 * points on the route, in driving order. That alone can't tell the closed road from an open one
 * beside it, so where the traffic service names the road (`closedRoads`) the route has to drive
 * along it.
 */
export function routeEventMatcher(route: LngLat[]) {
  // Build once per batch, only if there are reports to check.
  let near: Near | undefined;
  let onRoad: Near | undefined;
  const nearLine = ({ geometry }: Pick<TrafficEvent, "geometry">): boolean => {
    near ??= snapWithin(route, MAX_DISTANCE_M);
    if (geometry.type === "Point") return !!near(geometry.coordinates);
    const coords = geometry.coordinates;
    if (coords.length === 1) return !!near(coords[0] as LngLat);
    // Only the first and last points on the route determine the direction.
    for (let i = 0; i < coords.length - 1; i++) {
      const a = near(coords[i] as LngLat);
      if (!a) continue;
      const eventBearing = bearingDeg(coords[i] as LngLat, coords[i + 1] as LngLat);
      const routeBearing = bearingDeg(route[a.index] as LngLat, route[a.index + 1] as LngLat);
      if (angleDiff(eventBearing, routeBearing) >= 60) return false;
      for (let j = coords.length - 1; j > i; j--) {
        const b = near(coords[j] as LngLat);
        if (b) return b.alongM > a.alongM;
      }
      return false;
    }
    return false;
  };
  return (event: Pick<TrafficEvent, "geometry" | "closedRoads">): boolean => {
    if (!nearLine(event)) return false;
    if (!event.closedRoads?.length) return true;
    onRoad ??= snapWithin(route, SAME_ROAD_M);
    for (const road of event.closedRoads)
      if (drivesAlong(decodePolyline(road, 6), onRoad)) return true;
    return false;
  };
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
