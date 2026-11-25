import type { ParkingResponse, ParkingSite } from "@openwebmap/shared";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";

export async function fetchParking(
  [w, s, e, n]: [number, number, number, number],
  signal?: AbortSignal,
): Promise<ParkingResponse> {
  const bbox = [w, s, e, n].map((v) => v.toFixed(5)).join(",");
  const res = await fetch(`/api/places/v1/parking?bbox=${bbox}`, { signal: withTimeout(signal) });
  if (!res.ok) return { sites: [] };
  return (await res.json()) as ParkingResponse;
}

/**
 * The live count for an OSM car park: the nearest feed site within `maxM` (RDW locates a
 * facility by its entrance, OSM by the car park's middle, so they can be ~100 m apart).
 */
export function nearestSite(sites: ParkingSite[], at: LngLat, maxM = 120): ParkingSite | undefined {
  let best: ParkingSite | undefined;
  let bestM = maxM;
  for (const s of sites) {
    const d = distanceM(s.lngLat, at);
    if (d <= bestM) {
      best = s;
      bestM = d;
    }
  }
  return best;
}

/** "Full", "123 free", or nothing when the site has no live count. */
export function freeLabel(site: ParkingSite): { free: number; total?: number } | undefined {
  if (site.free === undefined) return undefined;
  return { free: site.full ? 0 : site.free, ...(site.capacity ? { total: site.capacity } : {}) };
}

export const PARKING_SOURCES: Record<ParkingSite["source"], string> = {
  "mobidata-bw": "MobiData BW and its publishers (DL-DE-BY-2.0, CC BY 4.0, CC0)",
  rdw: "RDW (CC0)",
};
