import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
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
  /** ISO country code, lower case ("de"), and the state as the search named it. */
  country?: string;
  state?: string;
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
  countrycode?: string;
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
  if (p.countrycode) place.country = p.countrycode.toLowerCase();
  if (p.state) place.state = p.state;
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

/** Photon types of places people search for by name from far away. */
const MAJOR_KINDS = new Set(["city", "state", "country"]);
const SETTLEMENT_KINDS = new Set([...MAJOR_KINDS, "county", "district", "locality"]);

const normalize = (s: string) =>
  s
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");

/** `q` as whole word(s) in `text` (both normalized): "kolner zoo" has "zoo", "zoobrucke" not. */
function wholeWord(text: string, q: string): boolean {
  const boundary = (ch: string | undefined) => ch === undefined || !/[\p{L}\p{N}]/u.test(ch);
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1))
    if (boundary(text[at - 1]) && boundary(text[at + q.length])) return true;
  return false;
}

/**
 * Combines location-biased results (what's near the map view) with results of the same query
 * without bias. The bias is strong when zoomed in, so typing "Amsterdam" in Berlin would
 * otherwise only show "Amsterdamer Straße". Pure, unit-tested.
 *
 * Order: Photon's top unbiased hit if it is a city/state/country (its global ranking knows
 * that "München" means Munich, even when the English name differs), other exact-name
 * cities, then the local results, then one more settlement. Far-away streets never jump
 * ahead of local ones.
 *
 * Local results that have the query as a whole word come first ("Kölner Zoo" before
 * "Zoobrücke"), well-known ones (Wikidata) first among those. A well-known place far away of
 * exactly that name ("Brandenburger Tor") comes before the local results only when nothing
 * near the view has that word in its name: near Cologne, "Hauptbahnhof" means Köln
 * Hauptbahnhof, not Halle's; near Amsterdam "Albert Heijn" means the shop round the corner.
 */
export function mergeResults(
  biased: Place[],
  global: Place[],
  query: string,
  limit: number,
  /** The map view: results within `radiusKm` of `center` count as near. */
  view?: { center: LngLat; radiusKm: number },
): Place[] {
  const q = normalize(query.trim());
  const lead = global[0] && MAJOR_KINDS.has(global[0].kind ?? "") ? [global[0]] : [];
  const exact = global
    .filter((p) => MAJOR_KINDS.has(p.kind ?? "") && normalize(p.name) === q)
    .slice(0, 2);
  const others = global
    .filter((p) => SETTLEMENT_KINDS.has(p.kind ?? "") && !exact.includes(p) && !lead.includes(p))
    .slice(0, 1);
  const isStreet = (p: Place) => p.category?.startsWith("highway=") ?? false;
  const hasWord = (p: Place) => q.length >= 2 && wholeWord(normalize(p.name), q);
  const wellKnown = (p: Place) => !!p.tags?.wikidata && !isStreet(p);
  const near = (p: Place) => !view || distanceM(p.lngLat, view.center) <= view.radiusKm * 1000;
  // stable: Photon's order within each group
  const score = (p: Place) => (hasWord(p) ? 2 : 0) + (hasWord(p) && wellKnown(p) ? 1 : 0);
  const ranked = biased
    .map((p, i) => ({ p, i, s: score(p) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ p }) => p);
  const landmark = global.find(
    (p) => normalize(p.name) === q && wellKnown(p) && !lead.includes(p) && !exact.includes(p),
  );
  const localMatch = biased.some((p) => hasWord(p) && !isStreet(p) && near(p));
  const local = !landmark ? ranked : localMatch ? [...ranked, landmark] : [landmark, ...ranked];
  // dedupe by id and by what the user sees: OSM often has a city as node *and* boundary,
  // and long streets as several ways ("Amsterdamer Straße, 13347 Berlin" twice)
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const p of [...lead, ...exact, ...local, ...others]) {
    const looks = `${normalize(p.name)}|${p.address ?? ""}`;
    if (seen.has(p.id) || seen.has(looks)) continue;
    seen.add(p.id);
    seen.add(looks);
    out.push(p);
  }
  return out.slice(0, limit);
}

