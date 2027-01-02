import type {
  ParkingResponse,
  ParkingSite,
  ParkingTypical,
  WeeklyOccupancy,
} from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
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
  const request = fetch(`/api/places/v1/parking?bbox=${bbox}&riders=1`, {
    signal: withTimeout(signal),
  }).then(async (res) => {
    // A failed refresh isn't a report that there are no counts here.
    if (!res.ok) throw new Error(`parking: HTTP ${res.status}`);
    return (await res.json()) as ParkingResponse;
  });
  const answer = await request;
  recent.unshift({ box: [w, s, e, n], at: now, res: request });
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

// Municipal entrances can sit right beside a different lot (including a bus park).
// Compare the names on both sides without accents or the local word for "car park".
const cityName = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .replace(
      /^(?:parking|parkhaus|parcheggio|parkiraliste|(?:javna )?garaza|p\+r|liityntapysakointi|p-)\s+/,
      "",
    );

/** City live counts and the Nearby list must agree on which garage an entrance belongs to.
 * In Luxembourg, distinct garages can be 45 m apart, but a second entrance to the same
 * one can be 185 m away. Allow the longer reach only with a matching name. */
export function matchesParkingSite(
  name: string | undefined,
  site: ParkingSite,
  d: number,
): boolean {
  if (site.source === "city")
    return d < 200 && !!name && sameCarPark(cityName(name), cityName(site.name));
  if (site.source === "vdl")
    return d < 20 || (d < 200 && sameCarPark(name?.replace(/^parking\s+/i, ""), site.name));
  return d < 120 || (d < 300 && sameCarPark(name, site.name));
}

/**
 * Feed sites for a list of OSM car parks, each site to at most one car park, normally within 120 m
 * (RDW locates a facility by its entrance, OSM by the car park's middle, ~100 m apart). In a cluster
 * (Hoog Catharijne's P2–P5 within 100 m) the nearest-per-car-park match gave one garage its
 * neighbour's count. Pairs with the same P-number first, then the closest pairs.
 */
export function assignSites(
  parks: Array<{ id: string; name?: string; lngLat: LngLat }>,
  sites: ParkingSite[],
): Map<string, ParkingSite> {
  const pairs: Array<{ park: string; site: ParkingSite; score: number }> = [];
  for (const park of parks)
    for (const site of sites) {
      if (park.id === site.id && site.source === "city") {
        pairs.push({ park: park.id, site, score: -2000 });
        continue;
      }
      if ((park.id.startsWith("vdl:") || park.id.startsWith("city:")) && park.id !== site.id)
        continue;
      const d = distanceM(site.lngLat, park.lngLat);
      if (
        site.source === "vdl" || site.source === "city"
          ? !matchesParkingSite(park.name, site, d)
          : d > 120
      )
        continue;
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
  gent: "Mobiliteitsbedrijf Gent (Modellicentie Gratis Hergebruik)",
  vdl: "data.public.lu",
  city: "OpenWebMap",
};

export function parkingCredit(site: ParkingSite): string {
  return [site.publisher, PARKING_SOURCES[site.source]].filter(Boolean).join(", ");
}

/** How full a car park usually is (learnt by the places service from the live counts). */
export async function fetchTypical(
  id: string,
  signal?: AbortSignal,
): Promise<ParkingTypical | undefined> {
  const res = await fetch(`/api/places/v1/parking/typical?id=${encodeURIComponent(id)}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) return undefined;
  const typical = (await res.json()) as ParkingTypical;
  return typical.week?.length === 7 ? typical : undefined;
}

/** The live count's share of spaces taken, in percent. */
export function percentTaken(site: ParkingSite): number | undefined {
  if (site.open === false || !site.capacity) return undefined;
  if (site.full) return 100;
  if (site.free === undefined) return undefined;
  return Math.round(Math.min(1, Math.max(0, 1 - site.free / site.capacity)) * 100);
}

/** Percentage points a live count must differ by to be "fuller/emptier than usual". */
const UNUSUAL_POINTS = 15;

/** Right now against the usual for this hour; undefined without both. */
export function nowVsUsual(
  site: ParkingSite,
  typical: ParkingTypical,
  timeZone: string,
  now = Date.now(),
): { now: number; usual: number; verdict: "fuller" | "emptier" | "usual" } | undefined {
  const live = percentTaken(site);
  const { day, hour } = weekHour(now, timeZone);
  const usual = typical.week[day]?.[hour];
  if (live === undefined || usual === undefined || usual === null) return undefined;
  const diff = live - usual;
  const verdict = diff >= UNUSUAL_POINTS ? "fuller" : diff <= -UNUSUAL_POINTS ? "emptier" : "usual";
  return { now: live, usual, verdict };
}

/** The hours with a typical value on any day: one axis for every day of the week. */
export function hourRange(typical: WeeklyOccupancy): [number, number] | undefined {
  let first = 24;
  let last = -1;
  for (const day of typical.week)
    day.forEach((v, h) => {
      if (v === null) return;
      first = Math.min(first, h);
      last = Math.max(last, h);
    });
  return last < 0 ? undefined : [first, last];
}
