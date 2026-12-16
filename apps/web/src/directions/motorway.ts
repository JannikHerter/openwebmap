import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { lineLength } from "../lib/geo.ts";
import { chunkShape, post } from "./routeDetails.ts";

interface Edge {
  length: number;
  road_class?: string;
  use?: string;
  speed_limit?: number | string;
  speeds_non_faded?: { no_flow?: number; current_flow?: number };
}

export interface TimedTrip {
  speedIncomplete?: boolean;
  summary: { time: number; has_highway?: boolean };
  legs: { shape: string; maneuvers?: { length: number; time: number }[] }[];
}

/**
 * Valhalla's top_speed is a ceiling. For a personal cruising speed, replace only the
 * driving seconds on explicitly unrestricted motorway edges. Keep turns, ramps, unknown
 * limits and roads with measured traffic as routed. Work on the fresh response so the
 * summary, maneuvers, alternatives and baseline all use the same estimate.
 */
export async function adjustMotorwayTime(
  trip: TimedTrip,
  speed: number,
  live: boolean,
  signal?: AbortSignal,
): Promise<void> {
  if (!trip.summary.has_highway) return;
  for (const leg of trip.legs) {
    const parts = await Promise.all(
      chunkShape(decodePolyline(leg.shape, 6)).map(async ({ points }) => {
        const trace = await post<{ edges: Edge[] }>(
          "trace_attributes",
          {
            encoded_polyline: encodePolyline(points, 6),
            shape_match: "walk_or_snap",
            costing: "auto",
            ...(live && { date_time: { type: 0 } }),
            filters: {
              attributes: [
                "edge.length",
                "edge.road_class",
                "edge.use",
                "edge.speed_limit",
                "edge.speeds_non_faded",
              ],
              action: "include",
            },
          },
          signal,
        ).catch((err: unknown) => {
          if (signal?.aborted) throw err;
          return undefined;
        });
        // A broken match can return only the first stretch. Keep the router's time
        // there and advance by the requested distance so later chunks still line up.
        const km = lineLength(points) / 1000;
        const edges = trace?.edges ?? [];
        const matched = edges.reduce((sum, e) => sum + e.length, 0);
        if (edges.length && Math.abs(matched - km) <= Math.max(0.01, km * 0.01)) return edges;
        trip.speedIncomplete = true;
        return [{ length: km }];
      }),
    );
    // Edge and maneuver lengths are in km. Use the midpoint to tolerate rounding at turns.
    let along = 0;
    let i = 0;
    let end = leg.maneuvers?.[0]?.length ?? 0;
    for (const edge of parts.flat()) {
      along += edge.length;
      const normal = edge.speeds_non_faded?.no_flow;
      if (
        edge.road_class !== "motorway" ||
        edge.use !== "road" ||
        edge.speed_limit !== "unlimited" ||
        !normal ||
        (live && edge.speeds_non_faded?.current_flow !== undefined)
      )
        continue;
      while (leg.maneuvers?.[i + 1] && end < along - edge.length / 2) {
        i++;
        end += leg.maneuvers[i]?.length ?? 0;
      }
      const m = leg.maneuvers?.[i];
      // trace_route with directions_type=none (traffic comparison) has only the summary.
      const delta = Math.max(
        -(m?.time ?? trip.summary.time),
        edge.length * 3600 * (1 / speed - 1 / normal),
      );
      if (m) m.time += delta;
      trip.summary.time += delta;
    }
  }
}
