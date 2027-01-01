import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { cumulative, distanceM, type LngLat, pointAlong } from "../lib/geo.ts";
import { speechLocale } from "../lib/i18n.ts";
import { signsInMph, toMph } from "../lib/roadRules.ts";
import type { Height } from "./evUse.ts";
import { chunkShape, post } from "./trace.ts";
import { type Maneuver, mphAt, type Route } from "./valhalla.ts";

/**
 * Details for turn-by-turn navigation that Valhalla's native route response doesn't carry:
 * speed limits along the route (trace_attributes) and lane guidance (trace_route in OSRM
 * format, which has `intersections[].lanes`). Both are requested for the *exact* route shape
 * (edge walk), so they also work for alternatives and after rerouting.
 */

/** Speed limit on a stretch of the route, in metres along it. */
export interface SpeedLimitSpan {
  fromM: number;
  toM: number;
  /** km/h, or "none" (no limit, e.g. parts of German motorways). */
  limit: number | "none";
  /** Unit of the sign when the trace identifies it, otherwise use the route. */
  mph?: boolean;
}

export interface Lane {
  /** e.g. ["left"], ["straight", "right"], ["slight right"] */
  indications: string[];
  /** Whether this lane can be used for the maneuver. */
  valid: boolean;
  /** The indication that applies when the lane is valid. */
  validIndication?: string;
  /** Where people drive on the left: a U-turn goes to the right. */
  driveOnLeft?: boolean;
}

/** One tunnel edge on the matched route. A tunnel can cross several edges or chunks. */
export interface TunnelEdge {
  fromM: number;
  toM: number;
  kph?: number;
}

export interface RouteDetails {
  tunnels: TunnelEdge[];
  speedLimits: SpeedLimitSpan[];
  streets: Street[];
  /** Lanes before a maneuver, by maneuver index (only where some lanes are wrong). */
  lanes: Map<number, Lane[]>;
}

/** Roadside details on a matched stretch of the route. Only one-way roads have
 * unambiguous lane positions relative to a single centreline. */
export interface Street {
  roadClass: string;
  fromM: number;
  toM: number;
  lanes: number;
  signal: boolean;
  /** The number on the sign where the limit changes (mph where signs say that). */
  limit?: number;
}

/** Intermediate stops, relative to the first vertex of the shape we are tracing. */
export function stopShapeIndices(
  maneuvers: Pick<Maneuver, "stop" | "beginShapeIndex">[],
  fromIndex = 0,
): number[] {
  return maneuvers.flatMap((m) =>
    m.stop !== undefined && m.beginShapeIndex > fromIndex ? [m.beginShapeIndex - fromIndex] : [],
  );
}

interface TraceAttributes {
  shape?: string;
  admins?: { country_code?: string }[];
  edges?: Array<{
    end_node?: { admin_index?: number };
    speed_limit?: number | string;
    tunnel?: boolean;
    begin_shape_index?: number;
    end_shape_index?: number;
    lane_count?: number;
    road_class?: string;
    use?: string;
    traversability?: string;
    internal_intersection?: boolean;
    roundabout?: boolean;
    traffic_signal?: boolean;
    length?: number;
  }>;
}

type Edges = NonNullable<TraceAttributes["edges"]>;

/**
 * An admin crossing is an entire edge. Either end can be the one where the signs
 * change. Use the side whose limit continues over the crossing. If neither side
 * or both match, leave the sign out. Without node countries, fall back to the route.
 */
function signUnits(edges: Edges, admins: NonNullable<TraceAttributes["admins"]>) {
  const units = admins.map(({ country_code: code }) =>
    code ? signsInMph(code.toLowerCase()) : undefined,
  );
  const atEnd = (i: number) => units[edges[i]?.end_node?.admin_index ?? -1];
  return edges.map(({ speed_limit }, i) => {
    const before = atEnd(i - 1);
    const after = atEnd(i);
    if (before === undefined || after === undefined) return undefined;
    if (before === after) return before;
    const sameBefore = speed_limit === edges[i - 1]?.speed_limit;
    const sameAfter = speed_limit === edges[i + 1]?.speed_limit;
    return sameBefore === sameAfter ? null : sameBefore ? before : after;
  });
}

function isNumericLimit(value: number | string | undefined): value is number {
  return typeof value === "number" && value > 0 && value < 200;
}

