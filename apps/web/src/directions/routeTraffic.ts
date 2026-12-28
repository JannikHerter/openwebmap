import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import type { LngLat } from "../lib/geo.ts";
import { loadZones } from "../lib/zone.ts";
import { adjustMotorwayTime, type TimedTrip } from "./motorway.ts";
import { chunkShape, post } from "./trace.ts";
import {
  costingOptions,
  type RouteOptions,
  routeSpeed,
  valhallaDateTime,
} from "./travelOptions.ts";
import type { Route } from "./valhalla.ts";

/**
 * How busy each stretch of a car route is now, for colouring the route line: Valhalla's
 * live speed on each road (from the traffic service, `current_flow`) against its speed without
 * traffic (`no_flow`). Only roads with live data are coloured; the rest keeps the route colour.
 */

export type CongestionLevel = "moderate" | "slow" | "jam";

export interface CongestionSpan {
  level: CongestionLevel;
  coordinates: LngLat[];
}

/** Live speed as a share of the usual one → how busy (undefined: flowing normally). */
export function congestionLevel(
  currentKph: number,
  normalKph: number,
): CongestionLevel | undefined {
  if (!(normalKph > 0) || !(currentKph >= 0)) return undefined;
  const ratio = currentKph / normalKph;
  if (ratio >= 0.75) return undefined;
  if (ratio >= 0.5) return "moderate";
  if (ratio >= 0.25) return "slow";
  return "jam";
}

interface TraceEdge {
  begin_shape_index?: number;
  end_shape_index?: number;
  speeds_non_faded?: { current_flow?: number; no_flow?: number };
}

/** Busy stretches from trace_attributes edges and the shape they index into. */
export function congestionSpans(edges: TraceEdge[], shape: LngLat[]): CongestionSpan[] {
  const spans: Array<{ level: CongestionLevel; from: number; to: number }> = [];
  for (const e of edges) {
    const current = e.speeds_non_faded?.current_flow;
    const normal = e.speeds_non_faded?.no_flow;
    const from = e.begin_shape_index;
    const to = e.end_shape_index;
    if (current === undefined || normal === undefined || from === undefined || to === undefined)
      continue;
    const level = congestionLevel(current, normal);
    if (!level || to <= from) continue;
    const last = spans[spans.length - 1];
    if (last && last.level === level && last.to === from) last.to = to;
    else spans.push({ level, from, to });
  }
  return spans
    .map((s) => ({ level: s.level, coordinates: shape.slice(s.from, s.to + 1) }))
    .filter((s) => s.coordinates.length >= 2);
}

/** The busy stretches of a car route now (empty when nothing is known or it all flows). */
export async function fetchRouteTraffic(
  route: Pick<Route, "shape" | "costing">,
  signal?: AbortSignal,
): Promise<CongestionSpan[]> {
  const parts = await Promise.all(
    chunkShape(route.shape).map(async ({ points }) => {
      const data = await post<{ shape?: string; edges?: TraceEdge[] }>(
        "trace_attributes",
        {
          encoded_polyline: encodePolyline(points, 6),
          shape_match: "walk_or_snap",
          costing: route.costing,
          costing_options: {
            [route.costing]: { speed_types: ["freeflow", "constrained", "predicted", "current"] },
          },
          date_time: { type: 0 },
          filters: {
            attributes: [
              "shape",
              "edge.speeds_non_faded",
              "edge.begin_shape_index",
              "edge.end_shape_index",
            ],
            action: "include",
          },
        },
        signal,
      ).catch((err: unknown) => {
        if ((err as Error).name === "AbortError") throw err;
        return undefined;
      });
      // the indexes refer to the matched shape (map matching may add or drop points)
      const shape = data?.shape ? decodePolyline(data.shape, 6) : points;
      return data?.edges ? congestionSpans(data.edges, shape) : [];
    }),
  );
  return parts.flat();
}

/**
 * How long a car takes now for the given shape (the rest of the route being driven), with
 * the traffic of now: Valhalla's trace_route with live speeds, per 150 km. Undefined if a
 * piece can't be timed.
 *
 * Valhalla weighs live speeds less the later a road is reached (fully now, not at all after
 * an hour), as it does for the route this time is compared with. So each piece departs when
 * the car gets there, not now: a jam 200 km ahead must not count in full here when the
 * other route gives it no weight. The pieces are timed one after the other for that.
 *
 * With `live` false: how long it takes without live traffic.
 */
export async function fetchLiveTimeS(
  shape: LngLat[],
  costing: string,
  options: RouteOptions,
  stops: number[],
  signal?: AbortSignal,
  now = Date.now(),
  live = true,
  /** Seconds spent at each of `stops`: the pieces after it depart that much later. */
  waitsS: number[] = [],
): Promise<number | undefined> {
  // A turnaround matched across a stop can leave only the first leg in trip.summary.
  const chunks = chunkShape(shape, undefined, stops);
  if (!chunks.length) return undefined;
  let total = 0;
  for (const { start, points } of chunks) {
    const waited = stops.reduce((sum, at, i) => (at <= start ? sum + (waitsS[i] ?? 0) : sum), 0);
    const data = await post<{
      trip?: TimedTrip;
      alternates?: unknown[];
    }>(
      "trace_route",
      {
        encoded_polyline: encodePolyline(points, 6),
        shape_match: "walk_or_snap",
        costing,
        costing_options: costingOptions("auto", options, live),
        date_time: await departure(now, total + waited, points[0] as LngLat),
        directions_type: "none",
      },
      signal,
    );
    // A split trace puts the rest in alternates. Never compare a partial time.
    if (data?.alternates?.length) return undefined;
    const speed = routeSpeed("auto", options);
    if (speed && data?.trip) await adjustMotorwayTime(data.trip, speed, live, signal);
    if (data?.trip?.speedIncomplete) return undefined;
    const time = data?.trip?.summary?.time;
    if (typeof time !== "number") return undefined;
    total += time;
  }
  return total;
}

/**
 * Valhalla's `date_time` for a piece that begins at `from`, reached `afterS` from now, on the
 * clock there. Valhalla takes whole minutes;
 * within the first one "now" is exact. Exported for tests.
 */
export async function departure(now: number, afterS: number, from: LngLat) {
  if (afterS < 30) return { type: 0 };
  const at = Math.round((now + afterS * 1000) / 60_000) * 60_000;
  const zoneAt = await loadZones([from]);
  return { type: 1, value: valhallaDateTime(at, zoneAt(from)) };
}
