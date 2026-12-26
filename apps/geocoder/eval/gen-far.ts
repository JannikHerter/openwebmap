/**
 * Query set for well-known places far away: "Lissabon" typed with the map on Cologne. gen.ts's
 * `popular_far` only has places of its own few countries; with an index of all of Europe the
 * places near the map must not win against these either.
 *
 *   node apps/geocoder/eval/gen-far.ts --url http://localhost:2322 --countries pt,es,it \
 *     --out data/geocoder-eval/far.jsonl [--towns 8] [--sights 4] [--seed 42]
 *
 * The places come from the running geocoder: per country the most important towns and sights of
 * each first letter (a search of one letter with a country filter and without a map position
 * orders by importance alone). Each is asked for by its name in the language of a city of gen.ts
 * at least 200 km away, whole and as the first 60 % of its letters.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  distanceM,
  mulberry32,
  normalizeName,
  type PhotonFeature,
  parseArgs,
  type Query,
} from "./common.ts";
import { CITIES } from "./gen.ts";

const args = parseArgs(process.argv.slice(2));
const one = (k: string, fallback?: string) => args.get(k)?.[0] ?? fallback;
const url = one("url", "http://localhost:2322");
const countries = one("countries")?.split(",") ?? [];
const counts = { city: Number(one("towns", "8")), other: Number(one("sights", "4")) };
const random = mulberry32(Number(one("seed", "42")));

/** The index's best-known places of a country, most important first. */
async function best(country: string, layer: "city" | "other"): Promise<PhotonFeature[]> {
  const found = new Map<string, { f: PhotonFeature; importance: number }>();
  await Promise.all(
    [..."abcdefghijklmnopqrstuvwxyz"].map(async (letter) => {
      const p = new URLSearchParams({
        q: letter,
        countrycode: country,
        layer,
        limit: "10",
        lang: "default",
        debug: "1",
      });
      const res = await fetch(`${url}/api?${p}`);
      const { features } = (await res.json()) as { features: PhotonFeature[] };
      for (const f of features) {
        const debug = String((f.properties as Record<string, unknown>)._debug);
        const importance = Number(/importance ([\d.]+)/.exec(debug)?.[1] ?? 0);
        const name = normalizeName(f.properties.name ?? "");
        if ((found.get(name)?.importance ?? 0) < importance) found.set(name, { f, importance });
      }
    }),
  );
  return [...found.values()]
    .sort(
      (a, b) =>
        b.importance - a.importance || (a.f.properties.osm_id ?? 0) - (b.f.properties.osm_id ?? 0),
    )
    .slice(0, counts[layer])
    .map((x) => x.f);
}

/** Its name in a language. */
async function nameIn(f: PhotonFeature, lang: string): Promise<string | undefined> {
  const p = new URLSearchParams({
    q: f.properties.name ?? "",
    lang,
    limit: "20",
    countrycode: f.properties.countrycode ?? "",
  });
  const { features } = (await (await fetch(`${url}/api?${p}`)).json()) as {
    features: PhotonFeature[];
  };
  return features?.find((x) => x.properties.osm_id === f.properties.osm_id)?.properties.name;
}

const queries: Query[] = [];
for (const country of countries) {
  for (const layer of ["city", "other"] as const) {
    for (const f of await best(country, layer)) {
      const [lon, lat] = f.geometry.coordinates as [number, number];
      const far = CITIES.filter((c) => distanceM(c.lon, c.lat, lon, lat) >= 200_000);
      const from = far[Math.floor(random() * far.length)];
      const name = from && (await nameIn(f, from.lang));
      if (!from || !name) continue;
      const { osm_type, osm_id, osm_key, osm_value } = f.properties;
      const place = {
        lon,
        lat,
        osm_type,
        osm_id,
        osm_key,
        osm_value,
        name,
        names: [f.properties.name ?? name],
      };
      const letters = [...name];
      const typed = {
        whole: name,
        typing: letters
          .slice(0, Math.ceil(letters.length * 0.6))
          .join("")
          .trim(),
      };
      for (const [kind, q] of Object.entries(typed)) {
        if (q.length < 3) continue;
        queries.push({
          id: `far-${country}-${layer}-${osm_type}${osm_id}-${kind}`,
          category: "popular_far",
          country,
          variant: `${layer === "city" ? "town" : "sight"}_${kind}`,
          path: "/api",
          params: {
            q,
            limit: "8",
            lang: from.lang,
            lon: from.lon.toFixed(5),
            lat: from.lat.toFixed(5),
            zoom: "12",
            location_bias_scale: "0.3",
          },
          expect: { kind: "item", place },
        } as Query);
      }
    }
  }
}
const out = resolve(one("out", "data/geocoder-eval/far.jsonl") as string);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, queries.map((q) => `${JSON.stringify(q)}\n`).join(""));
console.log(`${queries.length} queries → ${out}`);
