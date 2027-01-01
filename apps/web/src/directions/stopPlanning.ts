import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { MISSED_STOP_M } from "./trace.ts";
import { costingFor, costingOptions, type RouteOptions, type StreetMode } from "./travelOptions.ts";
import { RoutingError, stopSearch, unreachableStops } from "./valhalla.ts";

/** Router limit for one matrix request (scripts/data/valhalla-limits.sh). */
export const MAX_MATRIX_PAIRS = 100;

/**
 * Seconds from each source to each target; null where the router found no way. It misses some a
 * route finds, to and from the service areas of motorways above all. Detours start and end on
 * the route (possibly on a ferry) and leave part of this connection's share to routes (ADR 0030).
 */
export async function travelTimes(
  sources: LngLat[],
  targets: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  live: boolean,
  signal?: AbortSignal,
  detour = false,
): Promise<Array<Array<number | null>>> {
  const at = ([lon, lat]: LngLat) => ({ lon, lat, ...(!detour && stopSearch()) });
  const res = await fetch("/api/route/sources_to_targets", {
    method: "POST",
    headers: { "content-type": "application/json", ...(detour && { "x-owm-lane": "background" }) },
    body: JSON.stringify({
      sources: sources.map(at),
      targets: targets.map(at),
      costing: costingFor(mode, options),
      costing_options: costingOptions(mode, options, live),
    }),
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`travel times: HTTP ${res.status}`);
  type Point = { lon: number; lat: number };
  type Cell = {
    time?: number | null;
    begin_lon?: number;
    begin_lat?: number;
    end_lon?: number;
    end_lat?: number;
  };
  const data = (await res.json()) as {
    sources_to_targets: Cell[][];
    sources?: Point[];
    targets?: Point[];
  };
  const rows = data.sources_to_targets;
  if (detour) return rows.map((row) => row.map((cell) => cell.time ?? null));
  if (rows.length !== sources.length || rows.some((row) => row.length !== targets.length))
    throw new Error("Incomplete meeting matrix");
  // The driving matrix gives the actual road per pair. On foot and by bike it can give only
  // the road per pin. Don't count a trip to a distant road as reaching the meeting place.
  const reached = (pin: LngLat, lon?: number, lat?: number) =>
    lon != null && lat != null && distanceM(pin, [lon, lat]) < MISSED_STOP_M;
  return sources.map((from, i) =>
    targets.map((to, j) => {
      const cell = rows[i]?.[j];
      if (cell?.time == null || !Number.isFinite(cell.time) || cell.time < 0) return null;
      const start = data.sources?.[i];
      const end = data.targets?.[j];
      return reached(from, cell.begin_lon ?? start?.lon, cell.begin_lat ?? start?.lat) &&
        reached(to, cell.end_lon ?? end?.lon, cell.end_lat ?? end?.lat)
        ? cell.time
        : null;
    }),
  );
}

/**
 * Best order of the intermediate stops (start and destination stay fixed), via Valhalla's
 * optimized_route. Returns the waypoint indices in the new order.
 */
export async function optimizeStopOrder(
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<number[]> {
  const costing = costingFor(mode, options);
  async function ask(nearby: number[] = []) {
    const res = await fetch("/api/route/optimized_route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        locations: waypoints.map(([lon, lat], i) => ({
          lon,
          lat,
          ...stopSearch(nearby.includes(i)),
        })),
        costing,
        costing_options: costingOptions(mode, options, true),
      }),
      signal: withTimeout(signal),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error_code?: number;
      trip?: { locations?: Array<{ original_index?: number }> };
    };
    return { res, data };
  }
  let { res, data } = await ask();
  if (data.error_code === 442 && mode === "auto" && costing !== "truck") {
    const nearby = await unreachableStops(waypoints, mode, options, false, signal, true);
    if (nearby) ({ res, data } = await ask(nearby));
  }
  const order = (data.trip?.locations ?? []).map((l) => l.original_index);
  if (
    !res.ok ||
    order.length !== waypoints.length ||
    order[0] !== 0 ||
    order.at(-1) !== waypoints.length - 1 ||
    order.some((i) => i === undefined || !waypoints[i]) ||
    new Set(order).size !== waypoints.length
  ) {
    throw new RoutingError(`optimisation failed: HTTP ${res.status}`, false);
  }
  return order as number[];
}
