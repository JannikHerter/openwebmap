import type { FuelKind, FuelMaxPrices, FuelResponse, FuelStation } from "@openwebmap/shared";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale } from "../lib/i18n.ts";
import { countryAt } from "../lib/region.ts";
import type { Place } from "../search/photon.ts";

/** The fuels a driver picks between, in the order the chips show them. */
export const FUEL_KINDS: FuelKind[] = ["e10", "e5", "diesel", "super98", "lpg"];

/** Names on the pumps (the same in all four languages). */
export const FUEL_LABELS: Record<FuelKind, string> = {
  e10: "Super E10",
  e5: "Super E5",
  super98: "Super Plus 98",
  diesel: "Diesel",
  lpg: "LPG",
};

export function isFuelStation(place: Place): boolean {
  return place.category === "amenity=fuel" || place.id.startsWith("mtsk:");
}

const priceFmt = new Intl.NumberFormat(locale, {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});

/** 1.789 → "1.789 €" / "1,789 €" (pump prices have three decimals). */
export function formatFuelPrice(price: number): string {
  return `${priceFmt.format(price)} €`;
}

/** The stations with prices and the maximum prices in a box. Throws when the request fails. */
export async function fetchFuel(
  [w, s, e, n]: [number, number, number, number],
  signal?: AbortSignal,
): Promise<FuelResponse> {
  // the list's area answers a card opened from it
  const now = Date.now();
  const hit = recent.find(
    (r) =>
      now - r.at < REUSE_MS && r.box[0] <= w && r.box[1] <= s && r.box[2] >= e && r.box[3] >= n,
  );
  if (hit) {
    const res = await hit.res;
    return {
      ...res,
      stations: res.stations.filter(
        ({ lngLat: [lon, lat] }) => lon >= w && lon <= e && lat >= s && lat <= n,
      ),
    };
  }
  const bbox = [w, s, e, n].map((v) => v.toFixed(5)).join(",");
  const request = fetch(`/api/places/v1/fuel?bbox=${bbox}`, {
    signal: withTimeout(signal),
  }).then(async (res) => {
    // a failed refresh throws like a dropped connection: the card keeps what it showed
    if (!res.ok) throw new Error(`fuel: HTTP ${res.status}`);
    return (await res.json()) as FuelResponse;
  });
  const answer = await request;
  recent.unshift({ box: [w, s, e, n], at: now, res: Promise.resolve(answer) });
  recent.length = Math.min(recent.length, 4);
  return answer;
}

/** Answers of the last minute (stations change their prices every few minutes at most). */
const REUSE_MS = 60_000;
const recent: Array<{
  box: readonly [number, number, number, number];
  at: number;
  res: Promise<FuelResponse>;
}> = [];

const simple = (s: string | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** OSM's "Aral" or brand=Aral and MTS-K's "ARAL". */
function sameBrand(place: Place, station: FuelStation): boolean {
  const brand = simple(station.brand);
  if (brand.length < 2) return false;
  return [place.tags?.brand, place.name].some((n) => {
    const s = simple(n);
    return s.length >= 2 && (s === brand || s.startsWith(brand) || brand.startsWith(s));
  });
}

/**
 * Feed stations for a list of OSM stations, each to at most one: within `nearM`, or within
 * `brandM` under the same brand (MTS-K places a station by its address, OSM by its forecourt).
 * Closest pairs first, a brand match counting as closer.
 */
export function assignStations(
  places: Array<Pick<Place, "id" | "name" | "lngLat" | "tags">>,
  stations: FuelStation[],
  nearM = 60,
  brandM = 150,
): Map<string, FuelStation> {
  const pairs: Array<{ place: string; station: FuelStation; score: number }> = [];
  for (const place of places)
    for (const station of stations) {
      const d = distanceM(place.lngLat, station.lngLat);
      const brand = sameBrand(place as Place, station);
      if (d > (brand ? brandM : nearM)) continue;
      pairs.push({ place: place.id, station, score: d - (brand ? 1000 : 0) });
    }
  pairs.sort((a, b) => a.score - b.score);
  const out = new Map<string, FuelStation>();
  const taken = new Set<string>();
  for (const { place, station } of pairs) {
    if (out.has(place) || taken.has(station.id)) continue;
    out.set(place, station);
    taken.add(station.id);
  }
  return out;
}

/** A feed station the search index doesn't know, as a place for the list. */
export function placeFromStation(station: FuelStation): Place {
  return {
    id: station.id,
    name: station.name,
    lngLat: [station.lngLat[0], station.lngLat[1]],
    category: "amenity=fuel",
    // the feed is the German MTS-K: its stations are in Germany, even next to a border
    country: "de",
    ...(station.brand ? { tags: { brand: station.brand } } : {}),
    ...(station.address ? { address: station.address } : {}),
  };
}

/**
 * The official maximum prices where the place is (BE, LU), if any. The search index's country
 * comes first: our outlines are 1–3 km off, and border towns (Martelange, Rodange, Aachen) are
 * where most stations of a fuel-tourism strip stand.
 */
export function maxPricesAt(
  place: Pick<Place, "lngLat" | "country">,
  max: FuelMaxPrices[],
): FuelMaxPrices | undefined {
  const country = place.country ?? countryAt(place.lngLat);
  return max.find((m) => m.country === country);
}

/**
 * The list sorted by the chosen fuel's price, cheapest first; stations without that price
 * keep their order (by distance) after the others.
 */
export function sortByPrice<T extends { id: string }>(
  list: T[],
  prices: Map<string, FuelStation>,
  kind: FuelKind,
): T[] {
  const price = (p: T) => prices.get(p.id)?.prices[kind];
  return list
    .map((p, i) => ({ p, i, v: price(p) }))
    .sort((a, b) =>
      a.v !== undefined && b.v !== undefined
        ? a.v - b.v || a.i - b.i
        : a.v !== undefined
          ? -1
          : b.v !== undefined
            ? 1
            : a.i - b.i,
    )
    .map(({ p }) => p);
}
