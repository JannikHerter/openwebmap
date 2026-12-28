import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { compareSign, type Finding, type Outcome } from "./compare.ts";
import { flandersSigns, type RegisterSign } from "./flanders.ts";
import { editedSince, osmWays, type Standing, standing } from "./osm.ts";
import { valhallaRoads } from "./roads.ts";
import { FLANDERS, listFile, OSM } from "./sources.ts";

/**
 * Lists the roads where a sign put up in one year says another limit than the map:
 *   node src/register.ts 2026 findings.geojson [--valhalla http://localhost:8002]
 *     [--osm https://api.openstreetmap.org]
 * Flanders only so far. Like main.ts it only writes the list; a person decides.
 */

const PARALLEL = 4;

export function feature(f: Finding<RegisterSign>, edited?: string) {
  return {
    type: "Feature" as const,
    geometry: { type: "Point" as const, coordinates: f.sign.lngLat.map((v) => +v.toFixed(6)) },
    properties: {
      way: f.wayId,
      ...(f.names[0] ? { name: f.names[0] } : {}),
      map: f.mapKph ?? null,
      sign: f.signKph,
      zone: f.zone,
      road: f.line,
      code: f.sign.code,
      facing: Math.round(f.sign.facing),
      last: f.sign.lastSeen.slice(0, 10),
      ...(edited ? { edited } : {}),
      register: f.sign.id,
    },
  };
}

/** The newest sign per road. Two new signs with different limits on one road: it changes there. */
export function newestPerRoad(findings: Finding<RegisterSign>[]): Finding<RegisterSign>[] {
  const best = new Map<number, Finding<RegisterSign>>();
  for (const f of findings) {
    const other = best.get(f.wayId);
    if (!other || f.sign.lastSeen > other.sign.lastSeen) best.set(f.wayId, f);
  }
  return [...best.values()].sort(
    (a, b) => b.sign.lastSeen.localeCompare(a.sign.lastSeen) || a.wayId - b.wayId,
  );
}

function tally<K>(counts: Map<K, number>, key: K) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      valhalla: { type: "string", default: "http://localhost:8002" },
      osm: { type: "string", default: "https://api.openstreetmap.org" },
    },
  });
  const [year, output] = positionals;
  if (!/^20\d\d$/.test(year ?? "") || !output) {
    throw new Error("usage: register.ts <year> findings.geojson");
  }
  const signs = await flandersSigns(Number(year));
  const find = valhallaRoads(values.valhalla);
  const outcomes = new Map<Outcome, number>();
  // in the signs' order, whichever answer comes first: the same register gives the same list
  const found: Array<Finding<RegisterSign> | undefined> = signs.map(() => undefined);
  const queue = signs.entries();
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (const [i, sign] of queue) {
        const { outcome, finding } = await compareSign(sign, sign.limit, [], find);
        tally(outcomes, outcome);
        found[i] = finding;
      }
    }),
  );
  const roads = newestPerRoad(found.filter((f) => f !== undefined));
  const ways = await osmWays(
    roads.map((f) => f.wayId),
    values.osm,
  );
  const standings = new Map<Standing, number>();
  const list = roads.filter((f) => {
    const now = standing(f, ways.get(f.wayId));
    tally(standings, now);
    return now === "open";
  });
  await writeFile(
    output,
    `${JSON.stringify(
      listFile(
        list.map((f) => feature(f, editedSince(f, ways.get(f.wayId)))),
        [`${FLANDERS}, ${year}`, OSM],
      ),
    )}\n`,
  );
  console.log(`${signs.length} speed signs put up in ${year}`);
  for (const [outcome, n] of outcomes) console.log(`${n}\t${outcome}`);
  console.log(`${roads.length} roads differ from the router's map; in OpenStreetMap today:`);
  for (const [now, n] of standings) console.log(`${n}\t${now}`);
  console.log(`${list.length} roads to look at -> ${output}`);
}

if (import.meta.main) await main();
