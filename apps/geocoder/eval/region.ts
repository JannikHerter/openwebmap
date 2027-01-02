/**
 * One pass over the configured Photon dumps. Give each country its own sample
 * of names and addresses, even when two countries share a dump. Use the fixed
 * four-country gen.ts set as well for its harder categories and reverse searches.
 *
 *   node apps/geocoder/eval/region.ts [--dumps data/photon] [--per-kind 96] [--seed 42]
 *   node apps/geocoder/eval/run.ts --queries data/geocoder-eval/region.jsonl \
 *     --engine trial=http://localhost:2322 --by-country
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type ExpectedPlace, hashUnit, offsetPoint, parseArgs, type Query } from "./common.ts";
import { type DumpLine, parseHead, streamLines, strField } from "./dump.ts";
import { expectedOf, nameHash, prefixOf, TopK, typeableName } from "./gen.ts";

type Sample = { text: string; place: ExpectedPlace };

export function regionSampler(codes: string[], bbox: string, count: number, seed: number) {
  // (several with a semicolon between them: the region and its islands)
  const boxes = bbox.split(";").map((box) => {
    const [west = NaN, south = NaN, east = NaN, north = NaN] = box.split(",").map(Number);
    if (!(west < east && south < north)) throw new Error(`Invalid regional bounds: ${bbox}`);
    return [west, south, east, north] as const;
  });
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(seed))
    throw new Error("Expected an integer seed and a positive number of samples per kind");
  const pools = new Map(
    codes.map((code) => [
      code,
      { full_name: new TopK<Sample>(count), address: new TopK<Sample>(count) },
    ]),
  );

  // A stable key per file and line lets us skip the (potentially large)
  // JSON parse once a record can't make either sample.
  function add(line: DumpLine, fileKey: number) {
    const code = strField(line.tail, "country_code") ?? strField(line.pre, "country_code");
    const country = code && pools.get(code);
    if (!country) return;
    const rank = 1 - hashUnit(seed, fileKey, line.lineNo);
    if (rank <= country.full_name.threshold() && rank <= country.address.threshold()) return;
    const d = parseHead(line.head());
    if (d?.country_code !== code || !d?.centroid) return;
    if (d.osm_key === "place" && d.osm_value === "postcode") return;
    const [lon, lat] = d.centroid;
    if (!boxes.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n)) return;
    const place = expectedOf(d);
    const name = place.name?.trim();
    if (typeableName(name)) country.full_name.push(rank, { text: name, place });
    if (place.street && place.housenumber) {
      const text = `${place.street} ${place.housenumber} ${place.city ?? ""}`.trim();
      if (typeableName(text)) country.address.push(rank, { text, place });
    }
  }

  function queries(): Query[] {
    const result: Query[] = [];
    for (const [country, samples] of pools) {
      if (!samples.full_name.items.length && !samples.address.items.length)
        throw new Error(
          `No usable places for ${country} in ${bbox}. Check dumps and regional bounds.`,
        );
      for (const category of ["full_name", "address"] as const) {
        samples[category].sorted().forEach(({ text, place }, i) => {
          // Alternate unassisted searches with a map centred 2 km away.
          const params: Query["params"] = {
            q: text,
            limit: "8",
            lang: ["en", "de", "nl", "fr"][Math.floor(i / 2) % 4] ?? "en",
          };
          if (i % 2) {
            const bearing = hashUnit(seed, nameHash(country), i) * 2 * Math.PI;
            const [x, y] = offsetPoint(place.lon, place.lat, 2000, bearing);
            Object.assign(params, {
              lon: String(x),
              lat: String(y),
              zoom: "12",
              location_bias_scale: "0.3",
            });
          }
          const id = `${country}-${category}-${i}`;
          const query: Query = {
            country,
            category,
            id,
            path: "/api",
            params,
            expect: { kind: "item", place, address: category === "address" },
          };
          result.push(query);
          const prefix = category === "full_name" && prefixOf(text, 5);
          if (prefix)
            result.push({
              ...query,
              category: "prefix_5",
              id: `${id}-prefix`,
              params: { ...params, q: prefix },
            });
        });
      }
    }
    return result;
  }
  return { add, queries };
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const dumps = resolve(args.get("dumps")?.[0] ?? "data/photon");
  const output = resolve(args.get("out")?.[0] ?? "data/geocoder-eval/region.jsonl");
  const script = resolve(import.meta.dirname, "../../../scripts/data/regions.sh");
  const config = execFileSync(
    "bash",
    [
      "-ec",
      `source "$1"
       printf "%s\\n" "$TILES_BOXES" "\${OVERTURE_COUNTRIES[*],,}"
       printf "%s.jsonl.zst\\n" "\${PHOTON_COUNTRIES[@]##*/}"`,
      "region",
      script,
    ],
    { encoding: "utf8" },
  );
  const [bounds, countries, ...files] = config.trim().split("\n");
  if (!bounds || !countries || !files.length) throw new Error("Empty region configuration");
  const codes = countries.split(" ");
  const count = Number(args.get("per-kind")?.[0] ?? 96);
  const sampler = regionSampler(codes, bounds, count, Number(args.get("seed")?.[0] ?? 42));
  for (const file of files) {
    const key = nameHash(file);
    const n = await streamLines(join(dumps, file), (line) => sampler.add(line, key));
    console.error(`${file}  ${n} lines`);
  }
  const rows = sampler.queries();
  for (const code of codes) {
    const here = rows.filter((r) => r.country === code);
    const n = (kind: string) => here.filter((r) => r.category === kind).length;
    console.log(
      `${code}  ${n("full_name")} names, ${n("address")} addresses, ${n("prefix_5")} prefixes`,
    );
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  console.log(`${rows.length} queries → ${output}`);
}
