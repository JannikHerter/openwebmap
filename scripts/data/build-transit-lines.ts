/**
 * The public transport layer's features (transit-lines.ts explains the bundling), from osmium's
 * OPL of the filtered extract. Used by build-transit-lines.sh:
 *
 *   node build-transit-lines.ts <relations.opl> <ways.opl> <nodes.opl> <lines.geojsonl> <stops.geojsonl>
 *
 * ways.opl needs the node locations on the ways (`-f opl,locations_on_ways=true`).
 */
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { lines as linesOf } from "./lines.ts";
import {
  bundleOffsets,
  chainCoords,
  chainDirections,
  compareLines,
  darkVariant,
  GROUP_OF,
  type Group,
  isPathRole,
  type Line,
  lineKey,
  lineOf,
  minZoomOf,
  ownColour,
  parseOplTags,
  planChains,
  refList,
  stopOf,
  textColourOn,
  type WayEnds,
  withSiblingColour,
} from "./transit-lines.ts";

/** OPL fields after the id: `Tk=v Mw1@,n2@stop` → { T: "k=v", M: "w1@,n2@stop" }. */
function fields(line: string): { id: number; f: Record<string, string> } {
  const parts = line.split(" ");
  const f: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i] as string;
    if (p) f[p[0] as string] = p.slice(1);
  }
  return { id: Number((parts[0] as string).slice(1)), f };
}

async function* lines(path: string) {
  for await (const line of linesOf(createReadStream(path))) if (line) yield line;
}

async function* relations(path: string) {
  for await (const line of lines(path)) {
    const { id, f } = fields(line);
    // Keep a tag substring (e.g. the name) from pinning a long list of members.
    const tags = parseOplTags(Buffer.from(f.T ?? "").toString());
    yield { id, tags, members: f.M ?? "" };
  }
}

// A master may come after its routes. Collect only masters and mapped colours in the first
// pass. With a colour on the master, ownColour already supplies it to every uncoloured route.
async function masters(path: string) {
  const masterOf = new Map<number, Record<string, string>>();
  const colours: [number, string][] = [];
  for await (const { id, tags, members } of relations(path)) {
    if (tags.type === "route_master") {
      for (const m of members.split(","))
        if (m.startsWith("r")) masterOf.set(Number(m.slice(1, m.indexOf("@"))), tags);
    } else if (tags.type === "route") {
      const colour = ownColour(tags, undefined);
      if (colour) colours.push([id, colour]);
    }
  }
  // Refs repeat from town to town. Only a shared master makes them one line.
  const coloured = new Map<Record<string, string>, Set<string>>();
  for (const [id, colour] of colours) {
    const master = masterOf.get(id);
    if (master) coloured.set(master, (coloured.get(master) ?? new Set()).add(colour));
  }
  return { masterOf, coloured };
}

async function indexLines(db: DatabaseSync, path: string) {
  const { masterOf, coloured } = await masters(path);
  const allLines: Line[] = [];
  const indexOf = new Map<string, number>();
  const add = db.prepare("INSERT INTO members VALUES (?, ?) ON CONFLICT DO NOTHING");
  for await (const { id, tags, members } of relations(path)) {
    if (tags.type !== "route") continue;
    const master = masterOf.get(id);
    const found = lineOf(tags, master);
    if (!found) continue;
    const line =
      ownColour(tags, master) || !master ? found : withSiblingColour(found, coloured.get(master));
    const key = lineKey(line);
    let index = indexOf.get(key);
    if (index === undefined) {
      index = allLines.length;
      allLines.push(line);
      indexOf.set(key, index);
    } else {
      // The same ref and colour in another town, or a separately named direction.
      const merged = allLines[index];
      if (merged && merged.name !== line.name) merged.name = "";
    }
    for (const m of members.split(",")) {
      if (!m.startsWith("w")) continue;
      const at = m.indexOf("@");
      if (isPathRole(m.slice(at + 1))) add.run(Number(m.slice(1, at)), index);
    }
  }
  const n = db.prepare("SELECT count(*) AS n FROM (SELECT way FROM members GROUP BY way)").get()?.n;
  console.error(allLines.length, "lines over", n, "ways");
  return allLines;
}

