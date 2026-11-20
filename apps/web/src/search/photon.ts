import type { LngLat } from "../lib/geo.ts";
import { language } from "../lib/i18n.ts";

/** A place shown in the UI (search result, POI, dropped pin, ...). */
export interface Place {
  id: string;
  name: string;
  lngLat: LngLat;
  /** One-line address / context, e.g. "Hauptstraße 5, 10115 Berlin". */
  address?: string;
  /** OSM main tag, e.g. "amenity=restaurant". */
  category?: string;
  osm?: { type: "node" | "way" | "relation"; id: number };
  tags?: Record<string, string>;
  /** [west, south, east, north] for areas like cities. */
  bbox?: [number, number, number, number];
  /** Coordinates the user picked, not a known place. */
  isPin?: boolean;
  isMyLocation?: boolean;
  /** Photon result type: house, street, city, district, county, state, country, other … */
  kind?: string;
}

interface PhotonProperties {
  osm_type?: "N" | "W" | "R";
  osm_id?: number;
  osm_key?: string;
  osm_value?: string;
  type?: string;
  name?: string;
  housenumber?: string;
  street?: string;
  postcode?: string;
  city?: string;
  district?: string;
  locality?: string;
  county?: string;
  state?: string;
  country?: string;
  extent?: [number, number, number, number];
  extra?: Record<string, string>;
}

interface PhotonResponse {
  features: Array<{ geometry: { coordinates: LngLat }; properties: PhotonProperties }>;
}

const OSM_TYPES = { N: "node", W: "way", R: "relation" } as const;

export function formatAddress(p: PhotonProperties, includeName = false): string {
  const street = [p.street, p.housenumber].filter(Boolean).join(" ");
  const city = [p.postcode, p.city ?? p.locality ?? p.district].filter(Boolean).join(" ");
  const parts = [includeName ? p.name : undefined, street, city];
  if (!p.city && !p.street) parts.push(p.county, p.state);
  parts.push(p.country);
  return [...new Set(parts.filter((x): x is string => !!x && x !== p.name))].join(", ");
}

export function placeFromPhoton(f: PhotonResponse["features"][number]): Place {
  const p = f.properties;
  const name =
    p.name ?? ([p.street, p.housenumber].filter(Boolean).join(" ") || p.city || p.country || "?");
  const place: Place = {
    id: p.osm_type && p.osm_id ? `${p.osm_type}${p.osm_id}` : `${f.geometry.coordinates.join(",")}`,
    name,
    lngLat: f.geometry.coordinates,
  };
  const address = formatAddress(p);
  if (address) place.address = address;
  if (p.osm_key && p.osm_value) place.category = `${p.osm_key}=${p.osm_value}`;
  if (p.type) place.kind = p.type;
  if (p.osm_type && p.osm_id) place.osm = { type: OSM_TYPES[p.osm_type], id: p.osm_id };
  if (p.extra && Object.keys(p.extra).length) place.tags = p.extra;
  if (p.extent) {
    // Photon extent is [minLon, maxLat, maxLon, minLat]
    const [w, n, e, s] = p.extent;
    place.bbox = [w, s, e, n];
  }
  return place;
}

// languages the search index was built with (scripts/data/import-photon.sh)
const photonLang = ["de", "nl", "en", "fr"].includes(language) ? language : "default";

const SETTLEMENT_KINDS = new Set([
  "city",
  "town",
  "village",
  "county",
  "state",
  "country",
  "district",
]);

const normalize = (s: string) =>
  s
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");

/**
 * Combines location-biased results (what's near the map view) with results of the same query
 * without bias. The bias is strong when zoomed in, so typing "Amsterdam" in Berlin would
 * otherwise only show "Amsterdamer Straße". From the unbiased results we keep settlements and
 * exact name matches — the things people mean when they type a city — and put exact matches
 * first. Pure, unit-tested.
 */
export function mergeResults(
  biased: Place[],
  global: Place[],
  query: string,
  limit: number,
): Place[] {
  const q = normalize(query.trim());
  const important = global.filter(
    (p) => SETTLEMENT_KINDS.has(p.kind ?? "") || normalize(p.name) === q,
  );
  // only settlements jump ahead of local results: an exact "Hauptstraße" in another city
  // must not push the local Hauptstraße down
  const exact = important
    .filter((p) => SETTLEMENT_KINDS.has(p.kind ?? "") && normalize(p.name) === q)
    .slice(0, 2);
  const others = important.filter((p) => !exact.includes(p)).slice(0, 1);
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const p of [...exact, ...biased, ...others]) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out.slice(0, limit);
}

async function photonSearch(params: URLSearchParams, signal?: AbortSignal): Promise<Place[]> {
  const res = await fetch(`/api/search/api?${params}`, signal ? { signal } : {});
  if (!res.ok) throw new Error(`search failed: ${res.status}`);
  const data = (await res.json()) as PhotonResponse;
  return data.features.map(placeFromPhoton);
}

export async function searchPlaces(
  query: string,
  opts: { near?: LngLat; zoom?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<Place[]> {
  const limit = opts.limit ?? 8;
  const base = { q: query, limit: String(limit), lang: photonLang };
  if (!opts.near) return photonSearch(new URLSearchParams(base), opts.signal);

  const biased = new URLSearchParams(base);
  biased.set("lon", opts.near[0].toFixed(5));
  biased.set("lat", opts.near[1].toFixed(5));
  // Strong location bias when zoomed in, weak when looking at the whole country
  biased.set("zoom", String(Math.round(Math.min(16, Math.max(4, opts.zoom ?? 12)))));
  biased.set("location_bias_scale", "0.3");
  const [near, global] = await Promise.all([
    photonSearch(biased, opts.signal),
    // the unbiased query is best effort: if it fails, local results are still shown
    photonSearch(new URLSearchParams({ ...base, limit: "5" }), opts.signal).catch((err) => {
      if ((err as Error).name === "AbortError") throw err;
      return [] as Place[];
    }),
  ]);
  return mergeResults(near, global, query, limit);
}

export async function reverseGeocode(
  lngLat: LngLat,
  signal?: AbortSignal,
): Promise<Place | undefined> {
  const params = new URLSearchParams({
    lon: lngLat[0].toFixed(6),
    lat: lngLat[1].toFixed(6),
    limit: "1",
    lang: photonLang,
    radius: "0.3",
  });
  const res = await fetch(`/api/search/reverse?${params}`, signal ? { signal } : {});
  if (!res.ok) return undefined;
  const data = (await res.json()) as PhotonResponse;
  const f = data.features[0];
  return f ? placeFromPhoton(f) : undefined;
}