/** Converts trace_attributes edges into speed-limit spans (metres along the chunk). */
export function speedLimitSpans(
  edges: Edges,
  offsetM: number,
  units?: (boolean | null | undefined)[],
) {
  const spans: SpeedLimitSpan[] = [];
  let along = offsetM;
  for (const [i, e] of edges.entries()) {
    const mph = units?.[i];
    const len = (e.length ?? 0) * 1000;
    const raw = e.speed_limit;
    const limit = raw === "unlimited" ? "none" : isNumericLimit(raw) ? raw : undefined;
    if (limit !== undefined && mph !== null) {
      const last = spans[spans.length - 1];
      // merge consecutive edges with the same limit
      if (last && last.limit === limit && last.mph === mph && Math.abs(last.toM - along) < 1)
        last.toM = along + len;
      else spans.push({ fromM: along, toM: along + len, limit, ...(mph !== undefined && { mph }) });
    }
    along += len;
  }
  return spans;
}

type RouteTrace = Pick<Route, "shape" | "costing" | "maneuvers" | "mph">;

/** Edge indices refer to the returned line. Valhalla may repeat a stop or
 * drop points we added on straights. Reject a match onto a different road. */
export function traceDistances(points: LngLat[], matched: LngLat[]) {
  const route = cumulative(points);
  const distances = cumulative(matched);
  let index = 0;
  for (const [i, p] of matched.entries()) {
    const here = pointAlong(points, route, distances[i] as number, index);
    if (distanceM(p, here.point) > 2) return;
    index = here.index;
  }
  return distances;
}

type RoadDetails = Pick<RouteDetails, "speedLimits" | "streets" | "tunnels">;

async function roadDetailsOf(
  route: RouteTrace,
  signal?: AbortSignal,
  onLimits?: (limits: SpeedLimitSpan[], tunnels: TunnelEdge[]) => void,
): Promise<RoadDetails> {
  const cum = cumulative(route.shape);
  const mixed =
    route.mph && route.mph.reduce((n, [from, to]) => n + to - from, 0) < route.shape.length - 1;
  // Start all lookups together. Read them in route order: matched edges can extend
  // into the next piece, and speedLimitAt takes the first span in an overlap.
  const chunks = chunkShape(route.shape, undefined, stopShapeIndices(route.maneuvers));
  const parts = chunks.map(async ({ start, points }): Promise<RoadDetails> => {
    const encoded = encodePolyline(points, 6);
    const data = await post<TraceAttributes>(
      "trace_attributes",
      {
        encoded_polyline: encoded,
        shape_match: "walk_or_snap",
        costing: route.costing,
        filters: {
          attributes: [
            "edge.speed_limit",
            "edge.tunnel",
            ...(mixed ? ["node.admin_index", "admin.country_code"] : []),
            "edge.length",
            "edge.traffic_signal",
            "edge.lane_count",
            "edge.road_class",
            "edge.use",
            "edge.traversability",
            "edge.internal_intersection",
            "edge.roundabout",
            "edge.begin_shape_index",
            "edge.end_shape_index",
            "shape",
          ],
          action: "include",
        },
      },
      signal,
    ).catch(() => undefined);
    const offset = cum[start] ?? 0;
    const streets: Street[] = [];
    const tunnels: TunnelEdge[] = [];
    const edges = data?.edges ?? [];
    const units = data?.admins && signUnits(edges, data.admins);
    const distances =
      data?.shape === encoded
        ? cumulative(points)
        : data?.shape && traceDistances(points, decodePolyline(data.shape, 6));
    if (distances) {
      let previous: number | string | undefined;
      for (const [i, e] of edges.entries()) {
        const from = distances[e.begin_shape_index ?? -1];
        const to = distances[e.end_shape_index ?? -1];
        if (from === undefined || to === undefined || to <= from) continue;
        if (e.tunnel === true) {
          const kph = e.speed_limit;
          tunnels.push({
            fromM: offset + from,
            toM: offset + to,
            ...(typeof kph === "number" && kph > 0 && kph < 200 && { kph }),
          });
        }
        const lanes =
          e.traversability === "forward" && !e.internal_intersection && !e.roundabout
            ? (e.lane_count ?? 0)
            : 0;
        const limit =
          units?.[i] !== null &&
          previous !== undefined &&
          previous !== e.speed_limit &&
          isNumericLimit(e.speed_limit)
            ? e.speed_limit
            : undefined;
        previous = e.speed_limit;
        const mph =
          units?.[i] ??
          (limit &&
            route.mph &&
            mphAt(route.mph, pointAlong(route.shape, cum, offset + to + 1).index));
        if (lanes >= 2 || e.traffic_signal || limit)
          streets.push({
            roadClass:
              e.use === "ramp" || e.use === "turn_channel" ? "link" : (e.road_class ?? "minor"),
            fromM: offset + from,
            toM: offset + to,
            lanes,
            signal: !!e.traffic_signal,
            ...(limit && { limit: mph ? toMph(limit) : limit }),
          });
      }
    }
    return { speedLimits: speedLimitSpans(edges, offset, units), streets, tunnels };
  });
  let limits: SpeedLimitSpan[] = [];
  let tunnels: TunnelEdge[] = [];
  const streets: Street[] = [];
  for (const part of parts) {
    const piece = await part;
    streets.push(...piece.streets);
    if (!piece.speedLimits.length && !piece.tunnels.length) continue;
    tunnels = tunnels.concat(piece.tunnels);
    limits = limits.concat(piece.speedLimits);
    if (!signal?.aborted) onLimits?.(limits, tunnels);
  }
  return { speedLimits: limits, streets, tunnels };
}

