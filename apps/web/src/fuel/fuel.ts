import type {
  FuelKind,
  FuelMaxPrices,
  FuelResponse,
  FuelSource,
  FuelStation,
} from "@openwebmap/shared";
import { HOUR } from "../lib/format.ts";
import { distanceM } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, t } from "../lib/i18n.ts";
import { kindLabel } from "../place/osmLabels.ts";
import type { Place } from "../search/photon.ts";

/** The fuels a driver picks between, in the order the chips show them. */
export const FUEL_KINDS: FuelKind[] = ["e10", "e5", "petrol", "diesel", "super98", "lpg", "e85"];

/** Names on the pumps in Germany and the Benelux; the open feeds bring their countries' own. */
export const FUEL_LABELS: Record<FuelKind, string> = {
  petrol: "95",
  e10: "Super E10",
  e5: "Super E5",
  super98: "Super Plus 98",
  diesel: "Diesel",
  lpg: "LPG",
  e85: "E85",
};

/** A station only the feeds know: its place carries the feed's id. */
export const isFeedStation = (id: string) => /^(mtsk|fuel):/.test(id);

export function isFuelStation(place: Place): boolean {
  return place.category === "amenity=fuel" || isFeedStation(place.id);
}

const decimals = (digits: number) =>
  new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
const euros = decimals(3);
const local = decimals(2);
const pence = decimals(1);

/** Prices travel in major currency units. UK pumps display pence per litre. */
export function formatFuelPrice(price: number, currency: FuelStation["currency"] = "EUR"): string {
  if (currency === "GBP") return `${pence.format(price * 100)}p`;
  if (currency === "EUR") return `${euros.format(price)} €`;
  return `${local.format(price)} ${currency}`;
}

/** "Gazole", "Benzina (servito)": a fuel as the pumps of a station's country name it. */
export function fuelLabel(kind: FuelKind, station?: FuelStation, source?: FuelSource): string {
  const name = source?.names?.[kind] ?? FUEL_LABELS[kind];
  return source?.served && station?.served?.includes(kind) ? `${name} (${source.served})` : name;
}

const clockFmt = new Intl.DateTimeFormat(locale, {
  day: "numeric",
  month: "short",
  hour: HOUR,
  minute: "2-digit",
  timeZone: "UTC",
});

/** When the station reported a price, on its own clock: "Dec 18, 10:08 AM". */
export function reportedAt(station: FuelStation, kind: FuelKind, source?: FuelSource): string {
  // "2026-12-18T10:08+01:00": the clock is there to read, whatever zone the reader is in
  const time = Date.parse(`${(station.times?.[kind] ?? station.updated ?? "").slice(0, 16)}Z`);
  if (Number.isNaN(time)) return "";
  const date = clockFmt.format(time);
  return source?.snapshot ? t("fuelSnapshot", { date }) : date;
}

const dayFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });

/** "2026-12-05" → "5 Dec" / "5. Dez." */
export function formatDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return dayFmt.format(new Date(y ?? 2000, (m ?? 1) - 1, d ?? 1));
}

/** Who publishes the maximum prices, named as their licences ask. */
export const MAX_SOURCES: Record<FuelMaxPrices["source"], { name: string; url: string }> = {
  statbel: {
    name: "FPS Economy / Statbel (CC BY 4.0)",
    url: "https://economie.fgov.be/en/themes/energy/energy-prices/maximum-prices-petroleum/official-rate-petroleum",
  },
  statec: {
    name: "STATEC (CC0)",
    url: "https://lustat.statec.lu/vis?df[ds]=ds-release&df[id]=DSD_PRIX_ESSENCE@DF_E5301&df[ag]=LU1",
  },
};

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
  const request = fetch(`/api/places/v1/fuel?bbox=${bbox}&credits=1&currencies=1`, {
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

const simple = (s: string | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

// Older feeds often use a former name (e.g. CEPSA for Moeve in Spain).
const checkBrands = new Set(["gb", "is", "ro", "cy"]);

/** OSM's "Aral" or brand=Aral and MTS-K's "ARAL". */
function sameBrand(place: Place, station: FuelStation, strict: boolean): boolean {
  const brand = simple(station.brand);
  if (brand.length < 2) return false;
  const names =
    strict && place.tags?.brand ? place.tags.brand.split(";") : [place.tags?.brand, place.name];
  return names.some((n) => {
    const s = simple(n);
    return s.length >= 2 && (s === brand || s.startsWith(brand) || brand.startsWith(s));
  });
}

/**
 * Feed stations for a list of OSM stations, each to at most one: within `nearM`, or within
 * `brandM` under the same brand (MTS-K places a station by its address, OSM by its forecourt).
 * Closest pairs first, a brand match counting as closer. A feed that names neither station nor
 * brand (France) gets 100 m: docs/data-sources/fuel.md#matching.
 */
export function assignStations(
  places: Array<Pick<Place, "id" | "name" | "lngLat" | "tags" | "country">>,
  stations: FuelStation[],
  nearM = 60,
  brandM = 150,
): Map<string, FuelStation> {
  const pairs: Array<{ place: string; station: FuelStation; score: number }> = [];
  for (const place of places)
    for (const station of stations) {
      if (place.country && place.country !== (station.country ?? "de")) continue;
      const d = distanceM(place.lngLat, station.lngLat);
      if (d > Math.max(brandM, nearM, 100)) continue;
      const strict = checkBrands.has(station.country ?? "");
      const brand = sameBrand(place as Place, station, strict);
      // A neighbouring forecourt can be closer than the one the price belongs to.
      if (strict && !brand && place.tags?.brand && station.brand) continue;
      if (d > (brand ? brandM : station.name ? nearM : 100)) continue;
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
    name: station.name || (kindLabel("amenity=fuel") ?? ""),
    lngLat: [station.lngLat[0], station.lngLat[1]],
    category: "amenity=fuel",
    // the German MTS-K names no country: its stations are in Germany, even next to a border
    country: station.country ?? "de",
    ...(station.brand ? { tags: { brand: station.brand } } : {}),
    ...(station.address ? { address: station.address } : {}),
  };
}

/**
 * The official maximum prices where the place is (BE, LU), if any.
 */
export function maxPricesAt(
  place: Pick<Place, "country">,
  max: FuelMaxPrices[],
): FuelMaxPrices | undefined {
  return max.find((m) => m.country === place.country);
}

/** Only real station quotes for one fuel in one currency can be compared. */
export function canSortByPrice(
  list: { id: string }[],
  prices: Map<string, FuelStation>,
  kind: FuelKind,
): boolean {
  const currencies = new Set(
    list.flatMap((p) => {
      const station = prices.get(p.id);
      return station?.prices[kind] === undefined ? [] : [station.currency ?? "EUR"];
    }),
  );
  return currencies.size === 1;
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
  if (!canSortByPrice(list, prices, kind)) return list;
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
