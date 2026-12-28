import { cumulative, densify, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";

/**
 * What asking the router along a route's shape (`trace_*`) needs, and when a stop counts as
 * missed. Apart from routeDetails.ts: finding a route needs only this, and is part of the app's
 * first download (docs/development.md#performance-budgets).
 */

/** trace_* requests are limited to 200 km (service_limits.trace); stay well below. */
const CHUNK_M = 150_000;

/**
 * Valhalla's map matching breaks a trace where two points are more than 2 km apart
 * (meili.breakage_distance, which the gateway lets no app change): it answers the first part as the
 * trip and the rest as "alternates", so a long straight motorway with few vertices went
 * missing from times, speed limits and colours. Pieces get points at most this far apart.
 */
export const MAX_GAP_M = 1_000;

/**
 * Splits a shape into pieces of at most CHUNK_M (sharing their end/start vertex), for the
 * trace_* requests. `start` is the index of a piece's first point in `shape`; its `points` have
 * points added where the shape's are more than MAX_GAP_M apart (on the line, so the length
 * stays the same). Keep the cumulative distances of the original shape to position each piece.
 */
export function chunkShape(
  shape: LngLat[],
  maxM = CHUNK_M,
  /** Shape indices a chunk must end at (the stops: a turnaround matched as one confuses the match). */
  breaks: number[] = [],
) {
  const cum = cumulative(shape);
  const chunks: Array<{ start: number; points: LngLat[] }> = [];
  let start = 0;
  while (start < shape.length - 1) {
    let end = start + 1;
    const limit = (cum[start] ?? 0) + maxM;
    const stop = Math.min(...breaks.filter((b) => b > start), shape.length - 1);
    while (end < stop && (cum[end + 1] ?? 0) <= limit) end++;
    chunks.push({ start, points: densify(shape.slice(start, end + 1), MAX_GAP_M) });
    start = end;
  }
  return { cum, chunks };
}

/** Valhalla's "exact route match failed" (edge walk) error. */
const EDGE_WALK_FAILED = 443;

export async function post<T>(
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T | undefined> {
  const send = (payload: Record<string, unknown>) =>
    fetch(`/api/route/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: withTimeout(signal),
    });
  let res = await send(body);
  // `walk_or_snap` falls back to map matching inside Valhalla; if even that fails, try plain
  // map matching once more (the shape is a route, so it always lies on roads).
  if (res.status === 400 && body.shape_match === "walk_or_snap") {
    const error = (await res.json().catch(() => ({}))) as { error_code?: number };
    if (error.error_code === EDGE_WALK_FAILED)
      res = await send({ ...body, shape_match: "map_snap" });
  }
  if (!res.ok) return undefined;
  return (await res.json()) as T;
}

/** A stop this far from where the route reaches it was moved by the router: the UI says so. */
export const MISSED_STOP_M = 200;
/**
 * A car's stop this far from its route may have been cut off by a live closure (valhalla.ts asks
 * the router). Nearer it is a walk from where a car can get to: a park, a pedestrian zone, or a
 * closed street with an open one beside it, where the way through the closure would be worse
 * (docs/architecture.md, "Cut off by a closure", with the measurements).
 */
export const CUT_OFF_M = 500;
/**
 * A stop outside our countries (or at sea) and this far from its route has none of our roads: the
 * router took the nearest one, up to 35 km away, in another country (Kaliningrad's in Poland). In our
 * countries such a stop is a hut or a glacier, and the road nearest to it the right answer.
 */
export const NO_ROAD_M = 5000;
