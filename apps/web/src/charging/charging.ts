import type { ChargeLocation, ChargePrice, ChargingResponse } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { type ChargerFilter, FAST_CHARGING_KW } from "./filters.ts";
import { SOURCES_PARAM } from "./sources.ts";

/** Live charging locations in a bbox (our places service: docs/data-sources/charging.md). */
export async function fetchCharging(
  [w, s, e, n]: [number, number, number, number],
  signal?: AbortSignal,
  /** Only locations with a connector at least this fast (kW). */
  minKw = 0,
): Promise<ChargingResponse> {
  // the list's area answers its stations' availability and a card opened from it
  const now = Date.now();
  const hit = recent.find(
    (r) =>
      r.minKw <= minKw &&
      now - r.at < REUSE_MS &&
      r.box[0] <= w &&
      r.box[1] <= s &&
      r.box[2] >= e &&
      r.box[3] >= n,
  );
  if (hit) {
    const res = await hit.res;
    const locations = res.locations.filter((l) => {
      const [lon, lat] = l.lngLat;
      if (lon < w || lon > e || lat < s || lat > n) return false;
      return minKw <= 0 || l.connectors.some((c) => c.powerKw >= minKw);
    });
    return { ...res, locations };
  }
  const bbox = [w, s, e, n].map((v) => v.toFixed(5)).join(",");
  const request = fetch(
    `/api/places/v1/charging?bbox=${bbox}${minKw ? `&minKw=${minKw}` : ""}&sources=${SOURCES_PARAM}`,
    {
      signal: withTimeout(signal),
    },
  ).then(async (res) => {
    // an error isn't "no chargers here": callers decide what to say
    if (!res.ok) throw new Error(`charging: HTTP ${res.status}`);
    return (await res.json()) as ChargingResponse;
  });
  const entry = { box: [w, s, e, n] as const, minKw, at: now, res: request };
  request.then(
    // a full answer (the service sends at most 500) may have left some out: not reusable
    (r) => {
      if (r.locations.length < 500) {
        recent.unshift(entry);
        recent.length = Math.min(recent.length, 4);
      }
    },
    () => {},
  );
  return request;
}

/** Answers of the last minute (live counts change every few minutes). */
const REUSE_MS = 60_000;
const recent: Array<{
  box: readonly [number, number, number, number];
  minKw: number;
  at: number;
  res: Promise<ChargingResponse>;
}> = [];

/** Chargers within `withinM` of a stretch of route (at most ~300 km), nearest to it first. */
export async function fetchChargingAlong(
  line: LngLat[],
  signal?: AbortSignal,
  minKw = 0,
  withinM = 2000,
): Promise<ChargingResponse> {
  const params = new URLSearchParams({
    line: encodePolyline(line, 5),
    within: String(withinM),
    sources: SOURCES_PARAM,
  });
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

/** The feed a list row was made from (`placeFromLocation`'s id), for the list's credit line. */
export function feedSourceOf(placeId: string): ChargeLocation["source"] | undefined {
  return /^charging:([a-z]+):/.exec(placeId)?.[1] as ChargeLocation["source"] | undefined;
}

// A city report can expire while the card is open. Keep the saved national site's id.
const placeId = (loc: ChargeLocation) => {
  const source = loc.source === "hamburg" ? "bnetza" : loc.source === "belib" ? "irve" : loc.source;
  return `charging:${source}:${loc.id}`;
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
    id: placeId(loc),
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
    if (d >= bestD || d > Math.max(maxM, sameNameM)) continue;
    const limit = namesOperator(name, l) ? sameNameM : maxM;
    if (d <= limit) {
      best = l;
      bestD = d;
    }
  }
  return best;
}

/**
 * The feed location a station's card shows: a row from the feed is that location (another
 * hub can have one at the same spot), an OSM station the nearest one.
 */
export function locationFor(
  locations: ChargeLocation[],
  place: Pick<Place, "id" | "lngLat" | "name">,
): ChargeLocation | undefined {
  return (
    locations.find((l) => place.id === placeId(l)) ??
    nearestLocation(locations, place.lngLat, 60, place.name)
  );
}

/** As on the card, but find the feed's own rows once for the whole list. */
export function listLocationFor(locations: ChargeLocation[]) {
  const byId = new Map<string, ChargeLocation>();
  for (const loc of locations) {
    const id = placeId(loc);
    if (!byId.has(id)) byId.set(id, loc);
  }
  return (place: Pick<Place, "id" | "lngLat" | "name">) =>
    byId.get(place.id) ?? nearestLocation(locations, place.lngLat, 60, place.name);
}

/** Show a count only if every matching group reports availability. */
export function availability(loc: ChargeLocation, filters: ReadonlySet<ChargerFilter> = new Set()) {
  const fast = filters.has("fast");
  const anyPlug = filters.size === (fast ? 1 : 0);
  let free = 0;
  let total = 0;
  for (const c of loc.connectors) {
    if (!anyPlug && (c.plug === "type1" || c.plug === "other" || !filters.has(c.plug))) continue;
    // As in the list filters, a DC plug counts as fast when power is unknown.
    if (fast) {
      const isFast =
        c.powerKw > 0 ? c.powerKw >= FAST_CHARGING_KW : c.plug === "ccs" || c.plug === "chademo";
      if (!isFast) continue;
    }
    if (c.available === undefined) return undefined;
    free += c.available;
    total += c.total;
  }
  return total ? { free, total } : undefined;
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

/**
 * An ad-hoc price as one line: "€0.79/kWh", "€0.47–€0.57/kWh + €0.10/min", "€1.00 per
 * session".
 */
export function formatChargePrice(price: ChargePrice, lang = locale): string {
  let fmt: Intl.NumberFormat;
  try {
    fmt = new Intl.NumberFormat(lang, { style: "currency", currency: price.currency });
  } catch {
    fmt = new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  const parts: string[] = [];
  if (price.kWh !== undefined)
    parts.push(
      price.kWhMax !== undefined
        ? `${fmt.format(price.kWh)}–${fmt.format(price.kWhMax)}/kWh`
        : `${fmt.format(price.kWh)}/kWh`,
    );
  if (price.minute !== undefined) parts.push(`${fmt.format(price.minute)}/min`);
  if (price.session !== undefined)
    parts.push(t("chargingPerSession", { price: fmt.format(price.session) }));
  return parts.join(" + ");
}
