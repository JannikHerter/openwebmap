/**
 * Query-set generator of the geocoder evaluation: samples places from the Photon/Nominatim JSON
 * dumps and writes search and reverse queries in the Photon HTTP API with their expected answers
 * (`Query` in common.ts), one per line.
 *
 *   node apps/geocoder/eval/gen.ts --dumps <dir with germany/netherlands/belgium/luxemburg
 *     .jsonl.zst> [--out data/geocoder-eval/queries.jsonl] [--seed 42] [--scale 1]
 *     [--countries de,nl,be,lu]
 *
 * Deterministic for a seed and the same dumps. Two streaming passes over the dumps, one worker
 * thread per country (Germany takes a few minutes per pass):
 *  1. bottom-k / weighted (A-Res) reservoir samples of the kinds of places each category needs;
 *     only lines that enter a reservoir are fully parsed.
 *  2. ground truth for the point queries (reverse, category_near, common_near): the nearest
 *     documents to each query point, from the centroids of all documents in the grid cells
 *     around the points.
 * `--scale` multiplies the number of queries per category (e.g. 0.2 for a quick test).
 */
import { writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import {
  type Category,
  COUNTRIES,
  type Country,
  distanceM,
  type ExpectedPlace,
  hashUnit,
  mulberry32,
  type Neighbour,
  normalizeName,
  offsetPoint,
  parseArgs,
  type Query,
} from "./common.ts";
import {
  type DumpLine,
  type DumpPlace,
  nameObject,
  numField,
  parseHead,
  streamLines,
  strField,
} from "./dump.ts";

const FILES: Record<Country, string> = {
  de: "germany.jsonl.zst",
  nl: "netherlands.jsonl.zst",
  be: "belgium.jsonl.zst",
  lu: "luxemburg.jsonl.zst",
};

/** The app's nearby categories (apps/web/src/ui/categories.ts), as Photon `osm_tag` filters. */
export const CATEGORY_TAGS: string[][] = [
  ["amenity:restaurant", "amenity:fast_food", "amenity:food_court"],
  ["amenity:cafe", "shop:bakery", "amenity:ice_cream"],
  ["shop:supermarket", "shop:convenience", "shop:greengrocer"],
  ["amenity:fuel"],
  ["amenity:charging_station"],
  ["amenity:parking"],
  ["amenity:pharmacy", "shop:chemist"],
  ["tourism:hotel", "tourism:hostel", "tourism:guest_house", "tourism:motel"],
  ["amenity:atm"],
  ["amenity:toilets"],
  ["amenity:post_office"],
];
const TAG_GROUP = new Map<string, number>();
CATEGORY_TAGS.forEach((tags, i) => {
  for (const t of tags) TAG_GROUP.set(t, i);
});

// ---------------------------------------------------------------------------------------------
// Pass 1: reservoir samples

interface Cheap {
  osmKey: string;
  osmValue: string;
  importance: number;
  hasName: boolean;
  hasHn: boolean;
  isPostcode: boolean;
  pre: string;
  /** Has this tag (Photon's dumps have those that aren't names of its own after the address). */
  has: (tag: string) => boolean;
}

interface PoolSpec {
  name: string;
  k: number;
  cheap: (c: Cheap) => boolean;
  /** A-Res weight; uniform when absent. */
  weight?: (c: Cheap) => number;
  eligible?: (d: DumpPlace) => boolean;
}

const POPULAR_MIN = 0.3;

/** Kinds of places people look up by name from far away (not streets, shops or brands). */
const FAR_KEYS = new Set([
  "place",
  "boundary",
  "tourism",
  "historic",
  "railway",
  "aeroway",
  "natural",
  "leisure",
  "man_made",
  "waterway",
  "building",
]);
const FAR_AMENITIES = new Set(["university", "college", "hospital", "theatre", "arts_centre"]);
const wellKnownKind = (c: Cheap) =>
  FAR_KEYS.has(c.osmKey) || (c.osmKey === "amenity" && FAR_AMENITIES.has(c.osmValue));

const NOT_POI_KEYS = new Set(["highway", "place", "boundary", "landuse", "natural", "waterway"]);

/** common_near: streets and POIs (chains) whose name occurs at least this often in the dumps. */
export const COMMON_MIN = 200;
const NOT_COMMON_KEYS = new Set(["place", "boundary", "landuse", "natural", "waterway"]);
const commonKind = (c: Cheap) => c.hasName && !c.isPostcode && !NOT_COMMON_KEYS.has(c.osmKey);

/** A 52-bit hash of a normalized name (counting names without keeping the strings). */
export function nameHash(normalized: string): number {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    a = Math.imul(a ^ ch, 0x01000193);
    b = Math.imul(b ^ ch, 0x5bd1e995);
  }
  return (a >>> 0) * 0x100000 + ((b >>> 0) & 0xfffff);
}

/** A name people would type: no OSM list values, not just a number, not absurdly long. */
export function typeableName(name: string | undefined): name is string {
  return (
    !!name &&
    name.length >= 2 &&
    name.length <= 60 &&
    !name.includes(";") &&
    !/^[\d\s\-/.,]+$/.test(name) &&
    /\p{L}/u.test(name)
  );
}

const HOUSENUMBER = /^\d{1,4}\s?[a-zA-Z]?$/;
const LETTER_HN = /"housenumber":"\d{1,4}\s?[a-zA-Z]"/;
const STRASSE = /(straße|strasse)$/i;
const LANGS = ["de", "nl", "en", "fr"] as const;

/** Other-language names of a place that differ from its `name`. */
export function otherNames(d: DumpPlace): { lang: string; text: string }[] {
  const name = d.name?.name;
  if (!name) return [];
  const out: { lang: string; text: string }[] = [];
  for (const lang of LANGS) {
    const text = d.name?.[`name:${lang}`];
    if (!typeableName(text)) continue;
    if (normalizeName(text) === normalizeName(name)) continue;
    out.push({ lang, text });
  }
  return out;
}

/**
 * A place's `short_name` or `official_name`, if people would type it and none of its other names
 * has it as whole words ("KaDeWe" of "Kaufhaus des Westens", not "Takko" of "Takko Fashion").
 */
