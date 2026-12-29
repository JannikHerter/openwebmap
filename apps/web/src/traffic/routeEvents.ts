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
  snapToLine,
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

/** Where the route is on a closed road, in metres along the route. */
interface Stretch {
  start: number;
  end: number;
}

/** Stretches closer together than this are one. */
function joined(stretches: Stretch[]): Stretch[] {
  const out: Stretch[] = [];
  for (const s of stretches.toSorted((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && s.start <= last.end + SHARED_M) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/**
 * Where the route drives along a closed road (one of `closedRoads`), in its direction. Follows
 * the route, not the road: a route can use the same road there and back.
 */
export function drivenAlong(route: LngLat[], road: LngLat[]): Stretch[] {
  const near = snapWithin(road, SAME_ROAD_M);
  const needed = Math.min(SHARED_M, lineLength(road) / 2);
  const [w, s, e, n] = bboxOf(road);
  const out: Stretch[] = [];
  // where the route came onto the road, and how far it has driven since
  let from: number | undefined;
  let driven = 0;
  let passed = 0; // the route up to the piece looked at
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1] as LngLat;
    const b = route[i] as LngLat;
    const length = distanceM(a, b);
    if (
      Math.max(a[0], b[0]) < w - PAD ||
      Math.min(a[0], b[0]) > e + PAD ||
      Math.max(a[1], b[1]) < s - PAD ||
      Math.min(a[1], b[1]) > n + PAD
    ) {
      from = undefined;
      passed += length;
      continue;
    }
    const steps = Math.max(1, Math.ceil(length / 5));
    const step = length / steps;
    for (let k = 0; k <= steps; k++) {
      const at = near([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]);
      if (k > 0) driven += step;
      const along = at && from !== undefined ? at.alongM - from : undefined;
      if (along === undefined || Math.abs(along - driven) > driven * 0.2 + 1) {
        from = at?.alongM;
        driven = 0;
      } else if (driven > 0 && driven >= needed) {
        const end = passed + step * k;
        const last = out.at(-1);
        if (last && last.start >= end - driven - 1) last.end = end;
        else out.push({ start: end - driven, end });
      }
    }
    passed += length;
  }
  return out;
}

/** The stretches of the route on the closed roads, each in the road's direction, in order. */
export function closedStretches(route: LngLat[], closedRoads: readonly string[]): Stretch[] {
  return joined(closedRoads.flatMap((road) => drivenAlong(route, decodePolyline(road, 6))));
}

// (`kind`: a GeoJSON feature has its `closedRoads` in the properties, and isn't an event)
type OnRoad = Pick<TrafficEvent, "kind" | "geometry" | "closedRoads">;
/** Whether a stretch of the route (metres along it) counts. */
type During = (from: number, to: number) => boolean;

/**
 * An event's geometry in driving order if it lies on the route and holds for its direction,
 * else undefined. Where the traffic service names the closed road (`closedRoads`), the route has
 * to drive along it: each of its stretches has a direction, while the publisher's line is drawn
 * from whichever end (one line for a two-way road closed both ways) and as near to an open road
 * beside it. Without it the line decides: at least two of its points on the route, in driving
 * order, so a route that joins or leaves the road midway counts too. `during` gets where on the
 * route that is, and can turn it down.
 */
export function routeEventGeometry(route: LngLat[]) {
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
  const nearLine = (coords: LngLat[], during: During): boolean => {
    near ??= snapWithin(route, MAX_DISTANCE_M);
    if (coords.length === 1) {
      const snap = near(coords[0] as LngLat);
      return !!snap && during(snap.alongM, snap.alongM);
    }
    // Only the first and last points on the route determine the direction.
    for (let i = 0; i < coords.length - 1; i++) {
      const a = near(coords[i] as LngLat);
      if (!a) continue;
      if (
        !sameDirection(coords[i] as LngLat, coords[i + 1] as LngLat, a) &&
        !sameDirectionPastTurn(coords.slice(i), near)
      )
        return false;
      for (let j = coords.length - 1; j > i; j--) {
        const b = near(coords[j] as LngLat);
        if (b) return b.alongM > a.alongM && during(a.alongM, b.alongM);
      }
      return false;
    }
    return false;
  };
  return (
    { geometry, closedRoads }: OnRoad,
    during: During = () => true,
  ): TrafficEvent["geometry"] | undefined => {
    if (geometry.type === "Point" || !closedRoads?.length)
      return nearLine(
        geometry.type === "Point" ? [geometry.coordinates] : geometry.coordinates,
        during,
      )
        ? geometry
        : undefined;
    const road = closedRoads
      .map((r): LngLat[] => decodePolyline(r, 6))
      .find((r) => drivenAlong(route, r).some(({ start, end }) => during(start, end)));
    if (!road) return undefined;
    const [from, to] = [geometry.coordinates[0], geometry.coordinates.at(-1)].map(
      (end) => (end && snapToLine(road, end)?.alongM) ?? 0,
    ) as [number, number];
    return from <= to
      ? geometry
      : { type: "LineString", coordinates: geometry.coordinates.toReversed() };
  };
}

/** Whether an event lies on the route and holds for its direction (see `routeEventGeometry`). */
export function routeEventMatcher(route: LngLat[]) {
  const geometryOn = routeEventGeometry(route);
  return (event: OnRoad): boolean => !!geometryOn(event);
}

/** Through endIndex of the route shape, from departure to arrival (epoch ms). */
export interface PlannedLeg {
  endIndex: number;
  leave: number;
  arrive: number;
}

/** `routeEventGeometry` for a trip planned ahead: only what holds while it drives there.
 * Check a road used again after a stay on both passes. A summary has no turns, so estimate
 * passage by distance within each drive, never spreading a wait over the road. */
export function plannedEventGeometry(shape: LngLat[], legs: PlannedLeg[]) {
  const whole = routeEventGeometry(shape);
  let offset = 0;
  const checks = legs.map(({ endIndex, leave, arrive }, i) => {
    const points =
      legs.length === 1 ? shape : shape.slice(legs[i - 1]?.endIndex ?? 0, endIndex + 1);
    const length = lineLength(points);
    const begin = offset;
    offset += length;
    const at = (m: number) => leave + ((arrive - leave) * m) / (length || 1);
    const overlaps = (start: number, end: number, from: number, to: number) =>
      start <= at(Math.min(length, to)) && end >= at(Math.max(0, from));
    const geometryOn = routeEventGeometry(points);
    return {
      onLeg: (event: TrafficEvent, start: number, end: number) =>
        start <= arrive && end >= leave
          ? geometryOn(event, (from, to) => overlaps(start, end, from, to))
          : undefined,
      acrossStop: (start: number, end: number, from: number, to: number) =>
        from < begin + length && to > begin && overlaps(start, end, from - begin, to - begin),
    };
  });
  return (event: TrafficEvent): TrafficEvent["geometry"] | undefined => {
    if (event.kind !== "roadworks" && event.kind !== "closure") return undefined;
    // Same inclusive bounds and missing start rule as the traffic service's plannedAt.
    const start = Date.parse(event.startsAt ?? "");
    const end = Date.parse(event.endsAt ?? "");
    if (!Number.isFinite(start) && !event.active) return undefined;
    const from = Number.isFinite(start) ? start : -Infinity;
    const to = Number.isFinite(end) ? end : Infinity;
    for (const check of checks) {
      const geometry = check.onLeg(event, from, to);
      if (geometry) return geometry;
    }
    // A publisher may give just the ends, one on either side of a stop.
    return legs.length > 1 &&
      event.geometry.type === "LineString" &&
      event.geometry.coordinates.length === 2
      ? whole(event, (a, b) => checks.some((check) => check.acrossStop(from, to, a, b)))
      : undefined;
  };
}

/** Whether an event holds for a trip planned ahead (see `plannedEventGeometry`). */
export function plannedEventMatcher(shape: LngLat[], legs: PlannedLeg[]) {
  const geometryOn = plannedEventGeometry(shape, legs);
  return (event: TrafficEvent): boolean => !!geometryOn(event);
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
