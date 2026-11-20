import { cumulative, distanceM, encodePolyline6, type LngLat } from "../lib/geo.ts";
import { locale } from "../lib/i18n.ts";
import type { Route } from "./valhalla.ts";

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
}

export interface Lane {
  /** e.g. ["left"], ["straight", "right"], ["slight right"] */
  indications: string[];
  /** Whether this lane can be used for the maneuver. */
  valid: boolean;
  /** The indication that applies when the lane is valid. */
  validIndication?: string;
}

export interface RouteDetails {
  speedLimits: SpeedLimitSpan[];
  /** Lanes before a maneuver, by maneuver index (only where some lanes are wrong). */
  lanes: Map<number, Lane[]>;
}

/** trace_* requests are limited to 200 km (service_limits.trace); stay well below. */
const CHUNK_M = 150_000;

/** Splits a shape into pieces of at most CHUNK_M (sharing their end/start vertex). */
export function chunkShape(
  shape: LngLat[],
  maxM = CHUNK_M,
): Array<{ start: number; points: LngLat[] }> {
  const cum = cumulative(shape);
  const chunks: Array<{ start: number; points: LngLat[] }> = [];
  let start = 0;
  while (start < shape.length - 1) {
    let end = start + 1;
    const limit = (cum[start] ?? 0) + maxM;
    while (end < shape.length - 1 && (cum[end + 1] ?? 0) <= limit) end++;
    chunks.push({ start, points: shape.slice(start, end + 1) });
    start = end;
  }
  return chunks;
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T | undefined> {
  const res = await fetch(`/api/route/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) return undefined;
  return (await res.json()) as T;
}

interface TraceAttributes {
  shape?: string;
  edges?: Array<{
    speed_limit?: number | string;
    begin_shape_index?: number;
    end_shape_index?: number;
    length?: number;
  }>;
}

/** Converts trace_attributes edges into speed-limit spans (metres along the chunk). */
export function speedLimitSpans(edges: NonNullable<TraceAttributes["edges"]>, offsetM: number) {
  const spans: SpeedLimitSpan[] = [];
  let along = offsetM;
  for (const e of edges) {
    const len = (e.length ?? 0) * 1000;
    const raw = e.speed_limit;
    const limit =
      raw === "unlimited"
        ? "none"
        : typeof raw === "number" && raw > 0 && raw < 200
          ? raw
          : undefined;
    if (limit !== undefined) {
      const last = spans[spans.length - 1];
      // merge consecutive edges with the same limit
      if (last && last.limit === limit && Math.abs(last.toM - along) < 1) last.toM = along + len;
      else spans.push({ fromM: along, toM: along + len, limit });
    }
    along += len;
  }
  return spans;
}

async function speedLimitsOf(route: Route, signal?: AbortSignal): Promise<SpeedLimitSpan[]> {
  const cum = cumulative(route.shape);
  const parts = await Promise.all(
    chunkShape(route.shape).map(async ({ start, points }) => {
      const data = await post<TraceAttributes>(
        "trace_attributes",
        {
          encoded_polyline: encodePolyline6(points),
          shape_match: "edge_walk",
          costing: route.costing,
          filters: { attributes: ["edge.speed_limit", "edge.length"], action: "include" },
        },
        signal,
      ).catch(() => undefined);
      return data?.edges ? speedLimitSpans(data.edges, cum[start] ?? 0) : [];
    }),
  );
  return parts.flat();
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
async function lanesOf(route: Route, signal?: AbortSignal): Promise<Map<number, Lane[]>> {
  const lanes = new Map<number, Lane[]>();
  const results = await Promise.all(
    chunkShape(route.shape).map(({ points }) =>
      post<OsrmTrace>(
        "trace_route",
        {
          encoded_polyline: encodePolyline6(points),
          shape_match: "edge_walk",
          costing: route.costing,
          format: "osrm",
          directions_options: { language: locale },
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
    if (hit) lanes.set(i, hit.lanes);
  });
  return lanes;
}

export async function fetchRouteDetails(route: Route, signal?: AbortSignal): Promise<RouteDetails> {
  const [speedLimits, lanes] = await Promise.all([
    speedLimitsOf(route, signal).catch(() => []),
    lanesOf(route, signal).catch(() => new Map<number, Lane[]>()),
  ]);
  return { speedLimits, lanes };
}

/** Speed limit at a position (metres along the route). */
export function speedLimitAt(
  spans: SpeedLimitSpan[],
  alongM: number,
): SpeedLimitSpan["limit"] | undefined {
  // spans are sorted; linear scan is fine for a few hundred spans per route
  return spans.find((s) => alongM >= s.fromM && alongM < s.toM)?.limit;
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
      return "uturn-left";
    default:
      return "arrow-straight";
  }
}