async function photonSearch(params: URLSearchParams, signal?: AbortSignal): Promise<Place[]> {
  const res = await fetch(`/api/search/api?${params}`, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`search failed: ${res.status}`);
  const data = (await res.json()) as PhotonResponse;
  return data.features.map(placeFromPhoton);
}

/**
 * The full search entry (address, opening hours, website …) of a place known only by name,
 * position and OSM id, as when it comes from a shared link: the same OSM object near there.
 */
export async function lookupPlace(
  place: Place,
  signal?: AbortSignal,
  lang: string = photonLang,
): Promise<Place | undefined> {
  if (!place.osm) return undefined;
  const params = new URLSearchParams({
    q: place.name,
    limit: "15",
    lang,
    lon: place.lngLat[0].toFixed(5),
    lat: place.lngLat[1].toFixed(5),
    zoom: "16",
    location_bias_scale: "0.1",
  });
  const found = await photonSearch(params, signal);
  return found.find((p) => p.osm?.type === place.osm?.type && p.osm?.id === place.osm?.id);
}

/**
 * The place's name in its own language (OSM `name`), when the UI shows a translation:
 * "Cologne Cathedral" → "Kölner Dom". Undefined if it's the same or unknown.
 */
export async function nativeName(place: Place, signal?: AbortSignal): Promise<string | undefined> {
  if (place.tags?.name) return place.tags.name !== place.name ? place.tags.name : undefined;
  const found = await lookupPlace(place, signal, "default").catch(() => undefined);
  return found && found.name !== place.name ? found.name : undefined;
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
  // Strong location bias when zoomed in, weak when looking at the whole country. Two levels
  // tighter than the view: at the view's own zoom a stop called just "Hauptbahnhof" 25 km away
  // beats "Köln Hauptbahnhof" in the middle of the map. Far places come from the global query.
  biased.set("zoom", String(Math.round(Math.min(16, Math.max(4, (opts.zoom ?? 12) + 2)))));
  biased.set("location_bias_scale", "0.3");
  const [near, global] = await Promise.all([
    photonSearch(biased, opts.signal),
    // the unbiased query is best effort: if it fails, local results are still shown
    photonSearch(new URLSearchParams({ ...base, limit: "5" }), opts.signal).catch((err) => {
      if ((err as Error).name === "AbortError") throw err;
      return [] as Place[];
    }),
  ]);
  // about half the width of the view: what the user is looking at
  const radiusKm = Math.max(10, 40_000 / 2 ** (opts.zoom ?? 12));
  return mergeResults(near, global, query, limit, { center: opts.near, radiusKm });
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
  const res = await fetch(`/api/search/reverse?${params}`, { signal: withTimeout(signal) });
  if (!res.ok) return undefined;
  const data = (await res.json()) as PhotonResponse;
  const f = data.features[0];
  return f ? placeFromPhoton(f) : undefined;
}

/**
 * Places of given OSM tags (e.g. "amenity:restaurant") around a point, nearest first,
 * including their OSM details (opening hours, cuisine, …). Uses Photon's reverse search with
 * tag filters.
 */
export async function nearbyPlaces(
  center: LngLat,
  osmTags: string[],
  opts: { radiusKm?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<Place[]> {
  const params = new URLSearchParams({
    lon: center[0].toFixed(6),
    lat: center[1].toFixed(6),
    radius: String(opts.radiusKm ?? 1),
    limit: String(opts.limit ?? 50),
    lang: photonLang,
  });
  for (const tag of osmTags) params.append("osm_tag", tag);
  const res = await fetch(`/api/search/reverse?${params}`, { signal: withTimeout(opts.signal) });
  if (!res.ok) throw new Error(`nearby search failed: ${res.status}`);
  const data = (await res.json()) as PhotonResponse;
  return data.features.map(placeFromPhoton).filter((p) => p.name && !/^-?\d/.test(p.name));
}
