/**
 * The "landmark" category: well-known places (sights, museums, airports, main stations) from a
 * hand-picked list, landmarks.json, searched the way a visitor does: from far away, by the local
 * name, the English name or with a typo. The generated categories pick their places from the
 * dumps by importance, so they can't catch a famous place whose importance is missing there
 * (Nominatim's importance table only covers some kinds of Wikidata items), and their typo
 * queries search near the place.
 *
 *   node apps/geocoder/eval/landmarks.ts [--out data/geocoder-eval/landmarks.jsonl] [--seed 7]
 *
 * Variants (all with limit 8):
 * - name: the local name on a wide view of the region (lat 51.3, lon 8.8, zoom 8), lang en
 * - city_view: the local name from a big city 200+ km away (zoom 12), lang de
 * - english: the English name, wide view, lang en
 * - typo: one random edit of the local name (gen.ts `typo`), wide view, lang en
 * - typo_hand: typos people make ("brandenburgr tor", "checkpoint charly"), wide view, lang en
 * - short: what people there call it ("KaDeWe", "TUM"), in the town (3 km away, zoom 12), lang de
 *
 * Each place in landmarks.json was looked up in the index by hand (osm id), so a right answer is
 * that object or one listed in `also`, without the same-name rules of rules.ts (`exact`: a
 * namesake beside a landmark is another thing). Typos that are only the name in other case,
 * without its accents or punctuation are left out. Run the result with run.ts like any other
 * query set.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  type Country,
  distanceM,
  type ExpectedPlace,
  type ItemExpect,
  mulberry32,
  normalizeName,
  offsetPoint,
  parseArgs,
  type Query,
} from "./common.ts";
import { typo } from "./gen.ts";

export interface Landmark {
  /** What people type: the local name. */
  q: string;
  /** The English name, where it differs. */
  en?: string;
  /** Typos people make. */
  typos?: string[];
  /** Its abbreviation (OSM's `short_name`). */
  short?: string;
  country: Country;
  place: ExpectedPlace;
  /** Other objects that are right too (a station's node and its building). */
  also?: ItemExpect["also"];
}

export const WIDE_VIEW = { lat: "51.3", lon: "8.8", zoom: "8" };

/** Map views of big cities, tried in this order: the first 200+ km from the place. */
export const CITY_VIEWS: [string, number, number][] = [
  ["Hamburg", 9.9937, 53.5511],
  ["München", 11.5755, 48.1374],
  ["Berlin", 13.405, 52.52],
  ["Köln", 6.9603, 50.9375],
  ["Amsterdam", 4.9041, 52.3676],
];

export function cityView(p: ExpectedPlace): Record<string, string> {
  const far = CITY_VIEWS.find(([, lon, lat]) => distanceM(lon, lat, p.lon, p.lat) >= 200_000);
  const [, lon, lat] = far ?? (CITY_VIEWS[0] as [string, number, number]);
  return { lat: String(lat), lon: String(lon), zoom: "12" };
}

/** A name as the geocoder searches it: lower case, no diacritics, punctuation as spaces. */
const asSearched = (s: string) =>
  normalizeName(s)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function landmarkQueries(list: Landmark[], seed: number): Query[] {
  const out: Query[] = [];
  const add = (
    l: Landmark,
    variant: string,
    q: string,
    lang: string,
    view: Record<string, string>,
  ) =>
    out.push({
      id: `landmark-${String(out.length + 1).padStart(4, "0")}`,
      category: "landmark",
      country: l.country,
      variant,
      path: "/api",
      params: { q, limit: "8", lang, ...view },
      expect: { kind: "item", place: l.place, exact: true, ...(l.also ? { also: l.also } : {}) },
    });
  list.forEach((l, i) => {
    add(l, "name", l.q, "en", WIDE_VIEW);
    add(l, "city_view", l.q, "de", cityView(l.place));
    if (l.en) add(l, "english", l.en, "en", WIDE_VIEW);
    const t = typo(l.q, mulberry32(seed * 1000 + i));
    if (t) add(l, "typo", t, "en", WIDE_VIEW);
    const same = new Set([l.q, l.en].filter((n) => n !== undefined).map(asSearched));
    for (const h of l.typos ?? []) {
      if (!same.has(asSearched(h))) add(l, "typo_hand", h, "en", WIDE_VIEW);
    }
    if (l.short) {
      const [lon, lat] = offsetPoint(l.place.lon, l.place.lat, 3000, i);
      add(l, "short", l.short, "de", { lat: lat.toFixed(5), lon: lon.toFixed(5), zoom: "12" });
    }
  });
  return out;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const out = resolve(args.get("out")?.[0] ?? "data/geocoder-eval/landmarks.jsonl");
  const seed = Number(args.get("seed")?.[0] ?? 7);
  const list = JSON.parse(
    readFileSync(new URL("./landmarks.json", import.meta.url), "utf8"),
  ) as Landmark[];
  const queries = landmarkQueries(list, seed);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${queries.map((q) => JSON.stringify(q)).join("\n")}\n`);
  console.log(`${queries.length} queries for ${list.length} places → ${out}`);
}

if (import.meta.main) main();
