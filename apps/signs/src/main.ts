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
import { listFile, OSM, panoramax } from "./sources.ts";

/**
 * Lists the roads whose speed limit is probably wrong or missing on the map:
 *   node src/main.ts photos.jsonl findings.geojson --dump 2026-12-20
 *     [--valhalla http://localhost:8002] [--osm https://api.openstreetmap.org]
 * `--dump`: the day of the photo data, for the credits.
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

/** The web app's card shows a sign about this high (pixels of a sharp screen). More don't help. */
const SHOWN_PX = 120;
/** From this width on (of those) one can read a panel below the sign. */
const READABLE_PX = 48;
const EVIDENCE = 3;

/**
 * How wide a photo shows the sign on the card. From the side it is as high as from the front, but
 * narrow, and so is the text of a panel below it.
 */
function widthShown({ sighting: { box } }: PlacedSign["seen"][number]): number {
  const [width, height] = [box[2] - box[0], box[3] - box[1]];
  return width * Math.min(1, SHOWN_PX / height);
}

/**
 * The photos a person should look at. First the one that shows the sign widest, of the newest day on
 * which it can be read (the nearest photo may be ten years old), then the nearest.
 */
export function evidence(seen: PlacedSign["seen"]): PlacedSign["seen"] {
  const day = ({ sighting }: PlacedSign["seen"][number]) => sighting.takenAt.slice(0, 10);
  const widest = seen.toSorted((a, b) => widthShown(b) - widthShown(a));
  const readable = widest.filter((s) => widthShown(s) >= READABLE_PX);
  const [best = widest[0]] = readable.sort((a, b) => day(b).localeCompare(day(a)));
  if (!best) return [];
  return [best, ...seen.filter((s) => s !== best)].slice(0, EVIDENCE);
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
      road: f.line,
      code: sign.code,
      facing: sign.facing,
      photos: sign.photos,
      runs: sign.runs,
      first: sign.firstSeen.slice(0, 10),
      last: sign.lastSeen.slice(0, 10),
      ...(edited ? { edited } : {}),
      // what a person looks at, and where in it the sign is
      evidence: evidence(sign.seen).map((s) => ({
        collection: s.sighting.run,
        picture: s.sighting.photo,
        box: s.sighting.box,
        size: s.sighting.size,
        taken: s.sighting.takenAt.slice(0, 10),
        credit: s.sighting.credit,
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
      dump: { type: "string", default: "" },
    },
  });
  const [input, output] = positionals;
  if (!input || !output || !/^\d{4}-\d\d-\d\d$/.test(values.dump)) {
    throw new Error("usage: main.ts photos.jsonl findings.geojson --dump <day of the dump>");
  }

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
  // sorted, here and below: the same photos give the same list, in whatever order they came
  for (const key of [...cells.keys()].sort()) {
    const seen = (cells.get(key) ?? []).sort((a, b) =>
      a.photo < b.photo ? -1 : a.photo > b.photo ? 1 : a.box[0] - b.box[0],
    );
    signs.push(
      ...placeSigns(seen).filter(
        ({ lngLat: [x, y] }) => key === `${Math.floor(x / CELL_DEG)} ${Math.floor(y / CELL_DEG)}`,
      ),
    );
    cells.set(key, []);
  }

  const find = valhallaRoads(values.valhalla);
  const outcomes = new Map<Outcome, number>();
  const found: Array<Finding | undefined> = signs.map(() => undefined);
  const queue = signs.entries();
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (const [i, sign] of queue) {
        const verdict = await checkSign(sign, find);
        if (!verdict) continue;
        outcomes.set(verdict.outcome, (outcomes.get(verdict.outcome) ?? 0) + 1);
        found[i] = verdict.finding;
      }
    }),
  );

  const roads = onePerRoad(found.filter((f) => f !== undefined));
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
    `${JSON.stringify(
      listFile(
        list.map((f) => feature(f, editedSince(f, ways.get(f.wayId)))),
        [panoramax(values.dump), OSM],
        [...new Set(list.flatMap((f) => f.sign.seen.map((s) => s.sighting.credit)))].sort(),
      ),
    )}\n`,
  );
  console.log(`${photos} photos with signs, ${signs.length} speed signs placed`);
  for (const [outcome, n] of [...outcomes].sort((a, b) => b[1] - a[1]))
    console.log(`${n}\t${outcome}`);
  console.log(`${roads.length} limits differ from the router's map; in OpenStreetMap today:`);
  for (const [now, n] of standings) console.log(`${n}\t${now}`);
  console.log(
    `${list.length} findings on ${new Set(list.map((f) => f.wayId)).size} roads -> ${output}`,
  );
}

if (import.meta.main) await main();