interface OsrmTrace {
  matchings?: Array<{
    legs: Array<{
      steps: Array<{
        intersections: Array<{
          location: [number, number];
          lanes?: Array<{ indications: string[]; valid: boolean; valid_indication?: string }>;
        }>;
      }>;
    }>;
  }>;
}

/** Lanes at maneuver points: OSRM step i's first intersection holds the lanes for its turn. */
async function lanesOf(route: RouteTrace, signal?: AbortSignal): Promise<Map<number, Lane[]>> {
  const lanes = new Map<number, Lane[]>();
  const results = await Promise.all(
    chunkShape(route.shape, undefined, stopShapeIndices(route.maneuvers)).map(({ points }) =>
      post<OsrmTrace>(
        "trace_route",
        {
          encoded_polyline: encodePolyline(points, 6),
          shape_match: "walk_or_snap",
          costing: route.costing,
          format: "osrm",
          directions_options: { language: speechLocale },
        },
        signal,
      ).catch(() => undefined),
    ),
  );
  const atManeuvers: Array<{ location: LngLat; lanes: Lane[] }> = [];
  for (const data of results) {
    for (const matching of data?.matchings ?? []) {
      for (const leg of matching.legs) {
        for (const step of leg.steps) {
          const first = step.intersections[0];
          if (!first?.lanes?.length || first.lanes.every((l) => l.valid)) continue;
          atManeuvers.push({
            location: first.location,
            lanes: first.lanes.map((l) => ({
              indications: l.indications,
              valid: l.valid,
              ...(l.valid_indication ? { validIndication: l.valid_indication } : {}),
            })),
          });
        }
      }
    }
  }
  // match by position: chunked/multi-leg traces don't line up 1:1 with our maneuvers
  route.maneuvers.forEach((m, i) => {
    const point = route.shape[m.beginShapeIndex];
    if (!point) return;
    const hit = atManeuvers.find((a) => distanceM(a.location, point) < 15);
    if (hit)
      lanes.set(i, m.driveOnLeft ? hit.lanes.map((l) => ({ ...l, driveOnLeft: true })) : hit.lanes);
  });
  return lanes;
}

export async function fetchRouteDetails(
  route: RouteTrace,
  signal?: AbortSignal,
  /** Each known prefix, while further pieces or the lanes may still be on their way. */
  onLimits?: (limits: SpeedLimitSpan[], tunnels: TunnelEdge[]) => void,
): Promise<RouteDetails> {
  const [roads, lanes] = await Promise.all([
    roadDetailsOf(route, signal, onLimits).catch(() => ({
      speedLimits: [],
      streets: [],
      tunnels: [],
    })),
    lanesOf(route, signal).catch(() => new Map<number, Lane[]>()),
  ]);
  return { ...roads, lanes };
}

/** Speed limit at a position (metres along the route). */
export function speedLimitAt(spans: SpeedLimitSpan[], alongM: number): SpeedLimitSpan | undefined {
  // spans are sorted; linear scan is fine for a few hundred spans per route
  return spans.find((s) => alongM >= s.fromM && alongM < s.toM);
}

