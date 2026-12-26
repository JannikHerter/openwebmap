/**
 * Builds what the service answers from (src/store.ts):
 *   node apps/ask/scripts/build-store.ts <w,s,e,n> <osm.geojsonl> <overture.jsonl> <crawl.jsonl> <out.sqlite> [<pages.jsonl> [model|both]]
 * An empty file (/dev/null) stands for a source there is none of. <osm.geojsonl>: `osmium export -f geojsonseq -a type,id` of the area; <overture.jsonl>: our
 * geocoder's import of Overture, cut to the area; <crawl.jsonl>: scripts/crawl.ts;
 * <pages.jsonl>: a language model's readings of the pages (eval/model.ts), to be used alone or
 * for what the rules don't find on a page.
 */
import { createReadStream, existsSync, renameSync, rmSync } from "node:fs";
import { distanceLonLatM } from "@openwebmap/shared/geo";
import { geoJsonSeq, lines as textLines } from "../../../scripts/data/lines.ts";
import type { Site } from "../src/crawl/site.ts";
import { townsIn, wordsIn } from "../src/extract/match.ts";
import { dishWords, everyday, mentions, type Spread } from "../src/extract/mentions.ts";
import { type PageReading, verified } from "../src/extract/model.ts";
import { byRules, type Read, type ReadPage, readSite, withinMs } from "../src/extract/site.ts";
import type { Place } from "../src/facts.ts";
import {
  brandsOf,
  kindsOf,
  markNamesakes,
  notInOsm,
  osmPlace,
  overturePlace,
  websiteOf,
} from "../src/places.ts";
import { Store } from "../src/store.ts";
import { TRAFFIC, Traffic } from "../src/traffic-noise.ts";

const FOOD =
  /^(amenity=(restaurant|fast_food|cafe|bar|pub|biergarten|food_court|ice_cream)|shop=(bakery|pastry|confectionery|butcher))$/;

const [area, osmFile, overtureFile, crawlFile, out, pagesFile, mode = "both"] = process.argv
  .slice(2)
  .filter((a) => !a.startsWith("--"));
/** `--roads=<roads.geojsonl>` of scripts/extract-osm.sh, for how quiet parks and hotels are. */
const roads = process.argv.find((a) => a.startsWith("--roads="))?.slice(8);
if (!area || !osmFile || !overtureFile || !crawlFile || !out) {
  console.error(
    "build-store.ts <w,s,e,n> <osm.geojsonl> <overture.jsonl> <crawl.jsonl> <out.sqlite>",
  );
  process.exit(2);
}

const lines = <T>(file: string) => geoJsonSeq<T>(createReadStream(file));

// (a closed way comes twice, as a line and as an area)
const byId = new Map<string, Place>();
for await (const f of lines<Parameters<typeof osmPlace>[0]>(osmFile)) {
  const p = osmPlace(f);
  if (p) byId.set(p.id, p);
}
const osm = [...byId.values()];
const overture: Place[] = [];
for await (const f of lines<Parameters<typeof overturePlace>[0]>(overtureFile)) {
  const p = overturePlace(f);
  if (p) overture.push(p);
}
const places = [...osm, ...notInOsm(overture, osm)];
markNamesakes(places);
if (roads) {
  const traffic = new Traffic(area.split(",").map(Number) as [number, number, number, number]);
  for await (const way of lines<Parameters<Traffic["add"]>[0]>(roads)) traffic.add(way);
  for (const p of places) {
    const near = traffic.near(p);
    if (near) p.tags[TRAFFIC] = near;
  }
}

const bySite = new Map<string, Place[]>();
for (const p of places) {
  const site = websiteOf(p.tags);
  if (site) bySite.set(site, [...(bySite.get(site) ?? []), p]);
}
// the town around places without an address: the nearest one that has it
const addressed = places.filter((p) => p.tags["addr:city"] && p.tags["addr:postcode"]);
const townOf = (p: Place) => {
  let best: { m: number; at?: Place } = { m: 1000 };
  if (!p.tags["addr:city"])
    for (const q of addressed) {
      const m = distanceLonLatM(p.lon, p.lat, q.lon, q.lat);
      if (m < best.m) best = { m, at: q };
    }
  const t = best.at?.tags;
  return t ? { city: t["addr:city"] as string, postcode: t["addr:postcode"] as string } : {};
};
const pages = new Map<string, PageReading>();
if (pagesFile)
  for await (const p of lines<{ id: string; reading?: PageReading }>(pagesFile))
    if (p.reading) pages.set(p.id, p.reading);