// An OSM way can carry several groups. Store its geometry only once. The set numbers are
// assigned on first encounter, so ORDER BY bundle, id reproduces the original Map traversal.
async function indexWays(db: DatabaseSync, path: string, allLines: Line[]) {
  const bundles: number[][] = [];
  const indexOf = new Map<string, number>();
  const find = db.prepare("SELECT line FROM members WHERE way = ? ORDER BY line");
  const save = db.prepare("INSERT INTO points VALUES (?, ?)");
  const add = db.prepare("INSERT INTO ways VALUES (?, ?, ?, ?, ?)");
  let id = 0;
  for await (const line of lines(path)) {
    const space = line.indexOf(" ");
    const on = find.all(Number(line.slice(1, space)));
    if (!on.length) continue;
    const nodes = line.slice(line.lastIndexOf(" N") + 2).split(",");
    const coords: number[] = [];
    let first = -1;
    let last = -1;
    for (const n of nodes) {
      const x = n.indexOf("x");
      const y = n.indexOf("y", x);
      if (x < 0 || y < 0 || y === x + 1) continue; // location missing (beyond the extract)
      const node = Number(n.slice(1, x));
      if (first < 0) first = node;
      last = node;
      coords.push(Number(n.slice(x + 1, y)), Number(n.slice(y + 1)));
    }
    if (coords.length < 4) continue;
    save.run(++id, new Float64Array(coords));
    const byGroup = new Map<Group, number[]>();
    for (const entry of on) {
      const i = entry.line as number;
      const g = GROUP_OF[(allLines[i] as Line).mode];
      const list = byGroup.get(g);
      if (list) list.push(i);
      else byGroup.set(g, [i]);
    }
    for (const [group, list] of byGroup) {
      const key = list.join(",");
      let bundle = indexOf.get(key);
      if (bundle === undefined) {
        bundle = bundles.length;
        bundles.push(list);
        indexOf.set(key, bundle);
      }
      add.run(group, bundle, id, first, last);
    }
  }
  return bundles;
}

// Only the endpoints of ways with one identical line set are needed at once.
function joinWays(db: DatabaseSync, group: Group) {
  const rows = db.prepare(
    "SELECT bundle, id, first, last FROM ways WHERE layer = ? ORDER BY bundle, id",
  );
  const save = db.prepare(
    "INSERT INTO chains (first, last, bundle, seed, path) VALUES (?, ?, ?, ?, ?)",
  );
  let count = 0;
  let bundle = -1;
  let ways: WayEnds[] = [];
  const flush = () => {
    for (const c of planChains(ways)) {
      save.run(c.from, c.to, bundle, c.seed, new Float64Array(c.path));
      count++;
    }
    ways = [];
  };
  for (const row of rows.iterate(group)) {
    if (row.bundle !== bundle) {
      if (ways.length) flush();
      bundle = row.bundle as number;
    }
    ways.push({ id: row.id as number, first: row.first as number, last: row.last as number });
  }
  flush();
  return count;
}

// Both types of BLOB are process-local doubles, with no change of precision before rounding.
function numbers(value: unknown) {
  if (!(value instanceof Uint8Array)) throw new Error("Missing transit geometry");
  return new Float64Array(value.buffer, value.byteOffset, value.byteLength / 8);
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
function geometry(coords: number[], reverse: boolean) {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < coords.length; i += 2)
    pts.push([round(coords[i] as number), round(coords[i + 1] as number)]);
  if (reverse) pts.reverse();
  return { type: "LineString", coordinates: pts };
}
function feature(geometry: object, properties: object, minzoom: number) {
  return `${JSON.stringify({ type: "Feature", tippecanoe: { minzoom }, geometry, properties })}\n`;
}

