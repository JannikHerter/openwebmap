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
  legs: {
    shape: string;
    summary?: { time?: number };
    maneuvers?: { length: number; time: number }[];
  }[];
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
  parallel = 1,
): Promise<void> {
  if (!trip.summary.has_highway) return;
  const legs = trip.legs.map((leg) => ({
    leg,
    parts: chunkShape(decodePolyline(leg.shape, 6)).map(({ points }) => ({
      points,
      edges: [] as Edge[],
    })),
  }));
  // Share a few requests across stops. When one leg already needs more, keep
  // the old one-leg-at-a-time batches so those requests don't jump the queue.
  const jobs = legs.map(({ parts }) => parts);
  const byLeg = jobs.some((leg) => leg.length > parallel);
  for (const batch of byLeg ? jobs : [jobs.flat()]) {
    const pending = batch.values();
    const width = byLeg ? batch.length : Math.min(parallel, batch.length);
    const match = async () => {
      for (const part of pending) {
        signal?.throwIfAborted();
        const { points } = part;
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
        if (edges.length && Math.abs(matched - km) <= Math.max(0.01, km * 0.01)) part.edges = edges;
        else {
          trip.speedIncomplete = true;
          part.edges = [{ length: km }];
        }
      }
    };
    await Promise.all(Array.from({ length: width }, match));
  }
  signal?.throwIfAborted();
  // Apply every delta in route order, regardless of which request completed first.
  for (const { leg, parts } of legs) {
    // Edge and maneuver lengths are in km. Use the midpoint to tolerate rounding at turns.
    let along = 0;
    let i = 0;
    let end = leg.maneuvers?.[0]?.length ?? 0;
    for (const edge of parts.flatMap((part) => part.edges)) {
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
      if (leg.summary?.time !== undefined) leg.summary.time += delta;
      trip.summary.time += delta;
    }
  }
}
