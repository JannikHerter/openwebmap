/**
 * Query set for addresses whose house number the index doesn't have in the town typed, but in
 * another town of a district (county, province …) that is called like it: "Gartenstraße 17
 * Tübingen", with a 17 only in Ammerbuch, Landkreis Tübingen. The street in the town typed has to
 * come first (`missing_number`). And the other way round, where the house in the other town is meant
 * (`district_house`): its own postcode is typed, the district's whole name, or the town has no
 * such street.
 *
 *   node apps/geocoder/eval/gen-other-town.ts --url http://localhost:2322 --countries de,it,pl,se \
 *     --out data/geocoder-eval/other-town.jsonl [--n 40] [--seed 42] [--bbox 8.3,48.2,9.6,49]
 *
 * --n: queries per country and variant. --bbox: only towns in it (a region of the phone's). The addresses come from the running geocoder, but no
 * answer depends on what it ranks first: a number is missing when none of the 50 best houses for
 * the address, asked for at the street itself, is in the town.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type Category,
  distanceM,
  mulberry32,
  normalizeName,
  offsetPoint,
  type PhotonFeature,
  parseArgs,
  type Query,
} from "./common.ts";
import { inOrder } from "./gen-europe.ts";
import { normalizeHousenumber, normalizePostcode, sameStreet } from "./rules.ts";

const words = (s: string | undefined) => normalizeName(s ?? "").split(/[^\p{L}\p{N}]+/u);

/** A county or state whose name has the town's words: "Landkreis Tübingen", "powiat gdański" (as a beginning). */
export function calledLike(area: string | undefined, town: string): boolean {
  const all = words(area);
  return !!area && words(town).every((t) => all.some((w) => w.startsWith(t)));
}

/** The house has the number `n`, alone or as one of the numbers in it ("30/31", "14-18"). */
export function hasNumber(housenumber: string | undefined, n: number): boolean {
  const numbers = (normalizeHousenumber(housenumber ?? "").match(/\d+/g) ?? []).map(Number);
  const [from = -1, to = from] = numbers;
  return numbers.includes(n) || (from < n && n < to && to - from <= 20);
}

const VARIANTS = [
  ...["street_hn_city", "street_hn_pc_city", "no_numbers"],
  ...["own_postcode", "no_such_street", "district_name"],
];

/** Requests at the same time. */
const SIDE_BY_SIDE = 8;

