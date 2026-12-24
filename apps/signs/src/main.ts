import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { checkSign, type Finding, type Outcome } from "./compare.ts";
import { speedSign } from "./limits.ts";
import { editedSince, osmWays, type Standing, standing } from "./osm.ts";
import { type DumpRow, photoFromDump } from "./panoramax.ts";
import { type PlacedSign, placeSigns } from "./place.ts";
import { valhallaRoads } from "./roads.ts";
import { type Sighting, sightings } from "./sightings.ts";

/**
 * Lists the roads whose speed limit is probably wrong or missing on the map:
 *   node src/main.ts photos.jsonl findings.geojson [--valhalla http://localhost:8002]
 *     [--osm https://api.openstreetmap.org]
 * It only writes the list. A person looks at the photo and decides (docs/data-sources/street-signs.md).
 */

/** Signs are placed cell by cell, with the photos around it that may see into it. */
const CELL_DEG = 0.02;
const MARGIN_DEG = 0.001;
const PARALLEL = 4;

export function cellsOf([lng, lat]: readonly [number, number]): string[] {
  const keys = new Set<string>();
  for (const x of [lng - MARGIN_DEG, lng, lng + MARGIN_DEG]) {
    for (const y of [lat - MARGIN_DEG, lat, lat + MARGIN_DEG]) {
      keys.add(`${Math.floor(x / CELL_DEG)} ${Math.floor(y / CELL_DEG)}`);
    }
  }
  return [...keys];
}

export function feature(f: Finding, edited?: string) {
  const { sign } = f;
  return {
    type: "Feature" as const,
    geometry: { type: "Point" as const, coordinates: sign.lngLat.map((v) => +v.toFixed(6)) },
    properties: {
      way: f.wayId,
      ...(f.names[0] ? { name: f.names[0] } : {}),
      map: f.mapKph ?? null,
      sign: f.signKph,
      zone: f.zone,
      code: sign.code,
      facing: sign.facing,
      photos: sign.photos,
      runs: sign.runs,
      first: sign.firstSeen.slice(0, 10),
      last: sign.lastSeen.slice(0, 10),
      ...(edited ? { edited } : {}),
      // what a person looks at: the nearest photos, and where in them the sign is
      evidence: sign.seen.slice(0, 3).map((s) => ({
        collection: s.sighting.run,
        picture: s.sighting.photo,
        box: s.sighting.box,
        size: s.sighting.size,
        distance: Math.round(s.distanceM),
      })),
    },
  };
}

/** One finding per road and value: the sign most photos show. */
export function onePerRoad(findings: Finding[]): Finding[] {
  const best = new Map<string, Finding>();
  for (const f of findings) {
    const key = `${f.wayId} ${f.signKph}`;
    const other = best.get(key);
    if (!other || f.sign.photos > other.sign.photos) best.set(key, f);
  }
  return [...best.values()].sort((a, b) => b.sign.photos - a.sign.photos || a.wayId - b.wayId);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      valhalla: { type: "string", default: "http://localhost:8002" },
      osm: { type: "string", default: "https://api.openstreetmap.org" },
    },
  });
  const [input, output] = positionals;
  if (!input || !output) throw new Error("usage: main.ts photos.jsonl findings.geojson");

  const cells = new Map<string, Sighting[]>();
  let photos = 0;
  for await (const line of createInterface({ input: createReadStream(input) })) {
    if (!line.trim()) continue;
    const photo = photoFromDump(JSON.parse(line) as DumpRow);
    if (!photo) continue;
    photos++;
    const seen = sightings(photo).filter((s) => speedSign(s.code));
    if (!seen.length) continue;
    for (const key of cellsOf(photo.lngLat)) {
      const cell = cells.get(key);
      if (cell) cell.push(...seen);
      else cells.set(key, seen.slice());
    }
  }

  const signs: PlacedSign[] = [];
  for (const [key, seen] of cells) {
    signs.push(
      ...placeSigns(seen).filter(
        ({ lngLat: [x, y] }) => key === `${Math.floor(x / CELL_DEG)} ${Math.floor(y / CELL_DEG)}`,
      ),
    );
    cells.set(key, []);
  }

  const find = valhallaRoads(values.valhalla);
  const outcomes = new Map<Outcome, number>();
  const findings: Finding[] = [];
  const queue = signs.values();
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (const sign of queue) {
        const verdict = await checkSign(sign, find);
        if (!verdict) continue;
        outcomes.set(verdict.outcome, (outcomes.get(verdict.outcome) ?? 0) + 1);
        if (verdict.finding) findings.push(verdict.finding);
      }
    }),
  );

  const roads = onePerRoad(findings);
  const ways = await osmWays(
    roads.map((f) => f.wayId),
    values.osm,
  );
  const standings = new Map<Standing, number>();
  const list = roads.filter((f) => {
    const now = standing(f, ways.get(f.wayId));
    standings.set(now, (standings.get(now) ?? 0) + 1);
    return now === "open";
  });
  await writeFile(
    output,
    `${JSON.stringify({ type: "FeatureCollection", features: list.map((f) => feature(f, editedSince(f, ways.get(f.wayId)))) })}\n`,
  );
  console.log(`${photos} photos with signs, ${signs.length} speed signs placed`);
  for (const [outcome, n] of [...outcomes].sort((a, b) => b[1] - a[1]))
    console.log(`${n}\t${outcome}`);
  console.log(`${roads.length} roads differ from the router's map; in OpenStreetMap today:`);
  for (const [now, n] of standings) console.log(`${n}\t${now}`);
  console.log(`${list.length} roads to look at -> ${output}`);
}

if (import.meta.main) await main();
