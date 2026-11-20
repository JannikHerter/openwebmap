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

export async function searchPlaces(
  query: string,
  opts: { near?: LngLat; zoom?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<Place[]> {
  const params = new URLSearchParams({
    q: query,
    limit: String(opts.limit ?? 8),
    lang: photonLang,
  });
  if (opts.near) {
    params.set("lon", opts.near[0].toFixed(5));
    params.set("lat", opts.near[1].toFixed(5));
    // Strong location bias when zoomed in, weak when looking at the whole country
    params.set("zoom", String(Math.round(Math.min(16, Math.max(4, opts.zoom ?? 12)))));
    params.set("location_bias_scale", "0.3");
  }
  const res = await fetch(`/api/search/api?${params}`, opts.signal ? { signal: opts.signal } : {});
  if (!res.ok) throw new Error(`search failed: ${res.status}`);
  const data = (await res.json()) as PhotonResponse;
  return data.features.map(placeFromPhoton);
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
