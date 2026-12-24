#!/usr/bin/env node
/**
 * The ferry lines between two countries, for download.sh, which leaves them out of the routing graph
 * (CLOSED_FERRIES in regions.sh).
 *
 *   osmium export … -a id -f geojsonseq | node scripts/data/closed-ferries.ts cy-tr   # → w229499874 …
 *
 * A line belongs to the countries its ends are in, their waters (12 nautical miles) included. OSM may
 * have it in pieces that meet on the high seas: those count as one line, also when a line to a third
 * country meets them there. download.sh prints what was left out.
 */
import { text } from "node:stream/consumers";
import { countryAt } from "../../packages/shared/src/countries.ts";

interface Ferry {
  properties: { "@id": number };
  geometry: { type: string; coordinates: [number, number][] };
}

export function closedFerries(ferries: Ferry[], pairs: string[]): number[] {
  const closed = new Set(pairs.flatMap((p) => [p, p.split("-").reverse().join("-")]));
  // pieces by the point on the high seas where they meet
  const at = new Map<string, number[]>();
  const ends = ferries.map(({ geometry }, i) =>
    [geometry.coordinates[0], geometry.coordinates.at(-1)].flatMap((point) => {
      if (!point) return [];
      const country = countryAt(point);
      if (country) return [{ country }];
      const key = point.join();
      at.set(key, [...(at.get(key) ?? []), i]);
      return [{ key }];
    }),
  );
  const seen = new Set<number>();
  const out: number[] = [];
  for (const first of ferries.keys()) {
    if (seen.has(first)) continue;
    seen.add(first);
    const line = [first];
    const countries = new Set<string>();
    for (const i of line)
      for (const end of ends[i] ?? []) {
        if ("country" in end) countries.add(end.country);
        else
          for (const next of at.get(end.key) ?? [])
            if (!seen.has(next)) {
              seen.add(next);
              line.push(next);
            }
      }
    const all = [...countries];
    if (all.some((a) => all.some((b) => closed.has(`${a}-${b}`))))
      out.push(...line.map((i) => (ferries[i] as Ferry).properties["@id"]));
  }
  return [...new Set(out)].sort((a, b) => a - b); // (both countries' extracts have most of them)
}

if (import.meta.main) {
  const pairs = process.argv.slice(2);
  if (!pairs.length || !pairs.every((p) => /^[a-z]{2}-[a-z]{2}$/.test(p)))
    throw new Error("usage: closed-ferries.ts <cc-cc> … < ferries.geojsonl");
  const lines = (await text(process.stdin)).split("\n").filter(Boolean);
  for (const id of closedFerries(
    lines.map((l) => JSON.parse(l)),
    pairs,
  ))
    console.log(`w${id}`);
}
