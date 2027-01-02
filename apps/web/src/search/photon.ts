import type { ChargeLocation, Facility } from "@openwebmap/shared";
import { streetLine, townLine } from "@openwebmap/shared/addresses";
import type { Visit } from "../directions/visits.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { checkShare, withTimeout } from "../lib/http.ts";
import { language, t } from "../lib/i18n.ts";
import { kindLabel, servesFood } from "../place/osmLabels.ts";
import { railStationName } from "./railStation.ts";
import { isStation, STATION_M, stationsForListings } from "./stationListings.ts";

/** A place shown in the UI (search result, POI, dropped pin, ...). */
export interface Place {
  id: string;
  name: string;
  /** The map's own name alongside a translation or a shared link's title. */
  localName?: string;
  lngLat: LngLat;
  /** One-line address / context, e.g. "Hauptstraße 5, 10115 Berlin". */
  address?: string;
  /** The coordinates are only a rough hint, even if the file also supplied an address. */
  approximate?: boolean;
  /** The geocoder's address in parts (the card puts a better one in its place, see place/address.ts). */
  addr?: { street?: string; housenumber?: string; postcode?: string; city?: string };
  /** An address's street in the other languages: the name on the sign, when the app's is another. */
  streetNames?: string[];
  /** Its abbreviations and official names ("KaDeWe"): searched by, not shown. */
  otherNames?: string[];
  /** OSM main tag, e.g. "amenity=restaurant". */
  category?: string;
  /** Other tags the same object was found under (nearby search: a museum that is an attraction). */
  otherCategories?: string[];
  osm?: { type: "node" | "way" | "relation"; id: number };
  /** A car park OSM marks for hikers (hiking=yes; from the transit service's car parks). */
  hiking?: boolean;
  /** Fast charger selected by the EV planner. Time depends on the route and range. */
  charger?: { source: ChargeLocation["source"]; powerKw: number };
  facility?: Facility;
  /** As a stop of the trip: how long to stay there, and its times. */
  visit?: Visit;
  tags?: Record<string, string>;
  /** [west, south, east, north] for areas like cities. */
  bbox?: [number, number, number, number];
  /** Coordinates the user picked, not a known place. */
  isPin?: boolean;
  /** A pin named after the place of the index nearest to it: "Near …" on its card. */
  namedNear?: boolean;
  isMyLocation?: boolean;
  /** The car's direction of travel there: a route asked for while driving begins in it. */
  headingDeg?: number;
  /** A route refresh had to keep this stop's previous GPS position. */
  locationRefreshError?: "denied" | "unavailable";
  /** Photon result type: house, street, city, district, county, state, country, other … */
  kind?: string;
  /** ISO country code, lower case ("de"), and the state as the search named it. */
  country?: string;
  state?: string;
  /** The town it is in, as the search named it (open reviews often name it: "Rijksmuseum Amsterdam"). */
  city?: string;
}

interface PhotonProperties {
  osm_type?: "N" | "W" | "R";
  osm_id?: number;
  osm_key?: string;
  osm_value?: string;
  type?: string;
  name?: string;
  local_name?: string;
  housenumber?: string;
  street?: string;
  street_names?: string[];
  other_names?: string[];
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

export interface PhotonFeature {
  geometry: { coordinates: LngLat };
  properties: PhotonProperties;
}

interface PhotonResponse {
  /** The query is the word for a kind of place ("museum", in any language): only when it is. */
  kind_word?: boolean;
  features: PhotonFeature[];
}

const OSM_TYPES = { N: "node", W: "way", R: "relation" } as const;

/** "Germany" / "Deutschland" / "Duitsland" from the code, whatever language Photon answered in. */
const countryNames = (() => {
  try {
    return new Intl.DisplayNames([language], { type: "region" });
  } catch {
    return undefined;
  }
})();

/** The country's name in the UI language ("de" → "Germany"), if the browser knows it. */
export function countryName(code: string | undefined): string | undefined {
  try {
    return (code && countryNames?.of(code.toUpperCase())) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * A place (not an address or a street) whose address has no house number: the street is the
 * geocoder's guess, the nearest named way (the Rijksmuseum's area has no `addr:*`, its nearest
 * street is Paulus Potterstraat, its address Museumstraat 1; a station's is often a tunnel or a
 * platform). Shown as "near Paulus Potterstraat", not as if it were the address.
 */
export const isNearStreet = (p: { type?: string; street?: string; housenumber?: string }) =>
  p.type === "house" && !!p.street && !p.housenumber;

export function formatAddress(p: PhotonProperties, includeName = false): string {
  const street = isNearStreet(p)
    ? t("nearStreet", { street: p.street ?? "" })
    : streetLine(p.countrycode, p.street, p.housenumber);
  const city = townLine(p.countrycode, p.postcode, p.city ?? p.locality ?? p.district);
  const parts = [includeName ? p.name : undefined, street, city];
  if (!p.city && !p.street) parts.push(p.county, p.state);
  // the own-language query answers "Deutschland" in an English UI
  parts.push(countryName(p.countrycode) || p.country);
  return [...new Set(parts.filter((x): x is string => !!x && x !== p.name))].join(", ");
}

/** OSM's list values as text: "Bahnhofsgarage;Konzerthausgarage" → "Bahnhofsgarage / Konzerthausgarage". */
export const tidyName = (name: string) => name.replace(/\s*;\s*/g, " / ").trim();

// A numbered facility can be the result of an address search. Keep its address as the title.
const FACILITIES = new Set([
  "amenity=drinking_water",
  "amenity=toilets",
  "amenity=atm",
  "leisure=playground",
]);

export function placeFromPhoton(f: PhotonFeature): Place {
  const p = f.properties;
  const category = p.osm_key && p.osm_value ? `${p.osm_key}=${p.osm_value}` : undefined;
  const name = tidyName(
    p.name ??
      (!p.housenumber && category && FACILITIES.has(category) ? kindLabel(category) : undefined) ??
      (streetLine(p.countrycode, p.street, p.housenumber) || p.city || p.country || "?"),
  );
  // (an Overture place by its own id: stays the same bookmark when the data is rebuilt)
  const overture = p.extra?.["overture:id"];
  const place: Place = {
    id:
      p.osm_type && p.osm_id
        ? `${p.osm_type}${p.osm_id}`
        : overture
          ? `overture:${overture}`
          : `${f.geometry.coordinates.join(",")}`,
    name,
    lngLat: f.geometry.coordinates,
  };
  const localName = p.local_name ?? p.extra?.name;
  if (localName) place.localName = localName;
  const address = formatAddress(p);
  if (address) place.address = address;
  const addr = {
    ...(p.street ? { street: p.street } : {}),
    ...(p.housenumber ? { housenumber: p.housenumber } : {}),
    ...(p.postcode ? { postcode: p.postcode } : {}),
    ...((p.city ?? p.locality) ? { city: p.city ?? p.locality } : {}),
  };
  if (Object.keys(addr).length) place.addr = addr;
  if (p.street_names?.length) place.streetNames = p.street_names;
  if (p.other_names?.length) place.otherNames = p.other_names;
  if (category) place.category = category;
  // Photon has no type for the municipality of many cities, most of Poland's: Łódź is "other", and a
  // village called so a "city"
  if (p.type)
    place.kind = p.type === "other" && category === "boundary=administrative" ? "city" : p.type;
  if (p.countrycode) place.country = p.countrycode.toLowerCase();
  if (p.state) place.state = p.state;
  if (p.city && p.city !== name) place.city = p.city;
  if (p.osm_type && p.osm_id) place.osm = { type: OSM_TYPES[p.osm_type], id: p.osm_id };
  if (p.extra && Object.keys(p.extra).length) place.tags = p.extra;
  if (p.extent) {
    // Photon extent is [minLon, maxLat, maxLon, minLat]
    const [w, n, e, s] = p.extent;
    place.bbox = [w, s, e, n];
  }
  return place;
}

// (names in a language the index lacks come as in the place's own: the server takes it for "default")
export const photonLang: string = language;

/** Photon types of places people search for by name from far away. */
const MAJOR_KINDS = new Set(["city", "state", "country"]);
const SETTLEMENT_KINDS = new Set([...MAJOR_KINDS, "county", "district", "locality"]);

export const isSettlement = (place: Place) => SETTLEMENT_KINDS.has(place.kind ?? "");

/** The first city, town or district among search results, else the first result: the town a short plus code names. */
export const firstSettlement = (places: Place[]): Place | undefined =>
  places.find((p) => SETTLEMENT_KINDS.has(p.kind ?? "")) ?? places[0];

const normalize = (s: string) =>
  s
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");

/** A shared link can keep its own title when the geocoder fills in the details. */
export function cardLocalName(place: Place): string | undefined {
  const local = tidyName(place.localName ?? "");
  const key = (name: string) => normalize(name).replace(/\s+/g, " ");
  return local && key(local) !== key(tidyName(place.name)) ? local : undefined;
}

/** `q` as whole word(s) in `text` (both normalized): "kolner zoo" has "zoo", "zoobrucke" not. */
function wholeWord(text: string, q: string): boolean {
  const boundary = (ch: string | undefined) => ch === undefined || !/[\p{L}\p{N}]/u.test(ch);
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1))
    if (boundary(text[at - 1]) && boundary(text[at + q.length])) return true;
  return false;
}