/** Icon name (see ui/Icon.tsx) for a lane arrow. */
export function laneIcon(lane: Lane): string {
  const indication = (lane.valid && lane.validIndication) || lane.indications[0] || "straight";
  switch (indication) {
    case "left":
      return "arrow-left";
    case "right":
      return "arrow-right";
    case "slight left":
      return "arrow-slight-left";
    case "slight right":
      return "arrow-slight-right";
    case "sharp left":
      return "arrow-sharp-left";
    case "sharp right":
      return "arrow-sharp-right";
    case "uturn":
      return lane.driveOnLeft ? "uturn-right" : "uturn-left";
    default:
      return "arrow-straight";
  }
}

/** Share of the route per category, in metres (for the surface / road-type bars). */
export type Breakdown = Array<{ key: string; meters: number }>;

export interface RoadBreakdown {
  surface: Breakdown;
  roads: Breakdown;
  /** On foot: metres per SAC hiking grade (`SAC_KEYS`). */
  difficulty: Breakdown;
  /** The hardest SAC grade on the way: 0 none, 1 = T1 … 6 = T6. */
  hardestSac: number;
  /** Traffic lights on the way, in metres along the route. */
  signals: number[];
  /** Height of the road on the way (cars; for the use of an electric one). */
  heights: Height[];
}

interface EdgeKinds {
  surface?: string;
  /** OSM `sac_scale` of a path: 0 none, 1 = T1 hiking … 6 = T6 difficult alpine hiking. */
  sac_scale?: number;
  road_class?: string;
  use?: string;
  cycle_lane?: string;
  length?: number;
  /** A traffic light at the end of the edge, in the direction of travel. */
  traffic_signal?: boolean;
  end_node?: { traffic_signal?: boolean };
  /** Metres above the sea; in a tunnel those of the mountain over it. */
  mean_elevation?: number | null;
  tunnel?: boolean;
}

/** The height in the middle of each edge (from `offsetM`), but not in tunnels. */
export function heightsOf(edges: EdgeKinds[], offsetM: number): Height[] {
  let along = offsetM;
  return edges.flatMap(({ length = 0, mean_elevation: heightM, tunnel }) => {
    const alongM = along + length * 500;
    along += length * 1000;
    return tunnel || typeof heightM !== "number" ? [] : [{ alongM, heightM }];
  });
}

/** Signals this close together are one junction (e.g. both halves of a dual carriageway). */
const SAME_JUNCTION_M = 30;

/**
 * Where the route meets a traffic light, in metres along it (from `offsetM`). Valhalla marks
 * the edge that ends at a light in the direction of travel (`edge.traffic_signal`; OSM
 * `highway=traffic_signals`, also with `traffic_signals:direction`); the node flag is
 * rarely set, but read too.
 */
export function signalPositions(edges: EdgeKinds[], offsetM: number): number[] {
  const out: number[] = [];
  let along = offsetM;
  for (const e of edges) {
    along += (e.length ?? 0) * 1000;
    if (!e.traffic_signal && !e.end_node?.traffic_signal) continue;
    const last = out.at(-1);
    if (last !== undefined && along - last < SAME_JUNCTION_M) continue;
    out.push(along);
  }
  return out;
}

export const SURFACE_KEYS = ["paved", "compacted", "unpaved", "unknown"] as const;
export const ROAD_KEYS_BIKE = ["cycleway", "quiet", "main", "path"] as const;
export const ROAD_KEYS_CAR = ["motorway", "main", "local"] as const;
/** Parts of a hike by SAC grade: none (roads, plain paths), T1, T2, T3 or harder (4 series). */
export const SAC_KEYS = ["sac0", "sac1", "sac2", "sac3"] as const;

/** An edge's part of a hike's difficulty bar. */
export function sacPart(e: { sac_scale?: number }): (typeof SAC_KEYS)[number] {
  return SAC_KEYS[Math.min(3, Math.max(0, e.sac_scale ?? 0))] ?? "sac0";
}

/** The hardest SAC grade along the edges: 0 none, 1 = T1 … 6 = T6. */
export function hardestSac(edges: Array<{ sac_scale?: number }>): number {
  return edges.reduce((hardest, e) => Math.max(hardest, e.sac_scale ?? 0), 0);
}

