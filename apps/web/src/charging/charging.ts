import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { distanceM, type LngLat } from "../lib/geo.ts";

/** Live charging locations in a bbox (our places service; NL and LU only for now). */
export async function fetchCharging(
  [w, s, e, n]: [number, number, number, number],
  signal?: AbortSignal,
): Promise<ChargingResponse> {
  const bbox = [w, s, e, n].map((v) => v.toFixed(5)).join(",");
  const res = await fetch(`/api/places/v1/charging?bbox=${bbox}`, signal ? { signal } : {});
  if (!res.ok) return { locations: [], fetched: {} };
  return (await res.json()) as ChargingResponse;
}

/** The feed location for an OSM charging station: the nearest one within `maxM`. */
export function nearestLocation(
  locations: ChargeLocation[],
  at: LngLat,
  maxM = 60,
): ChargeLocation | undefined {
  let best: ChargeLocation | undefined;
  let bestD = maxM;
  for (const l of locations) {
    const d = distanceM(at, l.lngLat);
    if (d <= bestD) {
      best = l;
      bestD = d;
    }
  }
  return best;
}

/** Free / total connectors over all plugs, if the location has live data. */
export function availability(loc: ChargeLocation): { free: number; total: number } | undefined {
  if (loc.connectors.some((c) => c.available === undefined)) return undefined;
  return {
    free: loc.connectors.reduce((n, c) => n + (c.available ?? 0), 0),
    total: loc.connectors.reduce((n, c) => n + c.total, 0),
  };
}

/** Box of ±`m` metres around a point. */
export function boxAround([lon, lat]: LngLat, m: number): [number, number, number, number] {
  const dLat = m / 111_320;
  const dLon = m / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}