function* groupFeatures(
  db: DatabaseSync,
  group: Group,
  count: number,
  bundles: number[][],
  allLines: Line[],
) {
  const ends = new Float64Array(count * 2);
  const bundle = new Uint32Array(count);
  let i = 0;
  for (const row of db.prepare("SELECT first, last, bundle FROM chains ORDER BY id").iterate()) {
    ends[2 * i] = row.first as number;
    ends[2 * i + 1] = row.last as number;
    bundle[i++] = row.bundle as number;
  }
  const linesAt = (j: number) => bundles[bundle[j] as number] as number[];
  const reverse = chainDirections(ends, linesAt);
  const lookup = db.prepare("SELECT coords FROM points WHERE id = ?");
  const read = (id: number) => numbers(lookup.get(id)?.coords);
  i = 0;
  for (const row of db.prepare("SELECT seed, path FROM chains ORDER BY id").iterate()) {
    const coords = chainCoords(numbers(row.path), row.seed as number, read);
    const geom = geometry(coords, reverse[i] === 1);
    const ls = linesAt(i++).map((j) => allLines[j] as Line);
    if (group === "urban") {
      const sorted = [...ls].sort(compareLines);
      const offsets = bundleOffsets(sorted.length);
      for (const [k, l] of sorted.entries()) {
        const cd = darkVariant(l.colour);
        const tc = textColourOn(l.colour);
        const props = {
          g: group,
          m: l.mode,
          // without a ref no badge (a full name is too long for one); the popup names it
          ref: l.ref,
          c: l.colour,
          cd,
          tc,
          // the badge's text on the dark map, where the colour was lightened
          ...(textColourOn(cd) !== tc ? { tcd: textColourOn(cd) } : {}),
          o: offsets[k],
          n: sorted.length,
          name: l.name,
        };
        yield feature(geom, props, minZoomOf(l.mode, false));
      }
    } else {
      const longDistance = ls.some((l) => l.longDistance);
      const minzoom = Math.min(...ls.map((l) => minZoomOf(l.mode, l.longDistance)));
      const refs = refList(
        ls.map((l) => l.ref || (group === "ferry" ? l.name : "")),
        group === "bus" ? 6 : 5,
      );
      const props = {
        g: group,
        ...(group === "rail" ? { ld: longDistance ? 1 : 0 } : {}),
        ...(refs ? { refs } : {}),
        n: ls.length,
      };
      yield feature(geom, props, minzoom);
    }
  }
}

function* lineFeatures(db: DatabaseSync, bundles: number[][], allLines: Line[]) {
  const counts: Record<string, number> = {};
  for (const group of ["rail", "urban", "bus", "ferry"] as const) {
    const count = joinWays(db, group);
    counts[group] = count;
    yield* groupFeatures(db, group, count, bundles, allLines);
    db.exec("DELETE FROM chains");
  }
  console.error("chains", counts);
}

async function* stopFeatures(path: string) {
  let count = 0;
  for await (const line of lines(path)) {
    const { f } = fields(line);
    const stop = stopOf(parseOplTags(f.T ?? ""));
    if (!stop || !f.x || !f.y) continue;
    count++;
    yield feature(
      { type: "Point", coordinates: [round(Number(f.x)), round(Number(f.y))] },
      { kind: stop.kind, name: stop.name },
      stop.minzoom,
    );
  }
  console.error(count, "stops");
}

async function writeLines(
  db: DatabaseSync,
  relationsPath: string,
  waysPath: string,
  linesOut: string,
) {
  // A disposable, single-writer database. Use the primary keys for every ordered scan.
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA cache_size = -32768;
    BEGIN;
    CREATE TABLE members (way INTEGER, line INTEGER, PRIMARY KEY (way,line)) WITHOUT ROWID;
    CREATE TABLE points (id INTEGER PRIMARY KEY, coords BLOB);
    CREATE TABLE ways (layer TEXT, bundle INTEGER, id INTEGER, first INTEGER, last INTEGER,
                       PRIMARY KEY (layer,bundle,id)) WITHOUT ROWID;
    CREATE TABLE chains (id INTEGER PRIMARY KEY, first INTEGER, last INTEGER, bundle INTEGER,
                         seed INTEGER, path BLOB);
  `);
  const allLines = await indexLines(db, relationsPath);
  const bundles = await indexWays(db, waysPath, allLines);
  db.exec("DROP TABLE members");
  await pipeline(lineFeatures(db, bundles, allLines), createWriteStream(linesOut));
}

export async function buildTransitLines(
  relationsPath: string,
  waysPath: string,
  nodesPath: string,
  linesOut: string,
  stopsOut: string,
) {
  const dir = await mkdtemp(join(dirname(linesOut), ".transit-lines-"));
  try {
    const db = new DatabaseSync(join(dir, "work.sqlite"));
    try {
      await writeLines(db, relationsPath, waysPath, linesOut);
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await pipeline(stopFeatures(nodesPath), createWriteStream(stopsOut));
}

if (import.meta.main) {
  const [relationsPath, waysPath, nodesPath, linesOut, stopsOut] = process.argv.slice(2);
  if (!relationsPath || !waysPath || !nodesPath || !linesOut || !stopsOut) {
    console.error(
      "usage: build-transit-lines.ts <relations.opl> <ways.opl> <nodes.opl> <lines.geojsonl> <stops.geojsonl>",
    );
    process.exit(2);
  }
  await buildTransitLines(relationsPath, waysPath, nodesPath, linesOut, stopsOut);
}