/** Allow one spelling difference ("Cruyff" / "Cruijff"). Keep short qualifiers and numbers exact. */
function closeSpelling(typed: string[], name: string[]): boolean {
  if (!typed.length || typed.length !== name.length) return false;
  let changed = false;
  for (const [i, a] of typed.entries()) {
    const b = name[i] ?? "";
    if (a === b) continue;
    const n = Math.min(a.length, b.length);
    if (changed || n < 5 || /\p{N}/u.test(a + b)) return false;
    let start = 0;
    while (start < n && a[start] === b[start]) start++;
    let end = 0;
    while (start + end < n && a.at(-1 - end) === b.at(-1 - end)) end++;
    if (Math.max(a.length, b.length) - start - end > 2) return false;
    changed = true;
  }
  return true;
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
/** How long the far and native-name queries may hold up suggestions. */
const OPTIONAL_DEADLINE_MS = 1200;

const PART_OF_STATION = new Set([
  "railway=site",
  "railway=platform",
  "public_transport=platform",
  "public_transport=stop_position",
  "railway=stop",
  "railway=subway_entrance",
  "railway=train_station_entrance",
  "railway=yard",
  "railway=service_station",
  "building=train_station",
]);

function inBounds([lon, lat]: LngLat, [w, s, e, n]: NonNullable<Place["bbox"]>) {
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

function called(p: Place, text: string, key = normalize) {
  return key(p.name) === text || (!!p.localName && key(p.localName) === text);
}

const STATION_QUALIFIER = / (?:central|main)$/i;

function railResults(
  query: string,
  name: string,
  filtered: Place[],
  results: Place[],
  global: Place[],
  hasWord: (p: Place) => boolean,
) {
  const first = results[0];
  const key = (s: string) => brandWords(s).join(" ");
  const text = key(query);
  if (
    first &&
    (hasWord(first) ||
      called(first, text, key) ||
      called(first, text.replace(/ station$/, ""), key))
  )
    return results;
  // Match the whole name even across punctuation ("Brussels-Central"). A prefix
  // would also accept "Värnamo" for "Varna".
  const typed = key(name);
  const town = typed.replace(STATION_QUALIFIER, "");
  // A station may outrank a city of the same name elsewhere ("Victoria").
  const match = filtered.find((p) => called(p, town, key));
  const city = match?.category === "place=city" ? match : undefined;
  const named = (p: Place) =>
    called(p, typed, key) ||
    called(p, `${typed} station`, key) ||
    p.otherNames?.some((n) => key(n) === typed);
  const inTown = (p: Place) =>
    called(p, town, key) ||
    (!!p.city &&
      (key(p.city) === town ||
        (city && city.country === p.country && (p.city === city.name || p.city === city.city))));
  const station = (p: Place) => p.category === "railway=station";
  const building = (p: Place) => p.category === "building=train_station";
  if (first && (station(first) || building(first)) && (named(first) || inTown(first)))
    return results;
  // A station named like the city can be in another country.
  const sameCountry = (p: Place) => !city || p.country === city.country;
  const stations = filtered.filter((p) => station(p) && sameCountry(p));
  // The address can name the city in the UI language ("Nürnberg" for
  // "Nuremberg"). Use its bounds only as a fallback for ordinary results.
  const fallback = (city ? results.concat(global) : results).filter((p) => {
    if ((!building(p) && !station(p)) || !sameCountry(p)) return false;
    return named(p) || inTown(p) || (city?.bbox && inBounds(p.lngLat, city.bbox));
  });
  const found =
    stations.find(named) ?? stations.find(inTown) ?? fallback.find(building) ?? fallback[0];
  if (found) return [results.find((p) => p.id === found.id) ?? found, ...results];
  // When the city is known but its station isn't, don't let Enter choose a place
  // matching only "railway station".
  return city ? results.filter(hasWord) : results;
}

const STATION_TYPE =
  /^(air|airport|bus|coach|train|railway|charging|gas|petrol|filling|service|fire|police)$/i;

/** A name followed by "Station". Leave searches for a kind of station alone. */
function stationQuery(query: string): string | undefined {
  const words = query.trim().split(/\s+/);
  if (words.pop()?.toLowerCase() !== "station") return;
  const last = words.at(-1);
  if (!last || STATION_TYPE.test(last)) return;
  return words.join(" ");
}

const stationService = (p: Place) =>
  /^amenity=(atm|telephone|taxi|bicycle_rental)$/.test(p.category ?? "");

/**
 * Shops can have "Station" in their address when the station's name lacks it. Only add
 * the missing station beside the first result, with the entire name before "Station".
 * The filtered search can drop words too, including a shop's name.
 */
function missingStation(query: string, name: string, filtered: Place[], results: Place[]) {
  const first = results[0];
  if (!first) return;
  const matches = (p: Place) => isStation(p) && called(p, name);
  // A service may carry the station's name, or appear a second time as its address.
  const service =
    stationService(first) ||
    (first.category === "place=house" &&
      first.address &&
      results.some(
        (p) => p.name === first.name && p.address === first.address && stationService(p),
      ));
  const shop = first.category?.startsWith("shop=") || servesFood(first.category);
  if (!service && (!shop || called(first, query.replace(/\s+/g, " ")))) return;
  if (results.some(matches)) return;
  return filtered.find((p) => matches(p) && distanceM(p.lngLat, first.lngLat) < 500);
}

/**
 * What has a station's name because it is part of the station: its building, its heritage
 * listing, its stops, platforms and entrances, its railway land, the bus station and taxi rank
 * in front of it. Not a landmark the station is named after (Brandenburger Tor, Museumsinsel,
 * Alexanderplatz).
 */
const OF_STATION =
  /^(building|railway|public_transport)=|^historic=heritage$|^amenity=(bus_station|taxi)$|^landuse=railway$/;

/** Not what someone searching "IKEA" or a café's name means, unless they ask for it. */
const BESIDE_PLACES = new Set([
  "amenity=bicycle_parking",
  "amenity=parking",
  "amenity=parking_entrance",
  "highway=bus_stop",
]);

/**
 * How people write station names → how OSM names them: "Köln Hbf" is "Köln Hauptbahnhof",
 * "Utrecht CS" is "Utrecht Centraal". Photon doesn't know these abbreviations.
 */
export function expandAbbreviations(query: string): string {
  return query
    .replace(/\bHbf\b\.?/gi, "Hauptbahnhof")
    .replace(/\b(Bhf|Bf)\b\.?/gi, "Bahnhof")
    .replace(/\bCS\b/g, "Centraal");
}

/** Nearest stores of a chain among the suggestions (Google shows about as many). */
const BRAND_STORES = 4;

/** Words of a brand or query as the geocoder keys them: "McDonald's" = "mcdonalds". */
export function brandWords(s: string): string[] {
  return normalize(s)
    .replace(/['’`´.]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Places whose `brand` begins with the query's words: "aldi" → Aldi Süd and Aldi Nord. */
function brandMatcher(q: string): (p: Place) => boolean {
  const words = brandWords(q);
  return (p) => {
    const brand = p.tags?.brand;
    if (!brand || !words.length) return false;
    return brand.split(";").some((b) => {
      const bw = brandWords(b);
      return words.every((w, i) => bw[i] === w);
    });
  };
}

/** A chain the query names ("IKEA", "Aldi"): its name as its stores spell it, and the query. */
export interface BrandMatch {
  name: string;
  query: string;
  /** OSM main tag of its stores (the icon). */
  category?: string;
}

/**
 * The chain's name as its stores spell it: those branded with exactly the typed name if any
 * ("ok": OK, though OK express stations are nearer), else all of them ("aldi": Aldi Süd); the
 * more common spelling ("ALDI SÜD" and "Aldi Süd"), the nearest on a tie. Undefined without
 * stores.
 */
export function brandMatch(query: string, stores: Place[]): BrandMatch | undefined {
  const first = stores[0];
  if (!first) return undefined;
  const typed = brandWords(query).join(" ");
  const brandOf = (p: Place) => p.tags?.brand?.split(";")[0]?.trim() || p.name;
  const exact = stores.filter((p) => brandWords(brandOf(p)).join(" ") === typed);
  const counts = new Map<string, number>();
  for (const p of exact.length ? exact : stores) {
    counts.set(brandOf(p), (counts.get(brandOf(p)) ?? 0) + 1);
  }
  let name = brandOf(exact[0] ?? first);
  for (const [n, c] of counts) if (c > (counts.get(name) ?? 0)) name = n;
  return { name, query: query.trim(), ...(first.category ? { category: first.category } : {}) };
}

/** Car parks and stops called after the store they serve ("IKEA Parkplatz", "Lidl"). */
const BESIDE_VALUES = new Set([
  "parking",
  "parking_entrance",
  "bicycle_parking",
  "car_sharing",
  "bus_station",
  "bus_stop",
]);
/** Buildings, land use, towers, platforms: beside a store when named just like the chain. */
const BESIDE_KEYS = new Set(["building", "landuse", "man_made", "public_transport"]);

/**
 * What stands beside a chain's store and carries its name: its car park or bus stop, and the
 * building, land use or tower named just like the chain (the geocoder's `is_beside`, without
 * settlements: a hamlet called "Wolf" is a place of its own; and "BMW Headquarters" is a
 * building to go to, not one beside a BMW dealer).
 */
function besideStore(p: Place, chain: string[]): boolean {
  const [key = "", value = ""] = (p.category ?? "").split("=");
  return (
    BESIDE_VALUES.has(value) ||
    (BESIDE_KEYS.has(key) && brandWords(p.name).join(" ") === chain.join(" "))
  );
}

/** Stores beyond this many times the nearest one's distance (+ 30 km, at most + 100 km) aren't suggested. */
const STORE_SPREAD = 3;

/** A place called what was typed counts as around the map up to here, also beyond the view: in the country the next doctor is 24 km away. */
const AROUND_KM = 100;

/** An airport's terminals are at most this far from the middle of it, in metres. */
const TERMINAL_M = 5000;

/**
 * Villages, mountains, stations and sights: whoever types a word of their name often means one far
 * away ("eiffel"). Every town has the rest, like a cinema (the geocoder's `geographic`).
 */
const GEOGRAPHIC =
  /^(place|boundary|natural|water|waterway|mountain_pass|railway|aeroway|tourism|historic|man_made)=/;

/** A store this near (and in the view) leads whatever else is called so, at any zoom. */
const NEAR_STORE_KM = 15;

/**
 * Whether a chain's nearest stores lead the suggestions (else they aren't shown, as without a
 * chain): when the nearest is in the view and within 15 km, or nothing in the view carries the
 * word but the chain's own places. "praxis" in Cologne: the doctors' practices, not Dutch DIY
 * stores 70 km away, however far the map is zoomed out; "ikea" in Riedlingen: the stores
 * (nothing there is called "IKEA").
 */
export function chainLeads(
  stores: Place[],
  local: Place[],
  query: string,
  view: { center: LngLat; radiusKm: number },
): boolean {
  const nearest = stores[0];
  if (!nearest) return false;
  const inView = (p: Place) => distanceM(p.lngLat, view.center) <= view.radiusKm * 1000;
  const nearKm = Math.min(view.radiusKm, NEAR_STORE_KM);
  if (distanceM(nearest.lngLat, view.center) <= nearKm * 1000) return true;
  const words = brandWords(query);
  const keys = new Set(stores.map((p) => brandWords(p.tags?.brand ?? p.name).join(" ")));
  const theirs = (p: Place) =>
    (p.tags?.brand ?? "").split(";").some((b) => keys.has(brandWords(b).join(" ")));
  return !local.some(
    (p) =>
      inView(p) &&
      words.every((w) => wholeWord(normalize(p.name), w)) &&
      !theirs(p) &&
      !besideStore(p, words),
  );
}

/**
 * The stores worth suggesting: not far beyond the nearest one ("quick" in Hamburg: the one 9 km
 * away, not the next at 114 and 419 km; IKEA's 46–107 km near Riedlingen all; ING's office in
 * Nürnberg 150 km from Munich, not those in Frankfurt and Luxembourg).
 */
export function nearStores(stores: Place[], center: LngLat): Place[] {
  const first = stores[0];
  if (!first) return [];
  const d0 = distanceM(first.lngLat, center);
  const max = Math.min(Math.max(STORE_SPREAD * d0, d0 + 30_000), d0 + 100_000);
  return stores.filter((p) => distanceM(p.lngLat, center) <= max);
}

/**
 * The nearest stores of the chain `query` names, nearest first (the geocoder's `/brand`,
 * one per site, only things with that brand: no bus stops or towers called "IKEA"). Empty
 * when the query names no chain, or when the search server doesn't know `/brand` (Photon).
 */
export async function brandStores(
  query: string,
  near: LngLat | undefined,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<Place[]> {
  return recentPlaces(brandUrl(query, near, opts.limit ?? 10), opts.signal, true);
}

function brandUrl(query: string, near: LngLat | undefined, limit: number): string {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    lang: photonLang,
  });
  if (near) {
    params.set("lon", near[0].toFixed(5));
    params.set("lat", near[1].toFixed(5));
  }
  return `/api/search/brand?${params}`;
}

/** The geocoder's `/along`: what to look for close to a line. */
export interface AlongQuery {
  osmTags?: string[];
  /** Filters on extra tags (`osm_extra`): "cuisine:pizza". */
  extra?: string[];
  /** A chain, or words of a name. */
  name?: string;
}

/**
 * Places within `withinM` of an encoded line (5 decimals), spread over all of it, and how many
 * there are. Undefined when the search server doesn't know `/along` (an older one, or Photon).
 */
export async function placesAlong(
  line: string,
  withinM: number,
  query: AlongQuery,
  signal?: AbortSignal,
  limit = 40,
): Promise<{ places: Place[]; total: number; complete: boolean } | undefined> {
  const params = new URLSearchParams({
    line,
    within: String(withinM),
    limit: String(limit),
    lang: photonLang,
  });
  for (const tag of query.osmTags ?? []) params.append("osm_tag", tag);
  for (const extra of query.extra ?? []) params.append("osm_extra", extra);
  if (query.name) params.set("q", query.name);
  const res = await fetch(`/api/search/along?${params}`, { signal: withTimeout(signal) });
  if (res.status === 404) return undefined;
  checkShare(res);
  if (!res.ok) throw new Error(`search along the route failed: ${res.status}`);
  const data = (await res.json()) as PhotonResponse & { total: number; complete: boolean };
  // (what somebody typed may begin with a number: "7-Eleven")
  const places = data.features.map(placeFromPhoton).filter((p) => query.name || hasName(p));
  return { places, total: data.total, complete: data.complete };
}

/** Not only a number. (A place without a name is called by its address, "12 Rue Haute".) */
const hasName = (p: Place) =>
  !!p.name &&
  (!/^-?\d/.test(p.name) ||
    (!!p.addr?.street &&
      p.name === tidyName(streetLine(p.country, p.addr.street, p.addr.housenumber))));

const TOWNS = new Set(["place=city", "place=town"]);
const TOWN_PLACES = new Set([...TOWNS, "place=village"]);

/**
 * People search for it by name from far away. (The node of a city whose municipality is called
 * otherwise is a "district" to Photon: Konya, in the province of that name.)
 */
const isMajor = (p: Place) => MAJOR_KINDS.has(p.kind ?? "") || TOWNS.has(p.category ?? "");

/**
 * A municipality's representative point can be kilometres from town (Oberstdorf).
 * Keep its card and outline, but use the settlement for directions. The node can be
 * a "district" and only appear in one of the queries, or in several under the same id.
 * Without a node it can be the town's own area (Toruń is a municipality and a place=city).
 */
function townCenters(places: Place[], candidates = places): Place[] {
  const towns = candidates.filter((p) => TOWN_PLACES.has(p.category ?? ""));
  if (!towns.length) return places;
  const centers = new Map<string, Place>();
  for (const p of places) {
    if (p.kind !== "city" || p.category !== "boundary=administrative" || !p.bbox || !p.country)
      continue;
    const bounds = p.bbox;
    const inside = towns.filter((town) => {
      if (!inBounds(town.lngLat, bounds)) return false;
      // placeFromPhoton keeps city only when it names a different municipality.
      return town.country === p.country && town.name === p.name && !town.city;
    });
    const nodes = inside.filter((town) => town.osm?.type === "node");
    const found = new Map((nodes.length ? nodes : inside).map((town) => [town.id, town]));
    const [town] = found.values();
    if (!town || found.size !== 1) continue;
    const centered = { ...p, lngLat: town.lngLat };
    centers.set(p.id, centered);
    centers.set(town.id, centered);
  }
  // Keep the higher of the two ranks, even when the node came first.
  return centers.size ? [...new Set(places.map((p) => centers.get(p.id) ?? p))] : places;
}

export function mergeResults(
  biased: Place[],
  global: Place[],
  query: string,
  limit: number,
  /** The map view: results within `radiusKm` of `center` count as near. */
  view?: { center: LngLat; radiusKm: number },
  /**
   * The (location-biased) query with names in their own language (OSM `name`): "Kölner Dom" is the
   * cathedral even where the UI calls it "Cologne Cathedral" or "Dom van Keulen".
   */
  native: Place[] = [],
  /**
   * A lookup filtered to stations for a station name, otherwise to aerodromes: "Schiphol"
   * means Amsterdam Airport Schiphol, which Photon ranks below the hamlet of that name.
   */
  filtered: Place[] = [],
  /**
   * The nearest stores of the chain the query names (geocoder `/brand`, nearest first): "IKEA"
   * means the IKEA stores near the map, not the tower or bus stop called "IKEA".
   */
  brand: Place[] = [],
  /**
   * The query is the word for a kind of place ("museum", "airport"), as the geocoder says: the ones
   * around are meant, not the best known one anywhere (the Louvre, Heathrow). Only a town of
   * exactly that name in the view leads; one in the same country is second, if the geocoder has it first.
   */
  kind = false,
): Place[] {
  const q = normalize(query.trim());
  const near = (p: Place, minKm = 0) =>
    !view || distanceM(p.lngLat, view.center) <= Math.max(view.radiusKm, minKm) * 1000;
  const around = (p: Place) => near(p, AROUND_KM);
  function closest(places: Place[], center: LngLat, max = Infinity) {
    let best: Place | undefined;
    for (const p of places) {
      const m = distanceM(p.lngLat, center);
      if (m < max) {
        best = p;
        max = m;
      }
    }
    return best;
  }
  // our country: that of the nearest place found
  const home =
    kind && view
      ? closest(
          biased.filter((p) => p.country && around(p)),
          view.center,
        )?.country
      : undefined;
  // of a kind of place only a town of exactly that name in the view leads (Photon calls a village a
  // "city" too: with a pool in Piscina, that is what is meant)
  const calledSo = (p: Place) => TOWNS.has(p.category ?? "") && normalize(p.name) === q;
  const mayLead = (p: Place) => !kind || (calledSo(p) && near(p));
  // … and one the geocoder has first anywhere, in our country, is second: Çeşme in Turkey is a resort
  // and "fountain", Burg a town and "castle", but in France "stade" is no town in Germany
  const outside = (p: Place) => kind && calledSo(p) && !near(p);
  // a county the geocoder has before a village of its name in it (a "city" to Photon): Doubs is the
  // département
  const beforeItsVillage = (p: Place) => {
    if (p.kind !== "county" || !p.bbox || normalize(p.name) !== q) return false;
    const bounds = p.bbox;
    return global.some(
      (o) =>
        inBounds(o.lngLat, bounds) &&
        isMajor(o) &&
        o.category === "place=village" &&
        normalize(o.name) === q,
    );
  };
  const town = global
    .slice(0, 1)
    .find((p) => outside(p) && (!home || !p.country || p.country === home));
  const lead = global.slice(0, 1).filter((p) => (isMajor(p) || beforeItsVillage(p)) && mayLead(p));
  // (typed with an accent it isn't the name without: "tüv" is no village called Tuv)
  const accents = (s: string) => normalize(s) !== s.toLocaleLowerCase();
  const exact = global
    .filter(
      (p) =>
        isMajor(p) &&
        normalize(p.name) === q &&
        mayLead(p) &&
        (accents(p.name) || !accents(query.trim())),
    )
    .slice(0, 2);
  const others = global
    .filter((p) => isSettlement(p) && !exact.includes(p) && !lead.includes(p))
    .slice(0, 1);
  const isStreet = (p: Place) => p.category?.startsWith("highway=") ?? false;
  // every typed word as a whole word, in any order ("Munich airport" → "Munich
  // International Airport")
  const words = q.split(/\s+/).filter(Boolean);
  // "Notre-Dame" can be written "Notre Dame". Only relax a full name, so a
  // hyphenated word can't match scattered parts of a longer airport name.
  const spaced = (s: string) => s.replace(/(\p{L})[-\u2010](?=\p{L})/gu, "$1 ");
  const fullName = spaced(q);
  // … in the name as shown or in its own language: near Brussels "Grote Markt" is the
  // Grand-Place ("Grand-Place - Grote Markt"), shown in English as "Grand Place"
  const nativeName = new Map(native.map((p) => [p.id, normalize(p.name)]));
  // … or the query is its abbreviation or official name ("KaDeWe"), one of up to 4 letters only in
  // capitals, as the geocoder ranks them ("tum" can be the start of a street's name)
  const abbreviation = q.length > 4 || !/\p{Ll}/u.test(query);
  const hasWord = (p: Place) =>
    q.length >= 2 &&
    ([normalize(p.name), nativeName.get(p.id) ?? ""].some(
      (name) =>
        words.every((w) => wholeWord(name, w)) || (fullName !== q && spaced(name) === fullName),
    ) ||
      (abbreviation && !!p.otherNames?.some((name) => normalize(name) === q)));
  const wellKnown = (p: Place) => !!p.tags?.wikidata && !isStreet(p);
  // parts of a station (platforms, entrances, stop positions, the railway "site") come after
  // the station itself and everything else with that name
  const aboutParking = /park|halte|stop|bus/i.test(q);
  // a chain's name on what stands beside its stores (the IKEA tower, the bus stop, its car
  // park and land use): left out ("ikea parkplatz" is no chain and still finds the car park).
  // Everything else with the word stays, after the stores: "Wolf Apotheke", "Bäckerei Müller".
  const storeClasses = new Set(brand.map((p) => p.category));
  const chainWords = brandWords(q);
  const notAStore = (p: Place) =>
    brand.length > 0 &&
    hasWord(p) &&
    !p.tags?.brand &&
    !storeClasses.has(p.category) &&
    besideStore(p, chainWords);
  const part = (p: Place) =>
    PART_OF_STATION.has(p.category ?? "") || (!aboutParking && BESIDE_PLACES.has(p.category ?? ""))
      ? 1
      : 0;
  // A well-known place far away stays behind those around the map the geocoder ranked before it:
  // it knows how well known. "aok" near Riedlingen is the office there, not one 188 km away.
  const firstAround = biased.findIndex((p) => hasWord(p) && !isStreet(p) && around(p));
  const wellKnownHere = (p: Place, i: number) =>
    wellKnown(p) && (firstAround < 0 || i < firstAround || around(p));
  const score = (p: Place, i: number) => (hasWord(p) ? (wellKnownHere(p, i) ? 3 : 2) : 0);
  // within a group, places near the view before far ones (Photon's bias can still put Halle's
  // Hauptbahnhof before Cologne's), then Photon's order
  // (of a kind of place the geocoder's order stays: it knows which ones are of the kind, whatever
  // they are called: "Lukaskirche" before the bus stop "Kirche")
  const ranked = kind
    ? biased
    : biased
        .map((p, i) => ({ p, i, s: score(p, i) - part(p) * 2, far: near(p) ? 0 : 1 }))
        .sort((a, b) => b.s - a.s || a.far - b.far || a.i - b.i)
        .map(({ p }) => p);
  const free = (p: Place | undefined) => !!p && !lead.includes(p) && !exact.includes(p);
  // Photon's own best unbiased guess, when it is a well-known place: it matches every
  // language's name, so it finds "Kölner Dom" in an English UI (shown as "Cologne
  // Cathedral", which our word match can't see)
  const top = global[0] && wellKnown(global[0]) && free(global[0]) ? global[0] : undefined;
  const exactFar = global.find((p) => normalize(p.name) === q && wellKnown(p) && free(p));
  const nearWord = biased.some((p) => hasWord(p) && !isStreet(p) && near(p));
  // "hno" in the country: the doctors around, not Hnojné in Slovakia, whose name only begins so.
  // With nothing around that is called so ("eiffelt"), it is the landmark being typed.
  // "kino" is the next one too, not "Kino International" in Berlin: if one around would lead instead.
  const next = brand[0] ?? ranked.slice(0, 1).find(hasWord);
  const nextAround = !!next && !isStreet(next) && around(next);
  const givesWay = (p: Place) =>
    nextAround && p.id !== next.id && p.id !== nativeHit?.id && !GEOGRAPHIC.test(p.category ?? "");
  const localWord = (p: Place) =>
    nearWord || (firstAround >= 0 && normalize(p.name).includes(q) && (!hasWord(p) || givesWay(p)));
  // the well-known place named exactly so in its own language, as the UI names it if we can
  const nativeHit = native.find((p) => normalize(p.name) === q && wellKnown(p));
  const shown = nativeHit && [...global, ...biased].find((p) => p.id === nativeHit.id);
  const nativeLandmark = nativeHit && free(shown ?? nativeHit) ? (shown ?? nativeHit) : undefined;
  const strong = nativeLandmark ?? top;
  const landmark =
    // in the view anyway, or nothing near the view has that word: what the user means (of a kind of
    // place the geocoder knows whether it is: the Louvre, but not the best known bakery)
    strong && ((!!view && !kind && near(strong)) || (mayLead(strong) && !localWord(strong)))
      ? strong
      : exactFar && !nearWord && mayLead(exactFar)
        ? exactFar
        : undefined;
  const fallback = landmark ? undefined : (nativeLandmark ?? exactFar);
  // a chain: its nearest stores (after a city of that name), instead of the stores the text
  // search found, which are any of them (the best known, not the nearest; a store with a
  // Wikidata entry is no landmark here). The chain's other places stay: ING's cash machines
  // near by, when its stores are its offices.
  const ofBrand = (p: Place | undefined) =>
    !!p && brand.length > 0 && storeClasses.has(p.category) && brandMatcher(q)(p);
  const chain = brand.length
    ? [...brand.slice(0, BRAND_STORES), ...ranked.filter((p) => !ofBrand(p) && !notAStore(p))]
    : ranked;
  const first = ofBrand(landmark) ? undefined : landmark;
  const after = ofBrand(fallback) ? undefined : fallback;
  const merged = first ? [first, ...chain] : after ? [...chain, after] : chain;
  // On a city map the geocoder's first hit can be a landmark whose spelling differs
  // or whose town is part of the query. A literal match far away needn't be better.
  function keepsLead(here: Place, away: Place): boolean {
    if (here.id === away.id || !view || view.radiusKm > AROUND_KM || kind || brand.length)
      return false;
    if (!here.tags?.wikidata || part(here) || isSettlement(here) || !near(here) || near(away))
      return false;
    // A street can be a sight too, but only by its exact name and with no other global winner.
    if (isStreet(here))
      return normalize(here.name) === q && (!global.length || global[0]?.id === here.id);
    // Keep an explicit request for another landmark. A shared word or town alone isn't enough.
    if (away.tags?.wikidata && hasWord(away)) return false;
    const matches = (name: string, city?: string) => {
      const label = brandWords(name);
      return (
        closeSpelling(chainWords, label) ||
        (!!city && closeSpelling(chainWords, [...label, ...brandWords(city)]))
      );
    };
    const own = native.find((p) => p.id === here.id);
    return (
      matches(here.name, here.city) ||
      matches(own?.name ?? here.localName ?? here.name, own?.city ?? here.city)
    );
  }
  const here = biased[0];
  const local = here && merged[0] && keepsLead(here, merged[0]) ? [here, ...merged] : merged;
  // The station itself instead of its building, heritage listing or a single stop of the same
  // name (Hamburg Hauptbahnhof, Utrecht Centraal, Rotterdam Centraal): its card has the
  // departures, and it is what people searching a station name mean. A landmark beside the
  // station it named stays itself.
  const candidates = [...global, ...biased, ...native];
  const stations = candidates.filter(isStation);
  const asStation = (p: Place) =>
    isStation(p) || !OF_STATION.test(p.category ?? "")
      ? p
      : (stations.find(
          (s) =>
            normalize(s.name) === normalize(p.name) && distanceM(s.lngLat, p.lngLat) < STATION_M,
        ) ?? p);
  const rail = railStationName(q);
  const stationName = !rail && filtered.length ? stationQuery(q) : undefined;
  const airports = rail || stationName ? [] : filtered;
  // … and the airport itself instead of its terminal, if both are among the answers to "airport"
  const airfields = kind
    ? [...candidates, ...airports].filter((p) => p.category === "aeroway=aerodrome")
    : [];
  const asAirport = (p: Place) =>
    p.category === "aeroway=terminal" ? (closest(airfields, p.lngLat, TERMINAL_M) ?? p) : p;
  // dedupe by id and by what the user sees: OSM often has a city as node *and* boundary,
  // and long streets as several ways ("Amsterdamer Straße, 13347 Berlin" twice)
  const seen = new Set<string>();
  const out: Place[] = [];
  // after a city of that name ("Frankfurt" is the city, then its airport), before the rest;
  // or first by its code ("FRA", "EDDF"): in capitals always; in small letters only where no
  // place or well-known name found starts with it ("eddf", "cgn" beside "CGN Pharma GmbH"),
  // not on the way to one ("ber" to Berlin, "bon" to Bonn, not Bonaire's airport)
  const code = queryAsAirportCode(query);
  const aName =
    !!code &&
    query.trim() !== code &&
    candidates.some((p) => (isSettlement(p) || wellKnown(p)) && normalize(p.name).startsWith(q));
  const byCode = (p: Place) =>
    !!code && !aName && [p.tags?.iata, p.tags?.icao].some((c) => c?.trim().toUpperCase() === code);
  // a 3–4 letter word of an airport's name only where a place is called just that ("Bonn",
  // "Hof"): "Bad" and "Den" are the start of many names, and of an airfield's
  // (of a kind of place only if the geocoder has none in the view: it knows the next one)
  const hasAirport =
    kind && biased.some((p) => near(p) && /^aeroway=(aerodrome|terminal)$/.test(p.category ?? ""));
  const airport = airports.find(
    (p) =>
      byCode(p) ||
      (hasWord(p) && (q.length >= 5 || exact.length > 0) && (!kind || (near(p) && !hasAirport))),
  );
  // (Photon calls the IKEA land use in Bielefeld a "locality": no settlement for a chain)
  const settlements = others.filter((p) => !notAStore(p));
  const order = [...lead, ...exact, ...local, ...settlements];
  if (airport) {
    // A distant airfield can share the words of a nearby landmark. Keep the landmark
    // first and still offer the airfield, unless the airport is well known or named in full.
    const best = local[0];
    let index = lead.length + exact.length;
    if (byCode(airport)) index = 0;
    else if (
      index === 0 &&
      !wellKnown(airport) &&
      !around(airport) &&
      spaced(normalize(airport.name)) !== fullName &&
      best &&
      wellKnown(best) &&
      around(best) &&
      hasWord(best)
    ) {
      index = 1;
    }
    order.splice(index, 0, airport);
  }
  // of a kind of place, whatever else is far away comes after all that is around
  const tooFar = (p: Place) => !mayLead(p) && !around(p);
  const rest = stationsForListings(order, stations)
    .map((p) => asAirport(asStation(p)))
    .filter((p) => p.id !== town?.id);
  let close = rest.filter((p) => !tooFar(p));
  let station: Place | undefined;
  if (!kind && !brand.length) {
    if (rail) close = railResults(q, rail, filtered, close, global, hasWord);
    else if (stationName) station = missingStation(q, stationName, filtered, close);
  }
  // (nor does one 40 km away lead, that the geocoder has first around the map, in whatever country)
  const head = station ?? close.find((p) => !outside(p)) ?? close[0];
  for (const p of [
    ...(head ? [head] : []),
    ...(town ? [town] : []),
    ...close,
    ...rest.filter(tooFar),
  ]) {
    const looks = `${normalize(p.name)}|${p.address ?? ""}`;
    if (seen.has(p.id) || seen.has(looks)) continue;
    seen.add(p.id);
    seen.add(looks);
    out.push(p);
  }
  return addressFirst(townCenters(out, candidates), query, near).slice(0, limit);
}

/**
 * The query as an airport code (IATA "FRA", ICAO "EDDF") in capitals, if it can be one: 3–4
 * letters and digits, a letter among them ("1012" is a postcode).
 */
export function queryAsAirportCode(query: string): string | undefined {
  const q = query.trim();
  return /^(?=.*[a-z])[a-z0-9]{3,4}$/i.test(q) ? q.toUpperCase() : undefined;
}

/**
 * "Alexanderplatz 1", "Damrak 1, Amsterdam": someone typing a house number wants that
 * address, not the station or canal of the street's name that Photon ranks first. Results at
 * exactly that address come first (the address itself before shops in it), near before far. The
 * street can be typed by any of its names: "Viru 5" is shown as "Lehmstraße 5" in German. A
 * town typed after a comma goes before all of that ("Viru 5, Rakvere" with the map on Tallinn).
 * French ones are "1 Place Bellecour", however they are typed; a name that only starts with a
 * number ("3 Fonteinen") is no address.
 */
function addressFirst(places: Place[], query: string, near: (p: Place) => boolean): Place[] {
  const key = (s = "") => normalize(s).replace(/\s/g, "");
  const typed = (query.split(",")[0] ?? "").trim();
  const m = /^(.*\D)\s+(\d+\s?(?:[a-z]|bis|ter|quater)?)$/i.exec(typed);
  if (!m && !/^\d+\s?(?:[a-z]|bis|ter|quater)?\s+\D/i.test(typed)) return places;
  const targets = [key(typed), ...(m ? [key(`${m[2]}${m[1]}`)] : [])];
  const named = (p: Place) => !!m && targets.includes(key(p.name));
  const byStreetName = (p: Place) => {
    const n = p.addr?.housenumber;
    return (
      !!n && !!p.streetNames?.some((s) => [s + n, n + s].some((a) => targets.includes(key(a))))
    );
  };
  const at = (p: Place) =>
    named(p) || targets.includes(key(p.address?.split(",")[0])) || byStreetName(p);
  const town = key(query.split(",").slice(1).join(","));
  const inTown = (p: Place) => !!p.addr?.city && town.includes(key(p.addr.city));
  const rank = (p: Place) =>
    (p.category === "place=house" || named(p) ? 0 : 1) + (near(p) ? 0 : 2) + (inTown(p) ? 0 : 4);
  const hits = places.filter(at).sort((a, b) => rank(a) - rank(b));
  return hits.length ? [...hits, ...places.filter((p) => !at(p))] : places;
}

/**
 * Answers of the last searches: typing back and forth ("Kölner Do" → "Kölner D") shows its
 * suggestions again at once, and the same query from the same spot isn't sent twice. Back from
 * a card to a nearby list shows its rows at once.
 */
const recentSearches = new Map<string, KeptAnswer>();
interface KeptAnswer {
  at: number;
  places: Place[];
  radiusKm?: number;
  /** `kind_word` */
  kind?: boolean;
}
const RECENT_SEARCHES = 100;
const RECENT_SEARCH_MS = 5 * 60_000;

function cachedAnswer(url: string) {
  const hit = recentSearches.get(url);
  return hit && Date.now() - hit.at < RECENT_SEARCH_MS ? hit : undefined;
}

function keepAnswer(url: string, places: Place[], radiusKm?: number, kind?: boolean): KeptAnswer {
  const answer = {
    at: Date.now(),
    places,
    ...(radiusKm === undefined ? {} : { radiusKm }),
    ...(kind ? { kind } : {}),
  };
  recentSearches.delete(url);
  recentSearches.set(url, answer);
  // the oldest first (a Map keeps insertion order)
  for (const old of recentSearches.keys()) {
    if (recentSearches.size <= RECENT_SEARCHES) break;
    recentSearches.delete(old);
  }
  return answer;
}

/** The places a search endpoint answers, from `recentSearches` while recent. */
async function recentPlaces(url: string, signal?: AbortSignal, brand = false): Promise<Place[]> {
  return (await recentAnswer(url, signal, brand)).places;
}

async function recentAnswer(url: string, signal?: AbortSignal, brand = false): Promise<KeptAnswer> {
  const hit = cachedAnswer(url);
  if (hit) return hit;
  const res = await fetch(url, { signal: withTimeout(signal) });
  checkShare(res);
  if (!res.ok && !(brand && res.status === 404))
    throw new Error(`${brand ? "brand " : ""}search failed: ${res.status}`);
  const data: PhotonResponse = res.ok ? await res.json() : { features: [] };
  return keepAnswer(url, data.features.map(placeFromPhoton), undefined, data.kind_word);
}

const photonUrl = (params: URLSearchParams) => `/api/search/api?${params}`;

/**
 * The full search entry (address, opening hours, website …) of a place known only by name,
 * position and OSM id, as when it comes from a shared link: the same OSM object near there.
 */
export async function lookupPlace(
  place: Place,
  signal?: AbortSignal,
  lang: string = photonLang,
): Promise<Place | undefined> {
  const osm = place.osm;
  if (!osm) return undefined;
  // the card, its reviews and a re-render ask for the same object: one request
  const key = `${osm.type}${osm.id}|${lang}`;
  let pending = lookups.get(key);
  if (!pending) {
    pending = findOsm(place, osm, lang);
    lookups.set(key, pending);
    if (lookups.size > 30) lookups.delete(lookups.keys().next().value as string);
    pending.catch(() => lookups.delete(key));
  }
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException("aborted", "AbortError"));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

const lookups = new Map<string, Promise<Place | undefined>>();

async function findOsm(
  place: Place,
  osm: NonNullable<Place["osm"]>,
  lang: string,
): Promise<Place | undefined> {
  const found = await placesNamed(place.name, place.lngLat, undefined, lang);
  return found.find((p) => p.osm?.type === osm.type && p.osm?.id === osm.id);
}

/** What the index has under a name near a point: one request, for a place whose name is known. */
export async function placesNamed(
  name: string,
  near: LngLat,
  signal?: AbortSignal,
  lang: string = photonLang,
): Promise<Place[]> {
  const params = new URLSearchParams({
    q: name,
    limit: "15",
    lang,
    lon: near[0].toFixed(5),
    lat: near[1].toFixed(5),
    zoom: "16",
    location_bias_scale: "0.1",
  });
  return recentPlaces(photonUrl(params), signal);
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

/** The geocoder's places only: a saved map's labels tell a tap on the map nothing new. */
export async function searchPlaces(
  query: string,
  opts: { near?: LngLat; zoom?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<Place[]> {
  return (await onlineSearch(query, opts)).places;
}

interface SearchOptions {
  near?: LngLat;
  zoom?: number;
  limit?: number;
  signal?: AbortSignal;
  brands?: boolean;
}

interface SearchUrls {
  local: string;
  global?: string;
  native?: string;
  filtered?: string;
  brand?: string;
}

/** One set of URLs for both the cache check and the search itself. */
function searchRequests(query: string, opts: SearchOptions): { q: string; urls: SearchUrls } {
  const q = expandAbbreviations(query);
  const base = { q, limit: String(opts.limit ?? 8), lang: photonLang };
  const biased = new URLSearchParams(base);
  if (!opts.near) return { q, urls: { local: photonUrl(biased) } };
  biased.set("lon", opts.near[0].toFixed(5));
  biased.set("lat", opts.near[1].toFixed(5));
  // Strong location bias when zoomed in, weak when looking at the whole country. Two levels
  // tighter than the view: at the view's own zoom a stop called just "Hauptbahnhof" 25 km away
  // beats "Köln Hauptbahnhof" in the middle of the map. Far places come from the global query.
  biased.set("zoom", String(Math.round(Math.min(16, Math.max(4, (opts.zoom ?? 12) + 2)))));
  biased.set("location_bias_scale", "0.3");
  // Far and native-name matches need a few letters to mean anything.
  const length = query.trim().length;
  const rail = railStationName(q);
  const station = rail?.replace(STATION_QUALIFIER, "") ?? stationQuery(q);
  // Match an English rail query against English and local names even in another UI
  // language ("Athens" is "Athen" in German and "Αθήνα" on the sign).
  let stationParams: URLSearchParams | undefined;
  if (station) {
    stationParams = new URLSearchParams({
      q: station,
      lang: rail ? "en" : photonLang,
      limit: "5",
      osm_tag: "railway:station",
    });
    if (rail) stationParams.append("osm_tag", "place:city");
  }
  const urls = {
    local: photonUrl(biased),
    // At this zoom the position only says which country we look at: "Freiburg" is the German one
    // on a map of Germany. To ~10 km, so that a moved map finds the answer in the cache.
    global:
      length >= 3
        ? photonUrl(
            new URLSearchParams({
              ...base,
              limit: "5",
              lon: opts.near[0].toFixed(1),
              lat: opts.near[1].toFixed(1),
              zoom: "4",
            }),
          )
        : undefined,
    // Biased like the local query: far landmarks still come first by their exact name
    // ("Kölner Dom" from Amsterdam), and local places are found by their own name too.
    native:
      length >= 3
        ? photonUrl(new URLSearchParams({ ...Object.fromEntries(biased), lang: "default" }))
        : undefined,
    // One filtered lookup: the named station, else an airport by name or code.
    filtered: stationParams
      ? photonUrl(stationParams)
      : length >= 5 || queryAsAirportCode(query)
        ? photonUrl(new URLSearchParams({ ...base, limit: "1", osm_tag: "aeroway:aerodrome" }))
        : undefined,
    // A chain's nearest stores: two letters already name one ("dm").
    brand: opts.brands && length >= 2 ? brandUrl(q, opts.near, BRAND_STORES) : undefined,
  };
  return { q, urls };
}

/** The whole search (including optional lookups) can run without a network request. */
export function hasCachedSearch(query: string, opts: SearchOptions): boolean {
  const { urls } = searchRequests(query, opts);
  return Object.values(urls).every((url) => !url || cachedAnswer(url) !== undefined);
}

/**
 * Search suggestions, and with `brands` the chain the query names ("IKEA": its nearest
 * stores among the suggestions, and the chain for an "all locations" entry).
 */
export async function search(
  query: string,
  opts: SearchOptions = {},
): Promise<{ places: Place[]; brand?: BrandMatch; stores?: Place[] }> {
  const offline = async () => {
    const { searchSavedMaps } = await import("../offline/search.ts");
    const places = await searchSavedMaps(
      expandAbbreviations(query),
      opts.near,
      opts.limit ?? 8,
      opts.signal,
    );
    return { places };
  };
  if (navigator.onLine === false && !hasCachedSearch(query, opts)) return offline();
  try {
    return await onlineSearch(query, opts);
  } catch (error) {
    opts.signal?.throwIfAborted();
    const found = await offline().catch(() => undefined);
    opts.signal?.throwIfAborted();
    if (found?.places.length) return found;
    throw error;
  }
}

async function onlineSearch(query: string, opts: SearchOptions) {
  const { q, urls } = searchRequests(query, opts);
  const nearby = recentAnswer(urls.local, opts.signal);
  if (!opts.near) return { places: townCenters(stationsForListings((await nearby).places)) };
  const near = opts.near;
  // Keep the local results even if an optional lookup fails or takes over 1.2 s.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Place[]>((resolve) => {
    timer = setTimeout(() => resolve([]), OPTIONAL_DEADLINE_MS);
  });
  const optional = async (url: string | undefined): Promise<Place[]> => {
    if (!url) return [];
    // Turkish and Arabic already search in the local language (lang=default).
    const request =
      url === urls.local ? nearby : recentAnswer(url, opts.signal, url === urls.brand);
    try {
      return await Promise.race([request.then((answer) => answer.places), deadline]);
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      return [];
    }
  };
  const [{ places: local, kind }, global, native, filtered, found] = await Promise.all([
    nearby,
    optional(urls.global),
    optional(urls.native),
    optional(urls.filtered),
    optional(urls.brand),
  ]).finally(() => clearTimeout(timer));
  // about half the width of the view: what the user is looking at
  const radiusKm = Math.max(10, 40_000 / 2 ** (opts.zoom ?? 12));
  // no chain when a city of that name is what the search found first ("Essen" the city,
  // whatever a chain is called): its stores would push the city's other places out
  const city = global[0];
  const cityNamed = !!city && isMajor(city) && normalize(city.name) === normalize(q.trim());
  const view = { center: near, radiusKm };
  const stores = !cityNamed && chainLeads(found, local, q, view) ? nearStores(found, near) : [];
  const limit = opts.limit ?? 8;
  const places = mergeResults(local, global, q, limit, view, native, filtered, stores, kind);
  const brand = brandMatch(q, stores);
  const shown = new Set(stores.map((p) => p.id));
  return brand ? { places, brand, stores: places.filter((p) => shown.has(p.id)) } : { places };
}

/**
 * Places of given OSM tags with a word in their name ("Pizzeria Roma" for pizza), near a point:
 * a search's cuisine finds places without a cuisine tag too.
 */
export async function namedNearby(
  center: LngLat,
  word: string,
  osmTags: string[],
  signal?: AbortSignal,
): Promise<Place[]> {
  const params = new URLSearchParams({
    q: word,
    limit: "50",
    lang: photonLang,
    lon: center[0].toFixed(5),
    lat: center[1].toFixed(5),
    zoom: "16",
    location_bias_scale: "1",
  });
  for (const tag of osmTags) params.append("osm_tag", tag);
  return recentPlaces(photonUrl(params), signal);
}

export async function reverseGeocode(
  lngLat: LngLat,
  signal?: AbortSignal,
): Promise<Place | undefined> {
  return (await reverseGeocodeAll(lngLat, 1, signal))[0];
}

/** The `limit` places of the search index nearest to a point (within 300 m), nearest first. */
export async function reverseGeocodeAll(
  lngLat: LngLat,
  limit: number,
  signal?: AbortSignal,
): Promise<Place[]> {
  const params = new URLSearchParams({
    lon: lngLat[0].toFixed(6),
    lat: lngLat[1].toFixed(6),
    limit: String(limit),
    lang: photonLang,
    radius: "0.3",
  });
  const res = await fetch(`/api/search/reverse?${params}`, { signal: withTimeout(signal) });
  if (!res.ok) return [];
  const data = (await res.json()) as PhotonResponse;
  return data.features.map(placeFromPhoton);
}

/** Most `osm_tag` values one nearby question takes (the geocoder's `MAX_LIST`). */
export const MAX_OSM_TAGS = 16;

/**
 * The address parts (town, district, state) at a point, for naming an area: the nearest
 * feature within a few kilometres carries the municipality it lies in.
 */
export async function reverseArea(
  lngLat: LngLat,
  signal?: AbortSignal,
): Promise<PhotonProperties | undefined> {
  const params = new URLSearchParams({
    lon: lngLat[0].toFixed(4),
    lat: lngLat[1].toFixed(4),
    limit: "1",
    lang: photonLang,
    radius: "3",
  });
  const res = await fetch(`/api/search/reverse?${params}`, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`reverse geocoding: HTTP ${res.status}`);
  return ((await res.json()) as PhotonResponse).features[0]?.properties;
}

interface NearbyOptions {
  radiusKm?: number;
  limit?: number;
  signal?: AbortSignal;
  /** Filters on extra tags (`osm_extra`, our geocoder's addition): "cuisine:pizza". */
  extra?: string[];
}

/**
 * Places of given OSM tags (e.g. "amenity:restaurant") around a point, nearest first,
 * including their OSM details (opening hours, cuisine, …). Uses Photon's reverse search with
 * tag filters.
 */
export async function nearbyPlaces(
  center: LngLat,
  osmTags: string[],
  opts: NearbyOptions = {},
): Promise<Place[]> {
  return (await nearbyStep(center, osmTags, opts)).answer;
}

/** The geocoder can skip radii with too few raw hits. Older servers just answer
 * `radius`, so the list can still try the next step itself. `full`: the answer reached its limit
 * before name filtering and deduplication (Android: nearbyLimitReached). */
export async function nearbyStep(
  center: LngLat,
  osmTags: string[],
  opts: NearbyOptions & { widen?: { steps: number[]; minimum: number } },
): Promise<{ answer: Place[]; km?: number; full: boolean }> {
  const limit = opts.limit ?? 50;
  // more tags than one question takes (things to do, restaurants, cafés and hotels together):
  // several questions, nearest of all first
  const tags = [...new Set(osmTags)];
  const chunks: string[][] = [];
  for (let i = 0; i < tags.length; i += MAX_OSM_TAGS) chunks.push(tags.slice(i, i + MAX_OSM_TAGS));
  // Several chunks must be merged at the same radius before counting.
  const widen = chunks.length === 1 && opts.widen?.steps.length ? opts.widen : undefined;
  const radius = opts.radiusKm ?? 1;
  const answers = await Promise.all(
    (chunks.length ? chunks : [[]]).map(async (chunk) => {
      const params = new URLSearchParams({
        lon: center[0].toFixed(6),
        lat: center[1].toFixed(6),
        radius: String(radius),
        limit: String(limit),
        lang: photonLang,
      });
      for (const tag of chunk) params.append("osm_tag", tag);
      for (const extra of opts.extra ?? []) params.append("osm_extra", extra);
      if (widen) {
        params.set("radius_steps", widen.steps.join(","));
        params.set("min_results", String(widen.minimum));
      }
      const url = `/api/search/reverse?${params}`;
      const hit = cachedAnswer(url);
      if (hit) return hit;
      const request = () =>
        fetch(`/api/search/reverse?${params}`, { signal: withTimeout(opts.signal) });
      let res = await request();
      // The gateway's Photon fallback rejects unknown parameters instead of ignoring them.
      if (widen && res.status === 400) {
        params.delete("radius_steps");
        params.delete("min_results");
        res = await request();
      }
      checkShare(res);
      if (!res.ok) throw new Error(`nearby search failed: ${res.status}`);
      const data = (await res.json()) as PhotonResponse & { radius_km?: number };
      return keepAnswer(url, data.features.map(placeFromPhoton), data.radius_km);
    }),
  );
  // one place once (the index has an object under each of its tags; two questions may both find
  // it): the first kept, knowing its other tags (a museum's chip finds the attraction), as on
  // Android (Geocoder.kt `findNearby`)
  const byId = new Map<string, Place>();
  for (const p of answers.flatMap((a) => a.places)) {
    const kept = byId.get(p.id);
    if (!kept) byId.set(p.id, p);
    else if (
      p.category &&
      p.category !== kept.category &&
      !kept.otherCategories?.includes(p.category)
    )
      byId.set(p.id, { ...kept, otherCategories: [...(kept.otherCategories ?? []), p.category] });
  }
  let places = [...byId.values()];
  if (answers.length > 1)
    places = places
      .sort((a, b) => distanceM(center, a.lngLat) - distanceM(center, b.lngLat))
      .slice(0, limit);
  const km = answers[0]?.radiusKm;
  return {
    answer: places.filter(hasName),
    km: km === radius || (km !== undefined && widen?.steps.includes(km)) ? km : undefined,
    full: places.length >= limit || answers.some((a) => a.places.length >= limit),
  };
}
