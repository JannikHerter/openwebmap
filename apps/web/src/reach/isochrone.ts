import type { FeatureCollection } from "geojson";
import {
  costingFor,
  costingOptions,
  type RouteOptions,
  type StreetMode,
} from "../directions/travelOptions.ts";
import { RoutingError } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { checkShare, withTimeout } from "../lib/http.ts";

/**
 * Area reachable from a point within `minutes` (Valhalla /isochrone). Uses the same profile
 * (vehicle, bike type, wheelchair …) and, for motorised modes, live traffic like the router.
 */
export async function fetchIsochrone(
  [lon, lat]: LngLat,
  minutes: number,
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
): Promise<FeatureCollection> {
  const res = await fetch("/api/route/isochrone", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      locations: [{ lon, lat }],
      costing: costingFor(mode, options),
      costing_options: costingOptions(mode, options, true),
      contours: [{ time: minutes }],
      polygons: true,
      // smoother outline, fewer vertices to draw
      denoise: 0.3,
      generalize: 30,
      ...(mode === "auto" ? { date_time: { type: 0 } } : {}),
    }),
    signal: withTimeout(signal),
  });
  checkShare(res);
  const data = (await res.json().catch(() => undefined)) as
    | (FeatureCollection & { error?: string })
    | undefined;
  if (!res.ok || !data?.features) {
    throw new RoutingError(data?.error ?? `isochrone failed: HTTP ${res.status}`, false);
  }
  return data;
}
