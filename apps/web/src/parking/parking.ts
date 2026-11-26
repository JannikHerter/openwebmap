import type { ParkingResponse, ParkingSite } from "@openwebmap/shared";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";

export async function fetchParking(
  [w, s, e, n]: [number, number, number, number],
  signal?: AbortSignal,
): Promise<ParkingResponse> {
  // the list's area answers the availability of its car parks and a card opened from it
  const now = Date.now();
  const hit = recent.find(
    (r) =>
      now - r.at < REUSE_MS && r.box[0] <= w && r.box[1] <= s && r.box[2] >= e && r.box[3] >= n,
  );
  if (hit) {
    const res = await hit.res;
    const sites = res.sites.filter(
      ({ lngLat: [lon, lat] }) => lon >= w && lon <= e && lat >= s && lat <= n,
    );
    return { ...res, sites };
  }
  const bbox = [w, s, e, n].map((v) => v.toFixed(5)).join(",");
  const request = fetch(`/api/places/v1/parking?bbox=${bbox}`, {
    signal: withTimeout(signal),
  }).then(async (res) => (res.ok ? ((await res.json()) as ParkingResponse) : undefined));
  const entry = { box: [w, s, e, n] as const, at: now, res: request as Promise<ParkingResponse> };
  const answer = await request;
  if (!answer) return { sites: [] };
  recent.unshift(entry);
  recent.length = Math.min(recent.length, 4);
  return answer;
}

/** Answers of the last minute (counts change every few minutes). */
const REUSE_MS = 60_000;
const recent: Array<{
  box: readonly [number, number, number, number];
  at: number;
  res: Promise<ParkingResponse>;
}> = [];

/** "P2" in "Hoog Catharijne P2", "Parkhaus P 5": the number operators sign car parks by. */
const pNumber = (name: string | undefined) => /\bP\s?(\d{1,2})\b/i.exec(name ?? "")?.[1];

/** "Schwabentor" and "Schwabentor (P16)", or two names with the same P-number. */
export function sameCarPark(a: string | undefined, b: string | undefined): boolean {
  const pa = pNumber(a);
  const pb = pNumber(b);
  if (pa && pb) return pa === pb;
  const bare = (s: string | undefined) =>
    (s ?? "")
      .replace(/\(?\bP\s?\d{1,2}\b\)?/gi, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const x = bare(a);
  return x.length >= 3 && x === bare(b);
}

/**
 * Feed sites for a list of OSM car parks, each site to at most one car park, within `maxM`
 * (RDW locates a facility by its entrance, OSM by the car park's middle, ~100 m apart). In a cluster
 * (Hoog Catharijne's P2–P5 within 100 m) the nearest-per-car-park match gave one garage its
 * neighbour's count. Pairs with the same P-number first, then the closest pairs.
 */
export function assignSites(
  parks: Array<{ id: string; name?: string; lngLat: LngLat }>,
  sites: ParkingSite[],
  maxM = 120,
): Map<string, ParkingSite> {
  const pairs: Array<{ park: string; site: ParkingSite; score: number }> = [];
  for (const park of parks)
    for (const site of sites) {
      const d = distanceM(site.lngLat, park.lngLat);
      if (d > maxM) continue;
      const p = pNumber(park.name);
      const q = pNumber(site.name);
      // a different P-number is another car park, whatever the distance
      if (p && q && p !== q) continue;
      pairs.push({ park: park.id, site, score: d - (p && p === q ? 1000 : 0) });
    }
  pairs.sort((a, b) => a.score - b.score);
  const out = new Map<string, ParkingSite>();
  const used = new Set<string>();
  for (const { park, site } of pairs) {
    if (out.has(park) || used.has(site.id)) continue;
    out.set(park, site);
    used.add(site.id);
  }
  return out;
}

/** "Full", "123 free", or nothing when the site has no live count. */
export function freeLabel(site: ParkingSite): { free: number; total?: number } | undefined {
  if (site.free === undefined) return undefined;
  return { free: site.full ? 0 : site.free, ...(site.capacity ? { total: site.capacity } : {}) };
}

export const PARKING_SOURCES: Record<ParkingSite["source"], string> = {
  "mobidata-bw": "via MobiData BW (DL-DE-BY-2.0, CC BY 4.0, CC0)",
  rdw: "RDW (CC0)",
};
