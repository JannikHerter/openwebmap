import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import type { Place } from "../search/photon.ts";

/** Live charging locations in a bbox (our places service; NL and LU only for now). */
export async function fetchCharging(
  [w, s, e, n]: [number, number, number, number],
  signal?: AbortSignal,
  /** Only locations with a connector at least this fast (kW). */
  minKw = 0,
): Promise<ChargingResponse> {
  const bbox = [w, s, e, n].map((v) => v.toFixed(5)).join(",");
  const res = await fetch(`/api/places/v1/charging?bbox=${bbox}${minKw ? `&minKw=${minKw}` : ""}`, {
    signal: withTimeout(signal),
  });
  // an error isn't "no chargers here": callers decide what to say
  if (!res.ok) throw new Error(`charging: HTTP ${res.status}`);
  return (await res.json()) as ChargingResponse;
}

/** Chargers within `withinM` of a stretch of route (at most ~300 km), nearest to it first. */
export async function fetchChargingAlong(
  line: LngLat[],
  signal?: AbortSignal,
  minKw = 0,
  withinM = 2000,
): Promise<ChargingResponse> {
  const params = new URLSearchParams({ line: encodePolyline(line, 5), within: String(withinM) });
  if (minKw) params.set("minKw", String(minKw));
  const res = await fetch(`/api/places/v1/charging/along?${params}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`charging along: HTTP ${res.status}`);
  return (await res.json()) as ChargingResponse;
}

const SOCKET_TAG: Record<string, string> = {
  type2: "socket:type2",
  ccs: "socket:type2_combo",
  chademo: "socket:chademo",
  type1: "socket:type1",
};

/**
 * A feed location as a place for the charging list: many stations in the NL/LU feeds have no
 * name in OSM and so aren't in the search index. Plugs and power become OSM-style tags, so
 * the plug filters work for them too.
 */
export function placeFromLocation(loc: ChargeLocation, fallbackName: string): Place {
  const tags: Record<string, string> = {};
  for (const c of loc.connectors) {
    const key = SOCKET_TAG[c.plug];
    if (!key) continue;
    tags[key] = String(Number(tags[key] ?? 0) + c.total);
    const output = `${key}:output`;
    const kw = Math.max(c.powerKw, Number.parseFloat(tags[output] ?? "0"));
    tags[output] = `${kw} kW`;
  }
  if (loc.operator) tags.operator = loc.operator;
  return {
    id: `charging:${loc.source}:${loc.id}`,
    name: loc.name || loc.operator || fallbackName,
    lngLat: [loc.lngLat[0], loc.lngLat[1]],
    category: "amenity=charging_station",
    tags,
    ...(loc.address ? { address: loc.address } : {}),
  };
}

const simple = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Whether an OSM name ("TotalEnergies Laadpunt") names this feed location's operator. */
export function namesOperator(name: string | undefined, loc: ChargeLocation): boolean {
  const n = simple(name ?? "");
  if (n.length < 3) return false;
  return [loc.operator, loc.name].some((o) => {
    const k = simple(o ?? "");
    return k.length >= 3 && (n.includes(k) || k.includes(n));
  });
}

/**
 * The feed location for an OSM charging station: the nearest one within `maxM`, or up to
 * `sameNameM` when the OSM name names its operator (feeds and OSM often place a site at
 * different ends of a car park).
 */
export function nearestLocation(
  locations: ChargeLocation[],
  at: LngLat,
  maxM = 60,
  name?: string,
  sameNameM = 200,
): ChargeLocation | undefined {
  let best: ChargeLocation | undefined;
  let bestD = Number.POSITIVE_INFINITY;
  for (const l of locations) {
    const d = distanceM(at, l.lngLat);
    const limit = namesOperator(name, l) ? sameNameM : maxM;
    if (d <= limit && d < bestD) {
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

/** A status this old (a station that stopped reporting) is no "free" in a list. */
const STALE_MS = 24 * 3600_000;

/** Whether the operator reported the status recently (or the feed has no times at all). */
export function freshStatus(loc: ChargeLocation, now = Date.now()): boolean {
  const t = Date.parse(loc.updated ?? "");
  return !Number.isFinite(t) || now - t <= STALE_MS;
}

/** Box of ±`m` metres around a point. */
export function boxAround([lon, lat]: LngLat, m: number): [number, number, number, number] {
  const dLat = m / 111_320;
  const dLon = m / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}