/** `f` of every item, several at a time; the results in order. */
async function sideBySide<T, R>(items: T[], f: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await f(items[i] as T);
  };
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, worker));
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const one = (k: string, fallback: string) => args.get(k)?.[0] ?? fallback;
  const url = one("url", "http://localhost:2322");
  const wanted = Number(one("n", "40"));
  const seed = Number(one("seed", "42"));
  const [west = 0, south = 0, east = 0, north = 0] = one("bbox", "-180,-90,180,90")
    .split(",")
    .map(Number);
  const orders = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../../engine/crates/owm-search/src/countries.json"),
      "utf8",
    ),
  ) as Record<string, { address?: string }>;

  async function ask(path: string, params: Record<string, string | number>) {
    const p = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    const res = await fetch(`${url}${path}?${p}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${path}?${p}`);
    return ((await res.json()) as { features: PhotonFeature[] }).features;
  }

  /** A query without its map position, and the town to put the map at. */
  interface Draft {
    category: Category;
    variant: string;
    q: string;
    at: [number, number];
    expect: Query["expect"];
  }
  const nearby = { lang: "default", limit: 50 };
  const generator = (country: string, i: number) =>
    mulberry32(seed ^ [...country].reduce((h, c) => h * 33 + c.charCodeAt(0), 5 + i * 7919));
  const shuffled = <T>(list: T[], random: () => number) =>
    list
      .map((x) => [random(), x] as const)
      .sort((a, b) => a[0] - b[0])
      .map((x) => x[1]);
  const isIn = (name: string) => (f: PhotonFeature) =>
    normalizeName(f.properties.city ?? "") === normalizeName(name);

  /** The towns that a district is called like, by the first letters of their names. */
  async function townsOf(country: string): Promise<PhotonFeature[]> {
    const starts = [..."abcdefghijklmnopqrstuvwxyz"].flatMap((a) => [
      a,
      ...[..."aeiouylrhnst"].map((b) => a + b),
    ]);
    const params = { countrycode: country, layer: "city", ...nearby };
    const found = await sideBySide(starts, (q) => ask("/api", { q, ...params }));
    const towns = new Map<string, PhotonFeature>();
    for (const f of found.flat()) {
      const { name = "", county, state } = f.properties;
      const [lon, lat] = f.geometry.coordinates;
      if (lon < west || lon > east || lat < south || lat > north) continue;
      if (name.length > 2 && (calledLike(county, name) || calledLike(state, name)))
        towns.set(name, f);
    }
    return [...towns.values()];
  }

  /** Addresses of other towns in the district whose street the town has too, without that number. */
  async function missingNumbers(
    name: string,
    at: [number, number],
    order: string,
    short: string,
    random: () => number,
  ): Promise<Draft[]> {
    const here = isIn(name);
    const [lon, lat] = offsetPoint(...at, 5000 + random() * 15_000, random() * 2 * Math.PI);
    const around = await ask("/reverse", { lon, lat, radius: 8, layer: "house", ...nearby });
    const addresses = new Map<string, number>();
    for (const f of shuffled(around, random)) {
      const { street = "", housenumber = "", county, state } = f.properties;
      const n = Number.parseInt(housenumber, 10);
      if (street && n > 0 && !here(f) && (calledLike(county, name) || calledLike(state, name)))
        addresses.set(street, n);
    }
    const drafts: Draft[] = [];
    for (const [s, n] of [...addresses].slice(0, 10)) {
      const inTown = (await ask("/api", { q: `${s} ${name}`, layer: "street", ...nearby })).filter(
        (f) => f.properties.name && sameStreet(f.properties.name, s) && here(f),
      );
      const street = inTown[0];
      if (!street) continue;
      // no such number at any of the town's streets of that name, but higher ones or none at all
      const own = (f: PhotonFeature) => sameStreet(f.properties.street ?? "", s);
      let highest = 0;
      let has = false;
      for (const { geometry } of inTown.slice(0, 4)) {
        const [slon, slat] = geometry.coordinates;
        const spot = { lon: slon, lat: slat, ...nearby };
        // (`layer=house` in a search has no house numbers of streets)
        const [houses, found] = await Promise.all([
          ask("/reverse", { ...spot, layer: "house", radius: 0.4 }),
          ask("/api", { q: `${s} ${n} ${name}`, zoom: 16, ...spot }),
        ]);
        const numbers = houses
          .filter((f) => own(f) && here(f))
          .map((f) => Number.parseInt(f.properties.housenumber ?? "", 10));
        highest = Math.max(highest, ...numbers.filter((x) => x > 0));
        // (a street that goes on into the next town isn't another one)
        const near = (f: PhotonFeature) => distanceM(slon, slat, ...f.geometry.coordinates) < 3000;
        has ||= found.some(
          (f) => own(f) && hasNumber(f.properties.housenumber, n) && (here(f) || near(f)),
        );
      }
      if (has || (highest && n > highest)) continue;
      const [slon, slat] = street.geometry.coordinates;
      const { osm_type, osm_id, osm_key, osm_value, postcode, city } = street.properties;
      const place = {
        ...{ lon: slon, lat: slat, osm_type, osm_id, osm_key, osm_value },
        ...{ name: street.properties.name, city },
      };
      const also = inTown
        .map((f) => f.properties)
        .flatMap((p) =>
          p.osm_type && p.osm_id ? [{ osm_type: p.osm_type, osm_id: p.osm_id }] : [],
        );
      const withPostcode = postcode && random() < 0.5;
      const variant = !highest ? "no_numbers" : `street_hn_${withPostcode ? "pc_city" : "city"}`;
      const parts = { s, n: String(n), z: withPostcode ? postcode : "", c: name };
      const q = inOrder(withPostcode ? order : short, parts);
      const expect: Query["expect"] = { kind: "item", place, also };
      drafts.push({ category: "missing_number", variant, q, at, expect });
    }
    return drafts;
  }

  /** A house in another town of the district that is meant. */
  async function meantElsewhere(
    name: string,
    at: [number, number],
    order: string,
    short: string,
    random: () => number,
  ): Promise<Draft[]> {
    const here = isIn(name);
    const [lon, lat] = offsetPoint(...at, 5000 + random() * 10_000, random() * 2 * Math.PI);
    const around = await ask("/reverse", { lon, lat, radius: 5, layer: "house", ...nearby });
    const candidates = around.filter((f) => {
      const { street, housenumber, city, county } = f.properties;
      const complete = street && city && /^\d+[a-z]?$/i.test(housenumber ?? "");
      return complete && !here(f) && calledLike(county, name);
    });
    const house = shuffled(candidates, random)[0];
    if (!house) return [];
    const { street: s = "", housenumber: n = "", postcode: z = "" } = house.properties;
    const { osm_type, osm_id, osm_key, osm_value, city, county = "" } = house.properties;
    const [hlon, hlat] = house.geometry.coordinates;
    const place = {
      ...{ lon: hlon, lat: hlat, osm_type, osm_id, osm_key, osm_value },
      ...{ street: s, housenumber: n, postcode: z, city },
    };
    const [streets, houses] = await Promise.all([
      ask("/api", { q: `${s} ${name}`, layer: "street", ...nearby }),
      ask("/api", { q: `${s} ${n} ${name}`, ...nearby }),
    ]);
    const inTown = streets.filter(here);
    const same = houses.filter(
      (f) =>
        sameStreet(f.properties.street ?? "", s) &&
        distanceM(hlon, hlat, ...f.geometry.coordinates) > 300,
    );
    const itsPostcode = (f: PhotonFeature) =>
      normalizePostcode(f.properties.postcode ?? "") === normalizePostcode(z);
    const parts = { s, n, z, c: name };
    const draft = (variant: string, q: string): Draft => ({
      ...{ category: "district_house", variant, q, at },
      expect: { kind: "item", place, address: true },
    });
    const drafts: Draft[] = [];
    if (z && inTown.length && !inTown.some(itsPostcode) && !same.some(itsPostcode))
      drafts.push(draft("own_postcode", inOrder(order, parts)));
    // (with several such houses nobody could say which one is meant)
    if (!same.length && !inTown.length)
      drafts.push(draft("no_such_street", inOrder(short, { ...parts, z: "" })));
    if (!same.length && words(county).length > words(name).length)
      drafts.push(draft("district_name", inOrder(short, { ...parts, z: "", c: county })));
    return drafts;
  }

  async function ofCountry(country: string): Promise<Query[]> {
    const order = orders[country]?.address ?? "s n, z c";
    const short = order.startsWith("n") ? "n s, c" : "s n c";
    const random = generator(country, 0);
    const towns = shuffled(await townsOf(country), random);
    const queries: Query[] = [];
    const count = (variant: string) => queries.filter((q) => q.variant === variant).length;
    // every town up to a few times, until there are enough
    const visits = Math.min(towns.length * 6, wanted * 6);
    for (let i = 0; i < visits && VARIANTS.some((v) => count(v) < wanted); i += SIDE_BY_SIDE) {
      const some = Array.from({ length: Math.min(SIDE_BY_SIDE, visits - i) }, (_, j) => i + j);
      const drafts = await sideBySide(some, async (visit) => {
        const town = towns[visit % towns.length] as PhotonFeature;
        const name = town.properties.name as string;
        const at = town.geometry.coordinates;
        return [
          ...(await missingNumbers(name, at, order, short, generator(country, 2 * visit + 1))),
          ...(await meantElsewhere(name, at, order, short, generator(country, 2 * visit + 2))),
        ];
      });
      for (const { category, variant, q, at, expect } of drafts.flat()) {
        const n = count(variant);
        if (n >= wanted || queries.some((x) => x.params.q === q)) continue;
        const params: Record<string, string> = { q, limit: "8", lang: "default" };
        // every other one with the map within 10 km of the town
        if (n % 2) {
          const [lon, lat] = offsetPoint(...at, random() * 10_000, random() * 2 * Math.PI);
          Object.assign(params, { lon: lon.toFixed(5), lat: lat.toFixed(5) });
          Object.assign(params, { zoom: "12", location_bias_scale: "0.3" });
        }
        const id = `${country}-${variant}-${n + 1}`;
        queries.push({ id, category, country, variant, path: "/api", params, expect });
      }
    }
    const counts = VARIANTS.map((v) => `${v} ${count(v)}`).join(", ");
    console.log(`${country}: ${towns.length} towns, ${queries.length} queries (${counts})`);
    return queries;
  }

  const countries = one("countries", "de").split(",");
  const queries: Query[] = [];
  for (const country of countries) queries.push(...(await ofCountry(country)));
  const out = resolve(one("out", "data/geocoder-eval/other-town.jsonl"));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, queries.map((q) => `${JSON.stringify(q)}\n`).join(""));
  console.log(`${queries.length} queries → ${out}`);
}

if (import.meta.main) await main();