export function tagName(d: DumpPlace, tag: "short_name" | "official_name"): string | undefined {
  const text = d.extra?.[tag] ?? d.name?.[tag];
  if (!typeableName(text) || !typeableName(d.name?.name)) return undefined;
  const words = (s: string) => ` ${normalizeName(s).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const known = Object.entries(d.name ?? {}).some(
    ([k, v]) => k !== tag && words(v).includes(words(text)),
  );
  return known ? undefined : text;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function poolSpecs(country: Country): PoolSpec[] {
  const named = (c: Cheap) => c.hasName && !c.isPostcode;
  const typeable = (d: DumpPlace) => typeableName(d.name?.name);
  const specs: PoolSpec[] = [
    { name: "named", k: 1200, cheap: named, eligible: typeable },
    {
      name: "important",
      k: 1200,
      cheap: (c) => named(c) && c.importance > 0.05,
      weight: (c) => c.importance,
      eligible: typeable,
    },
    {
      name: "popular",
      k: 1500,
      cheap: (c) => named(c) && c.importance > POPULAR_MIN && wellKnownKind(c),
      weight: (c) => c.importance,
      eligible: typeable,
    },
    {
      name: "poiStreet",
      k: 700,
      cheap: (c) => named(c) && c.osmKey !== "place" && c.osmKey !== "boundary",
      eligible: (d) => {
        const city = str(d.address?.city);
        const name = d.name?.name;
        return (
          typeableName(name) &&
          !!city &&
          !city.includes(" - ") &&
          !normalizeName(name).includes(normalizeName(city))
        );
      },
    },
    {
      name: "address",
      k: 1500,
      cheap: (c) => c.hasHn,
      eligible: (d) => !!str(d.address?.street) && HOUSENUMBER.test(d.housenumber ?? ""),
    },
    {
      name: "addressLetter",
      k: 300,
      cheap: (c) => c.hasHn && LETTER_HN.test(c.pre),
      eligible: (d) => !!str(d.address?.street) && !!str(d.address?.city),
    },
    {
      name: "postcode",
      k: 700,
      cheap: (c) => c.isPostcode,
      eligible: (d) => !!d.name?.name && /\d/.test(d.name.name),
    },
    {
      name: "multiUniform",
      k: 600,
      cheap: (c) => named(c) && c.pre.includes('"name:'),
      eligible: (d) => typeable(d) && otherNames(d).length > 0,
    },
    {
      name: "multiImportant",
      k: 600,
      cheap: (c) => named(c) && c.importance > 0.1 && c.pre.includes('"name:'),
      weight: (c) => c.importance,
      eligible: (d) => typeable(d) && otherNames(d).length > 0,
    },
    {
      name: "reverse",
      k: 600,
      cheap: (c) => !c.isPostcode && (c.hasHn || (c.hasName && !NOT_POI_KEYS.has(c.osmKey))),
    },
  ];
  if (country === "de")
    specs.push({
      name: "addressStrasse",
      k: 500,
      cheap: (c) => c.hasHn,
      eligible: (d) =>
        STRASSE.test(str(d.address?.street) ?? "") && HOUSENUMBER.test(d.housenumber ?? ""),
    });
  CATEGORY_TAGS.forEach((_, i) => {
    specs.push({
      name: `cat${i}`,
      k: 80,
      cheap: (c) => TAG_GROUP.get(`${c.osmKey}:${c.osmValue}`) === i,
    });
  });
  // last, so the samples of the pools above stay what they were for a seed
  specs.push({ name: "common", k: 8000, cheap: commonKind, eligible: typeable });
  for (const tag of ["short_name", "official_name"] as const)
    specs.push({
      name: tag,
      k: 200,
      cheap: (c) => named(c) && c.has(tag),
      weight: (c) => c.importance,
      eligible: (d) => !!tagName(d, tag),
    });
  return specs;
}

/** Keeps the `k` items with the largest keys (a min-heap). */
export class TopK<T> {
  k: number;
  keys: number[] = [];
  items: T[] = [];
  constructor(k: number) {
    this.k = k;
  }
  threshold(): number {
    return this.keys.length < this.k ? -1 : (this.keys[0] ?? -1);
  }
  push(key: number, item: T): void {
    const keys = this.keys;
    const items = this.items;
    if (keys.length < this.k) {
      keys.push(key);
      items.push(item);
      let i = keys.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if ((keys[p] ?? 0) <= key) break;
        this.#swap(i, p);
        i = p;
      }
      return;
    }
    if (key <= (keys[0] ?? 0)) return;
    keys[0] = key;
    items[0] = item;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < keys.length && (keys[l] ?? 0) < (keys[m] ?? 0)) m = l;
      if (r < keys.length && (keys[r] ?? 0) < (keys[m] ?? 0)) m = r;
      if (m === i) break;
      this.#swap(i, m);
      i = m;
    }
  }
  /** Items by descending key (deterministic). */
  sorted(): T[] {
    return this.keys
      .map((k, i) => ({ k, i }))
      .sort((a, b) => b.k - a.k)
      .map(({ i }) => this.items[i] as T);
  }
  #swap(a: number, b: number): void {
    const k = this.keys[a] as number;
    this.keys[a] = this.keys[b] as number;
    this.keys[b] = k;
    const t = this.items[a] as T;
    this.items[a] = this.items[b] as T;
    this.items[b] = t;
  }
}

const KEPT_TAGS = new Set(["wikidata", "short_name", "official_name"]);

/** Drops what the generator doesn't need (other-language address parts, most tags). */
function compact(d: DumpPlace): DumpPlace {
  const address: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(d.address ?? {}))
    if (!k.includes(":") || /:(de|nl|en|fr)$/.test(k)) address[k] = v;
  const out: DumpPlace = { ...d, address };
  const extra = Object.entries(d.extra ?? {}).filter(([k]) => KEPT_TAGS.has(k));
  if (extra.length) out.extra = Object.fromEntries(extra);
  else delete out.extra;
  return out;
}

async function pass1(file: string, countryIdx: number, seed: number) {
  const specs = poolSpecs(COUNTRIES[countryIdx] as Country);
  const pools = specs.map((s) => new TopK<DumpPlace>(s.k));
  const counts = specs.map(() => 0);
  /** Highest importance per normalized name (popular_far: only the best-known of a name). */
  const topImportance: Record<string, number> = {};
  /** How often each street/POI name occurs (by `nameHash`; common_near). */
  const nameCounts = new Map<number, number>();
  const lines = await streamLines(file, (line: DumpLine) => {
    const pre = line.pre;
    if (pre.indexOf('"type":"Place"') > 4) return;
    const osmValue = strField(pre, "osm_value") ?? "";
    const osmKey = strField(pre, "osm_key") ?? "";
    const c: Cheap = {
      osmKey,
      osmValue,
      importance: numField(pre, "importance") ?? 0,
      hasName: pre.includes('"name":{'),
      hasHn: pre.includes('"housenumber":"'),
      isPostcode: osmKey === "place" && osmValue === "postcode",
      pre,
      has: (tag) => line.buf.includes(`"${tag}":`),
    };
    if (!c.hasName && !c.hasHn) return;
    if (commonKind(c)) {
      const name = nameObject(pre)?.name;
      if (name) {
        const h = nameHash(normalizeName(name));
        nameCounts.set(h, (nameCounts.get(h) ?? 0) + 1);
      }
    }
    if (c.hasName && c.importance > POPULAR_MIN * 0.5) {
      const name = nameObject(pre)?.name;
      if (name) {
        const key = normalizeName(name);
        topImportance[key] = Math.max(topImportance[key] ?? 0, c.importance);
      }
    }
    let parsed: DumpPlace | null | undefined;
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i] as PoolSpec;
      if (!spec.cheap(c)) continue;
      counts[i] = (counts[i] ?? 0) + 1;
      const u = hashUnit(seed, countryIdx * 1000 + i, line.lineNo);
      const w = spec.weight ? Math.max(1e-9, spec.weight(c)) : 1;
      const key = spec.weight ? u ** (1 / w) : u;
      const pool = pools[i] as TopK<DumpPlace>;
      if (key <= pool.threshold()) continue;
      if (parsed === undefined) parsed = parseHead(line.head()) ?? null;
      if (!parsed?.centroid) continue;
      if (spec.eligible && !spec.eligible(parsed)) continue;
      pool.push(key, compact(parsed));
    }
  });
  const out: Record<string, DumpPlace[]> = {};
  const sizes: Record<string, number> = {};
  specs.forEach((s, i) => {
    out[s.name] = (pools[i] as TopK<DumpPlace>).sorted();
    sizes[s.name] = counts[i] ?? 0;
  });
  // only names that can add up to COMMON_MIN over the countries
  const frequent: [number, number][] = [];
  for (const [h, n] of nameCounts) if (n >= 5) frequent.push([h, n]);
  return { pools: out, populations: sizes, lines, topImportance, nameCounts: frequent };
}

// ---------------------------------------------------------------------------------------------
// Pass 2: nearest documents around query points

export interface Probe {
  lon: number;
  lat: number;
  maxDist: number;
  keep: number;
  /** Only documents with one of these osm_key:osm_value. */
  tags?: string[];
  /** Only documents with this normalized name. */
  name?: string;
}

interface ProbeResult {
  nearest: Neighbour[];
  count: number;
}

const CELL = 100; // cells of 0.01°
const cellKey = (lon: number, lat: number) =>
  (Math.floor(lat * CELL) + 9000) * 40000 + (Math.floor(lon * CELL) + 20000);

export function neighbourOf(d: DumpPlace, dist: number): Neighbour {
  const n: Neighbour = { dist, lon: d.centroid[0], lat: d.centroid[1] };
  if (d.object_type) n.osm_type = d.object_type;
  if (d.object_id !== undefined) n.osm_id = d.object_id;
  n.osm_key = d.osm_key;
  n.osm_value = d.osm_value;
  if (d.name?.name) n.name = d.name.name;
  const street = str(d.address?.street);
  if (street) n.street = street;
  if (d.housenumber) n.housenumber = d.housenumber;
  if (d.postcode) n.postcode = d.postcode;
  return n;
}

async function pass2(file: string, probes: Probe[]) {
  const grid = new Map<number, number[]>();
  probes.forEach((p, i) => {
    const dLat = p.maxDist / 111_195;
    const dLon = p.maxDist / (111_195 * Math.cos((p.lat * Math.PI) / 180));
    for (let y = Math.floor((p.lat - dLat) * CELL); y <= Math.floor((p.lat + dLat) * CELL); y++)
      for (let x = Math.floor((p.lon - dLon) * CELL); x <= Math.floor((p.lon + dLon) * CELL); x++) {
        const key = (y + 9000) * 40000 + (x + 20000);
        const list = grid.get(key);
        if (list) list.push(i);
        else grid.set(key, [i]);
      }
  });
  const results: ProbeResult[] = probes.map(() => ({ nearest: [], count: 0 }));
  await streamLines(file, (line) => {
    const c = line.centroid();
    if (!c) return;
    const list = grid.get(cellKey(c[0], c[1]));
    if (!list) return;
    let tag: string | undefined;
    let name: string | undefined;
    let parsed: DumpPlace | null | undefined;
    for (const i of list) {
      const p = probes[i] as Probe;
      const dist = distanceM(p.lon, p.lat, c[0], c[1]);
      if (dist > p.maxDist) continue;
      if (p.name !== undefined) {
        name ??= normalizeName(nameObject(line.pre)?.name ?? "");
        if (name !== p.name) continue;
      }
      if (p.tags) {
        tag ??= `${strField(line.pre, "osm_key")}:${strField(line.pre, "osm_value")}`;
        if (!p.tags.includes(tag)) continue;
      }
      const r = results[i] as ProbeResult;
      r.count++;
      const worst = r.nearest[p.keep - 1];
      if (worst && worst.dist <= dist) continue;
      if (parsed === undefined) parsed = parseHead(line.head()) ?? null;
      if (!parsed || (!parsed.name && !parsed.housenumber)) {
        r.count--;
        continue;
      }
      r.nearest.push(neighbourOf(parsed, dist));
      r.nearest.sort((a, b) => a.dist - b.dist);
      if (r.nearest.length > p.keep) r.nearest.length = p.keep;
    }
  });
  return results;
}

// ---------------------------------------------------------------------------------------------
// Worker entry

type Job =
  | { kind: "pass1"; file: string; countryIdx: number; seed: number }
  | { kind: "pass2"; file: string; probes: Probe[] };

const MARK = "owm-geocoder-eval-gen";

if (!isMainThread && parentPort && (workerData as { mark?: string } | null)?.mark === MARK) {
  const job = (workerData as { job: Job }).job;
  const port = parentPort;
  const run =
    job.kind === "pass1" ? pass1(job.file, job.countryIdx, job.seed) : pass2(job.file, job.probes);
  run.then(
    (r) => port.postMessage({ ok: true, result: r }),
    (err: Error) => port.postMessage({ ok: false, error: String(err.stack ?? err) }),
  );
}

function runWorker<T>(job: Job): Promise<T> {
  return new Promise((res, rej) => {
    const w = new Worker(new URL(import.meta.url), {
      workerData: { mark: MARK, job },
      resourceLimits: { maxOldGenerationSizeMb: 1500 },
    });
    w.once("message", (m: { ok: boolean; result?: T; error?: string }) => {
      if (m.ok) res(m.result as T);
      else rej(new Error(m.error));
      void w.terminate();
    });
    w.once("error", rej);
  });
}

// ---------------------------------------------------------------------------------------------
// Query generation (main thread, deterministic from the seed)

const MAIN_LANG: Record<Country, string> = { de: "de", nl: "nl", be: "fr", lu: "fr" };

/** The UI language someone there would likely use (Belgium: Dutch in Flanders, Brussels French). */
export function langAt(country: Country, lon: number, lat: number): string {
  if (country !== "be") return MAIN_LANG[country];
  if (distanceM(lon, lat, 4.3517, 50.8467) < 9000) return "fr";
  return lat > 50.74 ? "nl" : "fr";
}

const CITIES: { name: string; country: Country; lon: number; lat: number; lang: string }[] = [
  { name: "Berlin", country: "de", lon: 13.405, lat: 52.52, lang: "de" },
  { name: "Hamburg", country: "de", lon: 9.993, lat: 53.551, lang: "de" },
  { name: "München", country: "de", lon: 11.576, lat: 48.137, lang: "de" },
  { name: "Köln", country: "de", lon: 6.96, lat: 50.938, lang: "de" },
  { name: "Frankfurt", country: "de", lon: 8.682, lat: 50.11, lang: "de" },
  { name: "Stuttgart", country: "de", lon: 9.182, lat: 48.776, lang: "de" },
  { name: "Leipzig", country: "de", lon: 12.374, lat: 51.34, lang: "de" },
  { name: "Dresden", country: "de", lon: 13.737, lat: 51.05, lang: "de" },
  { name: "Hannover", country: "de", lon: 9.732, lat: 52.375, lang: "de" },
  { name: "Nürnberg", country: "de", lon: 11.077, lat: 49.452, lang: "de" },
  { name: "Freiburg", country: "de", lon: 7.842, lat: 47.999, lang: "de" },
  { name: "Rostock", country: "de", lon: 12.1, lat: 54.092, lang: "de" },
  { name: "Amsterdam", country: "nl", lon: 4.9, lat: 52.373, lang: "nl" },
  { name: "Rotterdam", country: "nl", lon: 4.479, lat: 51.922, lang: "nl" },
  { name: "Groningen", country: "nl", lon: 6.567, lat: 53.219, lang: "nl" },
  { name: "Maastricht", country: "nl", lon: 5.69, lat: 50.851, lang: "nl" },
  { name: "Brussels", country: "be", lon: 4.352, lat: 50.847, lang: "fr" },
  { name: "Antwerpen", country: "be", lon: 4.402, lat: 51.219, lang: "nl" },
  { name: "Liège", country: "be", lon: 5.571, lat: 50.633, lang: "fr" },
  { name: "Gent", country: "be", lon: 3.722, lat: 51.054, lang: "nl" },
  { name: "Luxembourg", country: "lu", lon: 6.13, lat: 49.611, lang: "fr" },
];

export { CITIES };

/** Per-country shares of a category's queries (DE is most of the data; small countries ≥ 15 %). */
const SHARE: Record<Country, number> = { de: 0.45, nl: 0.2, be: 0.2, lu: 0.15 };
const MULTI_SHARE: Record<Country, number> = { de: 0.2, nl: 0.15, be: 0.45, lu: 0.2 };

/** The /api queries per category (before `--scale`). */
const TOTALS = {
  full_name: 250,
  popular_far: 200,
  prefix: 200,
  name_city: 250,
  address: 400,
  postcode: 250,
  category_near_per_group: 20,
  multilingual_items: 150,
  typo: 250,
  reverse: 250,
  common_near: 300,
  short_name_items: 200,
  official_name_items: 100,
};

/** Pools with a random sequence of their own, so that they change nothing in the others' queries. */
const OWN_SEQUENCE = new Set(["common", "short_name", "official_name"]);

type Pools = Record<Country, Record<string, DumpPlace[]>>;

class Generator {
  rng: () => number;
  pools: Pools;
  cursor = new Map<string, number>();
  topImportance = new Map<string, number>();
  queries: Query[] = [];
  /** Point queries waiting for pass 2. */
  probes: { query: Query; probe: Probe }[] = [];
  #ids = new Map<string, number>();

  constructor(seed: number, pools: Pools) {
    this.rng = mulberry32(seed);
    this.pools = pools;
    // shuffle every pool once (pools come sorted by sampling key, which is already random,
    // but weighted pools are sorted by weight-biased keys)
    for (const c of COUNTRIES)
      for (const [name, list] of Object.entries(pools[c])) {
        if (OWN_SEQUENCE.has(name)) continue; // (generateCommon shuffles its own)
        for (let i = list.length - 1; i > 0; i--) {
          const j = Math.floor(this.rng() * (i + 1));
          [list[i], list[j]] = [list[j] as DumpPlace, list[i] as DumpPlace];
        }
      }
  }

  int(lo: number, hi: number): number {
    return lo + Math.floor(this.rng() * (hi - lo + 1));
  }
  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.rng() * xs.length)] as T;
  }

  /** The next unused place of a pool that passes `ok`, or undefined when exhausted. */
  take(country: Country, pool: string, ok: (d: DumpPlace) => boolean = () => true) {
    const list = this.pools[country][pool] ?? [];
    const key = `${country}/${pool}`;
    let i = this.cursor.get(key) ?? 0;
    while (i < list.length) {
      const d = list[i++] as DumpPlace;
      if (ok(d)) {
        this.cursor.set(key, i);
        return d;
      }
    }
    this.cursor.set(key, i);
    return undefined;
  }

  add(q: Omit<Query, "id">): Query {
    const n = (this.#ids.get(q.category) ?? 0) + 1;
    this.#ids.set(q.category, n);
    const query: Query = { id: `${q.category}-${String(n).padStart(4, "0")}`, ...q };
    this.queries.push(query);
    return query;
  }

  /** Map position near the place: 0–15 km away, zoom 10–14 (someone looking at the area). */
  nearBias(d: DumpPlace): Record<string, string> {
    const [lon, lat] = offsetPoint(
      d.centroid[0],
      d.centroid[1],
      this.rng() * 15_000,
      this.rng() * 2 * Math.PI,
    );
    return this.bias(lon, lat, this.int(10, 14));
  }
  /** Weak bias: 30–80 km away, zoom 8. */
  weakBias(d: DumpPlace): Record<string, string> {
    const [lon, lat] = offsetPoint(
      d.centroid[0],
      d.centroid[1],
      30_000 + this.rng() * 50_000,
      this.rng() * 2 * Math.PI,
    );
    return this.bias(lon, lat, 8);
  }
  bias(lon: number, lat: number, zoom: number): Record<string, string> {
    return {
      lon: lon.toFixed(5),
      lat: lat.toFixed(5),
      zoom: String(zoom),
      location_bias_scale: "0.3",
    };
  }

  searchQuery(
    category: Category,
    country: Country,
    d: DumpPlace,
    q: string,
    bias: Record<string, string>,
    opts: { lang?: string; variant?: string; address?: boolean } = {},
  ): Query {
    const lang = opts.lang ?? langAt(country, d.centroid[0], d.centroid[1]);
    const query: Omit<Query, "id"> = {
      category,
      country,
      path: "/api",
      params: { q, limit: "8", lang, ...bias },
      expect: { kind: "item", place: expectedOf(d) },
    };
    if (opts.address && query.expect.kind === "item") query.expect.address = true;
    if (opts.variant) query.variant = opts.variant;
    return this.add(query);
  }

  /** Queries per country for a total, by share. */
  quota(total: number, share: Record<Country, number> = SHARE): [Country, number][] {
    return COUNTRIES.map((c) => [c, Math.max(1, Math.round(total * share[c]))]);
  }
}

export function expectedOf(d: DumpPlace): ExpectedPlace {
  const p: ExpectedPlace = { lon: d.centroid[0], lat: d.centroid[1] };
  if (d.object_type) p.osm_type = d.object_type;
  if (d.object_id !== undefined) p.osm_id = d.object_id;
  p.osm_key = d.osm_key;
  p.osm_value = d.osm_value;
  if (d.name?.name) p.name = d.name.name;
  const names = [...new Set(otherNames(d).map((x) => x.text))];
  if (names.length) p.names = names;
  const street = str(d.address?.street);
  if (street) p.street = street;
  if (d.housenumber) p.housenumber = d.housenumber;
  if (d.postcode) p.postcode = d.postcode;
  const city = str(d.address?.city);
  if (city) p.city = city;
  return p;
}

const chars = (s: string) => [...s];

/** One random edit (substitution, deletion, insertion, transposition) after the 2nd character. */
export function typo(name: string, rng: () => number): string | undefined {
  const cs = chars(name);
  const isLetter = (ch: string | undefined) => !!ch && /\p{L}/u.test(ch);
  const letters = "abcdefghijklmnopqrstuvwxyz";
  for (let attempt = 0; attempt < 20; attempt++) {
    const op = Math.floor(rng() * 4);
    const i = 2 + Math.floor(rng() * (cs.length - 2));
    const out = [...cs];
    const letter = letters[Math.floor(rng() * letters.length)] as string;
    if (op === 0) {
      if (!isLetter(out[i]) || out[i]?.toLowerCase() === letter) continue;
      out[i] = letter;
    } else if (op === 1) {
      if (!isLetter(out[i])) continue;
      out.splice(i, 1);
    } else if (op === 2) {
      out.splice(i, 0, letter);
    } else {
      if (i + 1 >= out.length || !isLetter(out[i]) || !isLetter(out[i + 1])) continue;
      if (out[i] === out[i + 1]) continue;
      [out[i], out[i + 1]] = [out[i + 1] as string, out[i] as string];
    }
    const s = out.join("");
    if (normalizeName(s) !== normalizeName(name)) return s;
  }
  return undefined;
}

/** The first `n` characters, trimmed; undefined if the name isn't longer than that. */
export function prefixOf(name: string, n: number): string | undefined {
  const cs = chars(name);
  if (cs.length <= n) return undefined;
  const p = cs.slice(0, n).join("").trim();
  return p.length >= 2 ? p : undefined;
}

const letterCount = (s: string) => (s.match(/\p{L}/gu) ?? []).length;

/** One language side of Brussels' bilingual names ("Rue de la Loi - Wetstraat"). */
function oneSide(d: DumpPlace, field: "street" | "city", lang: string): string | undefined {
  const v = str(d.address?.[field]);
  if (!v?.includes(" - ")) return v;
  const own = str(d.address?.[`${field}:${lang}`]);
  if (own && !own.includes(" - ")) return own;
  const sides = v.split(" - ");
  return (lang === "nl" ? sides[1] : sides[0])?.trim();
}

/** "Hauptstraße" → "Hauptstr." / "Hauptstr" / "Hauptstrasse"; "Lange Straße" → "Lange Str." */
export function streetVariant(street: string, kind: "dot" | "nodot" | "ss"): string {
  return street.replace(/(S|s)tra(ß|ss)e$/, (_m, s: string) =>
    kind === "dot" ? `${s}tr.` : kind === "nodot" ? `${s}tr` : `${s}trasse`,
  );
}

const STRASSE_VARIANTS = new Set(["str_abbr_dot", "str_abbr", "strasse_ss"]);

function generateSearch(g: Generator): void {
  const { rng } = g;
  const scale = SCALE;
  const n = (x: number) => Math.max(1, Math.round(x * scale));
  const mixed = (c: Country, i: number, ok: (d: DumpPlace) => boolean) =>
    g.take(c, i % 2 === 0 ? "named" : "important", ok) ??
    g.take(c, i % 2 === 0 ? "important" : "named", ok);

  // full_name
  for (const [c, k] of g.quota(n(TOTALS.full_name)))
    for (let i = 0; i < k; i++) {
      const d = mixed(c, i, () => true);
      if (!d?.name?.name) break;
      g.searchQuery("full_name", c, d, d.name.name, g.nearBias(d), {
        variant: i % 2 === 0 ? "random" : "important",
      });
    }

  // popular_far: from a city 200+ km away, zoom 12, in that city's language
  for (const [c, k] of g.quota(n(TOTALS.popular_far)))
    for (let i = 0; i < k; i++) {
      // the best-known place of that name in the region (not the village "Duisburg" in Belgium)
      const d = g.take(
        c,
        "popular",
        (x) => (x.importance ?? 0) >= (g.topImportance.get(normalizeName(x.name?.name ?? "")) ?? 0),
      );
      if (!d?.name?.name) break;
      const far = CITIES.filter(
        (city) => distanceM(city.lon, city.lat, d.centroid[0], d.centroid[1]) >= 200_000,
      );
      const city = g.pick(far);
      g.searchQuery("popular_far", c, d, d.name.name, g.bias(city.lon, city.lat, 12), {
        lang: city.lang,
        variant: city.country === c ? "same_country" : "other_country",
      });
    }

  // prefixes
  const prefixCats: [Category, (name: string) => string | undefined][] = [
    ["prefix_3", (s) => prefixOf(s, 3)],
    ["prefix_5", (s) => prefixOf(s, 5)],
    ["prefix_8", (s) => prefixOf(s, 8)],
    ["prefix_60pct", (s) => prefixOf(s, Math.ceil(chars(s).length * 0.6))],
  ];
  for (const [cat, cut] of prefixCats)
    for (const [c, k] of g.quota(n(TOTALS.prefix)))
      for (let i = 0; i < k; i++) {
        const d = mixed(c, i, (x) => !!cut(x.name?.name ?? ""));
        const q = d && cut(d.name?.name ?? "");
        if (!d || !q) break;
        g.searchQuery(cat, c, d, q, g.nearBias(d), {
          variant: i % 2 === 0 ? "random" : "important",
        });
      }

  // name_city: "Name, City" / "Name City", weak bias
  for (const [c, k] of g.quota(n(TOTALS.name_city)))
    for (let i = 0; i < k; i++) {
      const d = g.take(c, "poiStreet");
      const city = d && str(d.address?.city);
      if (!d?.name?.name || !city) break;
      const comma = i % 2 === 0;
      g.searchQuery(
        "name_city",
        c,
        d,
        comma ? `${d.name.name}, ${city}` : `${d.name.name} ${city}`,
        g.weakBias(d),
        { variant: comma ? "comma" : "space" },
      );
    }

  // addresses
  const variants: Record<Country, string[]> = {
    de: [
      "street_hn_city",
      "street_hn",
      "street_hn_pc_city",
      "str_abbr_dot",
      "str_abbr",
      "strasse_ss",
      "hn_letter",
    ],
    nl: [
      "street_hn_city",
      "street_hn",
      "street_hn_pc_city",
      "street_hn_pcnospace_city",
      "hn_letter",
    ],
    be: ["street_hn_city", "street_hn", "street_hn_pc_city", "hn_letter"],
    lu: ["street_hn_city", "street_hn", "street_hn_pc_city", "hn_letter"],
  };
  for (const [c, k] of g.quota(n(TOTALS.address)))
    for (let i = 0; i < k; i++) {
      const variant = variants[c][i % variants[c].length] as string;
      const pool =
        variant === "hn_letter"
          ? "addressLetter"
          : STRASSE_VARIANTS.has(variant)
            ? "addressStrasse"
            : "address";
      const needsPc = variant.includes("_pc");
      const needsCity = variant.endsWith("_city") || variant === "hn_letter";
      const d = g.take(
        c,
        pool,
        (x) =>
          (!needsPc || !!x.postcode) &&
          (!needsCity || !!str(x.address?.city)) &&
          (variant !== "street_hn_pcnospace_city" || /^\d{4} [A-Z]{2}$/.test(x.postcode ?? "")),
      );
      if (!d) continue;
      const lang = langAt(c, d.centroid[0], d.centroid[1]);
      const street = oneSide(d, "street", lang) ?? "";
      const city = oneSide(d, "city", lang) ?? "";
      const hn = d.housenumber ?? "";
      const pc = d.postcode ?? "";
      let q: string;
      let weak = true;
      switch (variant) {
        case "street_hn":
          q = `${street} ${hn}`;
          weak = false;
          break;
        case "street_hn_pc_city":
          q = `${street} ${hn}, ${pc} ${city}`;
          break;
        case "street_hn_pcnospace_city":
          q = `${street} ${hn}, ${pc.replace(/\s+/g, "")} ${city}`;
          break;
        case "str_abbr_dot":
          q = `${streetVariant(street, "dot")} ${hn}`;
          weak = false;
          break;
        case "str_abbr":
          q = `${streetVariant(street, "nodot")} ${hn}`;
          weak = false;
          break;
        case "strasse_ss":
          q = `${streetVariant(street, "ss")} ${hn}`;
          weak = false;
          break;
        default:
          q = `${street} ${hn} ${city}`;
      }
      g.searchQuery("address", c, d, q, weak ? g.weakBias(d) : g.nearBias(d), {
        variant,
        address: true,
        lang,
      });
    }

  // postcodes
  for (const [c, k] of g.quota(n(TOTALS.postcode)))
    for (let i = 0; i < k; i++) {
      const vs = c === "nl" ? ["pc", "pc_nospace", "pc_city"] : ["pc", "pc_city"];
      const variant = vs[i % vs.length] as string;
      const d = g.take(
        c,
        "postcode",
        (x) =>
          (variant !== "pc_city" || !!str(x.address?.city)) &&
          (variant !== "pc_nospace" || /\s/.test(x.name?.name ?? "")),
      );
      const pc = d?.name?.name;
      if (!d || !pc) continue;
      const lang = langAt(c, d.centroid[0], d.centroid[1]);
      const city = oneSide(d, "city", lang) ?? "";
      const q =
        variant === "pc" ? pc : variant === "pc_nospace" ? pc.replace(/\s+/g, "") : `${pc} ${city}`;
      g.add({
        category: "postcode",
        country: c,
        variant,
        path: "/api",
        params: {
          q,
          limit: "8",
          lang,
          ...(variant === "pc_city" ? g.weakBias(d) : g.nearBias(d)),
        },
        expect: { kind: "postcode", postcode: pc, lon: d.centroid[0], lat: d.centroid[1] },
      });
    }

  // multilingual: the other-language name, in that language and in another one
  for (const [c, k] of g.quota(n(TOTALS.multilingual_items), MULTI_SHARE)) {
    const importantShare = c === "be" ? 0.3 : c === "lu" ? 0.5 : 0.8;
    for (let i = 0; i < k; i++) {
      const important = rng() < importantShare;
      const d =
        g.take(c, important ? "multiImportant" : "multiUniform") ??
        g.take(c, important ? "multiUniform" : "multiImportant");
      if (!d) break;
      const alt = g.pick(otherNames(d));
      const bias = important ? g.weakBias(d) : g.nearBias(d);
      const cross = alt.lang === "de" ? "en" : "de";
      g.searchQuery("multilingual", c, d, alt.text, bias, { lang: alt.lang, variant: "own_lang" });
      g.searchQuery("multilingual", c, d, alt.text, bias, { lang: cross, variant: "cross_lang" });
    }
  }

  // typos
  for (const [c, k] of g.quota(n(TOTALS.typo)))
    for (let i = 0; i < k; i++) {
      const d = mixed(c, i, (x) => letterCount(x.name?.name ?? "") >= 6);
      const name = d?.name?.name;
      const q = name && typo(name, rng);
      if (!d || !q) continue;
      g.searchQuery("typo", c, d, q, g.nearBias(d), {
        variant: i % 2 === 0 ? "random" : "important",
      });
    }
}

function generatePoints(g: Generator): void {
  const n = (x: number) => Math.max(1, Math.round(x * SCALE));
  // category_near: the app's nearby lookups around a matching place
  CATEGORY_TAGS.forEach((tags, gi) => {
    for (const [c, k] of g.quota(n(TOTALS.category_near_per_group)))
      for (let i = 0; i < k; i++) {
        const d = g.take(c, `cat${gi}`);
        if (!d) break;
        const [lon, lat] = offsetPoint(
          d.centroid[0],
          d.centroid[1],
          g.rng() * 500,
          g.rng() * 2 * Math.PI,
        );
        const radiusKm = g.rng() < 0.7 ? 1 : g.int(2, 5);
        const query = g.add({
          category: "category_near",
          country: c,
          variant: (tags[0] ?? "").split(":")[1] ?? "",
          path: "/reverse",
          params: {
            lon: lon.toFixed(6),
            lat: lat.toFixed(6),
            radius: String(radiusKm),
            limit: "50",
            lang: langAt(c, lon, lat),
            osm_tag: tags,
          },
          expect: { kind: "nearby", nearest: [], count: 0 },
        });
        g.probes.push({ query, probe: { lon, lat, maxDist: radiusKm * 1000, keep: 10, tags } });
      }
  });

  // reverse: a point 0–20 m from an address or POI
  for (const [c, k] of g.quota(n(TOTALS.reverse)))
    for (let i = 0; i < k; i++) {
      const d = g.take(c, "reverse");
      if (!d) break;
      const [lon, lat] = offsetPoint(
        d.centroid[0],
        d.centroid[1],
        g.rng() * 20,
        g.rng() * 2 * Math.PI,
      );
      const query = g.add({
        category: "reverse",
        country: c,
        variant: d.housenumber ? "address" : "poi",
        path: "/reverse",
        params: {
          lon: lon.toFixed(6),
          lat: lat.toFixed(6),
          limit: "1",
          lang: langAt(c, lon, lat),
          radius: "0.3",
        },
        expect: { kind: "reverse" },
      });
      g.probes.push({ query, probe: { lon, lat, maxDist: 1000, keep: 3 } });
    }
}

/**
 * common_near: a street or chain name found ≥ COMMON_MIN times, typed (whole, or a prefix of
 * 60 % but at least 5 characters) on a map 0–3 km from one of its instances at zoom 12–16;
 * the instances nearest to that point are right (pass 2).
 */
function generateCommon(g: Generator, counts: Map<number, number>, seed: number): void {
  const rng = mulberry32(seed ^ 0x5eed);
  const n = (x: number) => Math.max(1, Math.round(x * SCALE));
  const perName = new Map<string, number>();
  for (const [c, k] of g.quota(n(TOTALS.common_near))) {
    const list = [...(g.pools[c].common ?? [])];
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [list[i], list[j]] = [list[j] as DumpPlace, list[i] as DumpPlace];
    }
    let made = 0;
    for (const d of list) {
      if (made >= k) break;
      const name = d.name?.name;
      if (!name) continue;
      const norm = normalizeName(name);
      if ((counts.get(nameHash(norm)) ?? 0) < COMMON_MIN || (perName.get(norm) ?? 0) >= 2) continue;
      const prefix = made % 2 === 1;
      const q = prefix ? prefixOf(name, Math.max(5, Math.ceil(chars(name).length * 0.6))) : name;
      if (!q) continue;
      perName.set(norm, (perName.get(norm) ?? 0) + 1);
      made++;
      const r = rng() * 3000;
      const [lon, lat] = offsetPoint(d.centroid[0], d.centroid[1], r, rng() * 2 * Math.PI);
      const kind = d.osm_key === "highway" ? "street" : "poi";
      const query = g.add({
        category: "common_near",
        country: c,
        variant: `${kind}_${prefix ? "prefix" : "full"}`,
        path: "/api",
        params: {
          q,
          limit: "8",
          lang: langAt(c, lon, lat),
          ...g.bias(lon, lat, 12 + Math.floor(rng() * 5)),
        },
        expect: { kind: "nearest_named", name, nearest: [] },
      });
      g.probes.push({ query, probe: { lon, lat, maxDist: r + 2000, keep: 10, name: norm } });
    }
  }
}

/**
 * abbreviation: a place's `short_name` ("KaDeWe", "TUM"), as it is written and in small letters,
 * and its `official_name`, on a map near it; well-known places more often.
 */
function generateAbbreviations(g: Generator, seed: number): void {
  g.rng = mulberry32(seed ^ 0xabb);
  const n = (x: number) => Math.max(1, Math.round(x * SCALE));
  const add = (c: Country, tag: "short_name" | "official_name", variants: string[]) => {
    const d = g.take(c, tag);
    const name = d && tagName(d, tag);
    if (!d || !name) return;
    const bias = g.nearBias(d);
    for (const variant of variants) {
      const q = variant === "small" ? name.toLowerCase() : name;
      g.searchQuery("abbreviation", c, d, q, bias, { variant });
    }
  };
  for (const [c, k] of g.quota(n(TOTALS.short_name_items)))
    for (let i = 0; i < k; i++) add(c, "short_name", ["short", "small"]);
  for (const [c, k] of g.quota(n(TOTALS.official_name_items)))
    for (let i = 0; i < k; i++) add(c, "official_name", ["official"]);
}

let SCALE = 1;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const one = (k: string, dflt: string) => args.get(k)?.[0] ?? dflt;
  const dumps = resolve(one("dumps", "data/photon"));
  const out = resolve(one("out", "data/geocoder-eval/queries.jsonl"));
  const seed = Number(one("seed", "42"));
  SCALE = Number(one("scale", "1"));
  const countries = one("countries", COUNTRIES.join(",")).split(",") as Country[];
  const t0 = performance.now();
  const log = (msg: string) =>
    console.error(`[${((performance.now() - t0) / 1000).toFixed(1)} s] ${msg}`);

  log(`pass 1 (samples) over ${dumps}`);
  const p1 = await Promise.all(
    countries.map(async (c) => {
      const r = await runWorker<Awaited<ReturnType<typeof pass1>>>({
        kind: "pass1",
        file: join(dumps, FILES[c]),
        countryIdx: COUNTRIES.indexOf(c),
        seed,
      });
      log(`  ${c}: ${r.lines} lines`);
      return r;
    }),
  );
  const pools = Object.fromEntries(
    COUNTRIES.map((c) => [c, p1[countries.indexOf(c)]?.pools ?? {}]),
  ) as Pools;
  const populations = Object.fromEntries(countries.map((c, i) => [c, p1[i]?.populations]));

  const g = new Generator(seed, pools);
  for (const r of p1)
    for (const [k, v] of Object.entries(r.topImportance))
      g.topImportance.set(k, Math.max(g.topImportance.get(k) ?? 0, v));
  generateSearch(g);
  generatePoints(g);
  const counts = new Map<number, number>();
  for (const r of p1) for (const [h, k] of r.nameCounts) counts.set(h, (counts.get(h) ?? 0) + k);
  generateCommon(g, counts, seed);
  generateAbbreviations(g, seed);

  log(`pass 2 (ground truth of ${g.probes.length} point queries)`);
  const probes = g.probes.map((p) => p.probe);
  const p2 = await Promise.all(
    countries.map((c) =>
      runWorker<ProbeResult[]>({ kind: "pass2", file: join(dumps, FILES[c]), probes }),
    ),
  );
  g.probes.forEach(({ query, probe }, i) => {
    const all = p2.flatMap((r) => r[i]?.nearest ?? []).sort((a, b) => a.dist - b.dist);
    const count = p2.reduce((s, r) => s + (r[i]?.count ?? 0), 0);
    const nearest = all
      .slice(0, probe.keep)
      .map((x) => ({ ...x, dist: Math.round(x.dist * 10) / 10 }));
    if (query.expect.kind === "nearby") {
      query.expect.nearest = nearest;
      query.expect.count = count;
    } else if (query.expect.kind === "nearest_named") {
      query.expect.nearest = nearest;
    } else if (query.expect.kind === "reverse") {
      const first = nearest[0];
      if (first && first.dist <= 300) query.expect.nearest = first;
      const second = nearest[1];
      if (second) query.expect.second_dist = second.dist;
    }
  });

  await mkdir(dirname(out), { recursive: true });
  writeFileSync(out, `${g.queries.map((q) => JSON.stringify(q)).join("\n")}\n`);
  const seconds = (performance.now() - t0) / 1000;
  const table = new Map<string, Record<string, number>>();
  for (const q of g.queries) {
    const row = table.get(q.category) ?? {};
    row[q.country] = (row[q.country] ?? 0) + 1;
    row.total = (row.total ?? 0) + 1;
    table.set(q.category, row);
  }
  const meta = {
    seed,
    scale: SCALE,
    dumps,
    generated_s: Math.round(seconds),
    total: g.queries.length,
    per_category: Object.fromEntries(table),
    populations,
  };
  writeFileSync(out.replace(/\.jsonl$/, ".meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  console.log(`${g.queries.length} queries → ${out} in ${seconds.toFixed(0)} s`);
  console.log(
    ["category".padEnd(16), ...COUNTRIES.map((c) => c.padStart(6)), "total".padStart(7)].join(""),
  );
  for (const [cat, row] of table)
    console.log(
      [
        cat.padEnd(16),
        ...COUNTRIES.map((c) => String(row[c] ?? 0).padStart(6)),
        String(row.total).padStart(7),
      ].join(""),
    );
}

if (isMainThread && import.meta.main) await main();