/** Valhalla surface → paved / compacted (gravel, fine) / unpaved (dirt, path) / unknown. */
export function surfaceClass(surface: string | undefined): (typeof SURFACE_KEYS)[number] {
  switch (surface) {
    case "paved_smooth":
    case "paved":
    case "paved_rough":
      return "paved";
    case "compacted":
    case "gravel":
      return "compacted";
    case "dirt":
    case "path":
    case "impassable":
      return "unpaved";
    default:
      return "unknown";
  }
}

/** What kind of way an edge is, from a cyclist's/walker's or a driver's point of view. */
export function roadClass(e: EdgeKinds, motorised: boolean): string {
  if (motorised) {
    if (e.road_class === "motorway" || e.road_class === "trunk") return "motorway";
    if (e.road_class === "primary" || e.road_class === "secondary") return "main";
    return "local";
  }
  const paved = surfaceClass(e.surface) === "paved";
  // paths/tracks: asphalt ones (e.g. the Vennbahn, mapped as highway=path) are cycle paths,
  // unpaved ones are trails
  if (e.use === "track" || e.use === "path" || e.use === "mountain_bike" || e.use === "steps")
    return paved && e.use !== "steps" ? "cycleway" : "path";
  if (
    e.use === "cycleway" ||
    e.cycle_lane === "dedicated" ||
    e.cycle_lane === "separated" ||
    e.use === "footway" ||
    e.use === "pedestrian"
  )
    return "cycleway";
  if (["primary", "secondary", "trunk", "motorway"].includes(e.road_class ?? "")) return "main";
  return "quiet";
}

export function breakdownOf(
  edges: EdgeKinds[],
  classify: (e: EdgeKinds) => string,
  keys: readonly string[],
): Breakdown {
  const meters = new Map<string, number>(keys.map((k) => [k, 0]));
  for (const e of edges) {
    const key = classify(e);
    meters.set(key, (meters.get(key) ?? 0) + (e.length ?? 0) * 1000);
  }
  return keys.map((key) => ({ key, meters: meters.get(key) ?? 0 }));
}

/** Surface and road types along a route (trace_attributes over the exact shape). */
export async function fetchRoadBreakdown(
  route: RouteTrace,
  signal?: AbortSignal,
  /** A hike's SAC limit: matched with it, so the edges are the ones the route took. */
  hikeDifficulty?: number,
): Promise<RoadBreakdown | undefined> {
  const cum = cumulative(route.shape);
  // leg by leg: a hike up and back down matched as one line went astray at the turnaround
  // (4 m of T4 on a T3 hike)
  const stops = stopShapeIndices(route.maneuvers);
  const chunks = chunkShape(route.shape, undefined, stops);
  const motorised = route.costing !== "bicycle" && route.costing !== "pedestrian";
  const parts = await Promise.all(
    chunks.map(({ points }) =>
      post<{ edges?: EdgeKinds[] }>(
        "trace_attributes",
        {
          encoded_polyline: encodePolyline(points, 6),
          shape_match: "walk_or_snap",
          costing: route.costing,
          ...(hikeDifficulty !== undefined
            ? { costing_options: { pedestrian: { max_hiking_difficulty: hikeDifficulty } } }
            : {}),
          filters: {
            attributes: [
              "edge.surface",
              "edge.sac_scale",
              "edge.road_class",
              "edge.use",
              "edge.cycle_lane",
              "edge.length",
              "edge.traffic_signal",
              "node.traffic_signal",
              ...(motorised ? ["edge.mean_elevation", "edge.tunnel"] : []),
            ],
            action: "include",
          },
        },
        signal,
      ),
    ),
  );
  if (parts.some((p) => !p?.edges)) return undefined;
  const edges = parts.flatMap((p) => p?.edges ?? []);
  const pieces = parts.map((p, i) => ({
    edges: p?.edges ?? [],
    offsetM: cum[chunks[i]?.start ?? 0] ?? 0,
  }));
  return {
    signals: pieces.flatMap((p) => signalPositions(p.edges, p.offsetM)),
    heights: pieces.flatMap((p) => heightsOf(p.edges, p.offsetM)),
    surface: breakdownOf(edges, (e) => surfaceClass(e.surface), SURFACE_KEYS),
    difficulty: breakdownOf(edges, sacPart, SAC_KEYS),
    hardestSac: hardestSac(edges),
    roads: breakdownOf(
      edges,
      (e) => roadClass(e, motorised),
      motorised ? ROAD_KEYS_CAR : ROAD_KEYS_BIKE,
    ),
  };
}
