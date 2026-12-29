/**
 * Shared types and helpers of the geocoder evaluation harness (gen.ts, run.ts, bench.ts).
 *
 * A query set is a JSONL file of `Query` objects (written by gen.ts). Each query is a request in
 * the Photon HTTP API (`path` + `params`) with what a good answer contains (`expect`).
 */

/** The original evaluation's fixed language and category mix. */
export type Country = "de" | "nl" | "be" | "lu";
export const COUNTRIES: Country[] = ["de", "nl", "be", "lu"];

export type Category =
  | "full_name"
  | "popular_far"
  | "prefix_3"
  | "prefix_5"
  | "prefix_8"
  | "prefix_60pct"
  | "name_city"
  | "address"
  | "postcode"
  | "category_near"
  | "multilingual"
  | "typo"
  | "reverse"
  | "common_near"
  | "landmark"
  | "abbreviation"
  | "missing_number"
  | "district_house";

export type OsmType = "N" | "W" | "R";

/** A place of the dump, as far as the hit rules need it. */
export interface ExpectedPlace {
  osm_type?: OsmType;
  osm_id?: number;
  osm_key?: string;
  osm_value?: string;
  name?: string;
  /** Its names in the indexed languages (name:de/nl/en/fr) where they differ from `name`. */
  names?: string[];
  street?: string;
  housenumber?: string;
  postcode?: string;
  city?: string;
  lon: number;
  lat: number;
}

/** A neighbour from the dump with its distance to the query point. */
export interface Neighbour extends ExpectedPlace {
  dist: number;
}

/** The known place (all search categories but postcode). */
export interface ItemExpect {
  kind: "item";
  place: ExpectedPlace;
  /** Match by street + house number (the address category). */
  address?: boolean;
  /** Other objects that are right too (hand-picked sets: a station's node and its building). */
  also?: { osm_type: OsmType; osm_id: number }[];
  /**
   * Only the place's own OSM object (or one in `also`), no same-name rules: for hand-picked
   * places, where a namesake beside the place is another thing (the Gravensteen hotel 100 m from
   * the castle, a ticket shop at the Atomium).
   */
  exact?: boolean;
}

export interface PostcodeExpect {
  kind: "postcode";
  postcode: string;
  lon: number;
  lat: number;
}

export interface NearbyExpect {
  kind: "nearby";
  /** The nearest matching documents within the radius, nearest first (at most 10). */
  nearest: Neighbour[];
  /** How many matching documents are within the radius. */
  count: number;
}

export interface ReverseExpect {
  kind: "reverse";
  /** The nearest indexed document within the radius, or undefined: an empty answer. */
  nearest?: Neighbour;
  /** Distance of the 2nd nearest document (near-ties are both right). */
  second_dist?: number;
}

/** common_near: a name found many times; the instances of it nearest to the map are right. */
export interface NearestNamedExpect {
  kind: "nearest_named";
  /** The full name (the query may be a prefix of it). */
  name: string;
  /** Its instances nearest to the query point (same normalized name), nearest first. */
  nearest: Neighbour[];
}

export type Expect =
  | ItemExpect
  | PostcodeExpect
  | NearbyExpect
  | ReverseExpect
  | NearestNamedExpect;

export interface Query {
  id: string;
  category: Category;
  /** Lower-case ISO code, including countries outside the original evaluation. */
  country: string;
  /** Sub-kind of the query, e.g. the address format ("street_hn_pc_city"). */
  variant?: string;
  path: "/api" | "/reverse";
  /** Exact query parameters; arrays become repeated parameters (osm_tag). */
  params: Record<string, string | string[]>;
  expect: Expect;
}

/** Properties of a Photon GeoJSON feature. */
export interface PhotonProperties {
  osm_type?: OsmType;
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
  extent?: number[];
  extra?: Record<string, string>;
}

export interface PhotonFeature {
  properties: PhotonProperties;
  geometry: { coordinates: [number, number] };
}

/** Great-circle distance in metres. */
export function distanceM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = 6_371_008.8;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The point `distM` metres from (lon, lat) in direction `bearingRad` (flat-earth, fine < 100 km). */
export function offsetPoint(
  lon: number,
  lat: number,
  distM: number,
  bearingRad: number,
): [number, number] {
  const dLat = (distM * Math.cos(bearingRad)) / 111_195;
  const dLon = (distM * Math.sin(bearingRad)) / (111_195 * Math.cos((lat * Math.PI) / 180));
  return [lon + dLon, lat + dLat];
}

/** Lower case, without diacritics, ß → ss, whitespace collapsed. */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Seeded PRNG (mulberry32): deterministic sequences of floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A float in (0, 1) from integers (stateless, for order-independent sampling keys). */
export function hashUnit(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) ^ Math.imul(c + 0x27d4eb2f, 0x165667b1);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) + 0.5) / 4294967296;
}

/** Percentile (0..100) of an ascending sorted array (nearest rank). */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return Number.NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i] ?? Number.NaN;
}

/** `--name value` / `--flag` command-line options; repeated options collect into arrays. */
export function parseArgs(argv: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    let key: string;
    let value: string;
    if (eq > 0) {
      key = a.slice(2, eq);
      value = a.slice(eq + 1);
    } else {
      key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        value = next;
        i++;
      } else value = "true";
    }
    const list = out.get(key) ?? [];
    list.push(value);
    out.set(key, list);
  }
  return out;
}

/** Filter by category before sampling evenly across the matching queries. */
export function selectQueries(queries: Query[], category?: string, max?: string): Query[] {
  const cats = category?.split(",");
  const filtered = cats ? queries.filter((q) => cats.includes(q.category)) : queries;
  const n = max ? Number(max) : filtered.length;
  if (n >= filtered.length) return filtered;
  const step = filtered.length / n;
  return Array.from({ length: n }, (_, i) => filtered[Math.floor(i * step)] as Query);
}

/** Builds the query string; array values become repeated parameters. */
export function queryString(params: Record<string, string | string[]>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) for (const x of v) sp.append(k, x);
    else sp.set(k, v);
  }
  return sp.toString();
}