const readPage: ReadPage = (doc) => {
  const reading = pages.get(doc.sha256);
  if (!reading) return byRules(doc);
  const model = verified(doc, reading);
  if (mode === "model") return model;
  const rules = byRules(doc);
  const known = new Set(rules.facts.map((f) => (f.type === "trait" ? f.trait : f.type)));
  return {
    facts: [
      ...rules.facts,
      ...model.facts.filter((f) => !known.has(f.type === "trait" ? f.trait : f.type)),
    ],
    dishes: model.dishes.length ? model.dishes : rules.dishes,
  };
};
const small = new Map<string, number>();
/** Which towns there are: those of the addresses on all these websites. */
const written = new Map<string, number>();
for await (const line of textLines(createReadStream(crawlFile))) {
  for (const town of townsIn(line)) written.set(town, (written.get(town) ?? 0) + 1);
  for (const word of wordsIn(line)) small.set(word, (small.get(word) ?? 0) + 1);
}
// (Senden is a town here, though one can "senden" an email as well)
const towns = new Set(
  [...written].filter(([t, n]) => (small.get(t) ?? 0) <= 2 * n).map(([town]) => town),
);
const read = new Map<string, Read>();
let slow = 0;
/** Lines that a crawl which was cut off left, and sites our code stumbles over: one site less. */
let broken = 0;
for await (const line of textLines(createReadStream(crawlFile))) {
  if (!line.trim()) continue;
  let site: Site;
  try {
    site = JSON.parse(line) as Site;
  } catch {
    broken++;
    continue;
  }
  const linked = bySite.get(site.start) ?? [];
  if (site.outcome !== "ok") continue;
  for (const p of linked) {
    let got: Read | undefined;
    try {
      const work = () =>
        readSite(
          p,
          site.docs,
          linked.filter((o) => o !== p),
          { ...townOf(p), towns },
          readPage,
        );
      // (a second try: on a busy machine an ordinary site takes longer, too)
      got = withinMs(5000, work) ?? withinMs(20_000, work);
    } catch (e) {
      console.error(`${site.start}: ${e}`);
      broken++;
      continue;
    }
    if (got) read.set(p.id, got);
    else slow++;
  }
}

const dishes = dishWords([...read.values()].map((r) => [...r.dishes, ...r.names]));
const named = new Map([...read].map(([id, r]) => [id, mentions(r.pages, dishes)]));
const spread = new Map<string, Spread>();
const sites: Spread = { eating: 0, others: 0 };
for (const p of places) {
  const words = named.get(p.id);
  if (!words) continue;
  const who = kindsOf(p.tags).some((k) => FOOD.test(k)) ? "eating" : "others";
  sites[who]++;
  for (const w of words.keys()) {
    const n = spread.get(w) ?? { eating: 0, others: 0 };
    n[who]++;
    spread.set(w, n);
  }
}
const common = everyday(spread, sites);
for (const [id, words] of named)
  for (const [value, source] of words)
    if (!common.has(value)) read.get(id)?.facts.push({ type: "mention", value, ...source });

const temporary = `${out}.new`;
rmSync(temporary, { force: true });
const store = new Store(temporary, true);
store.transaction(() => {
  store.setMeta("area", JSON.stringify(area.split(",").map(Number)));
  store.setMeta("built", new Date().toISOString());
  for (const p of places) {
    const got = read.get(p.id);
    store.add(p, got?.facts, got?.dishes);
  }
  for (const b of brandsOf(places)) store.addBrand(b);
});
console.log(
  JSON.stringify({ osm: osm.length, overture: overture.length, ...store.counts(), slow, broken }),
);
store.close();
// (a service that has the old file open keeps it)
if (existsSync(out)) rmSync(out);
renameSync(temporary, out);
