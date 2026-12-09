/**
 * The public transport layer's features (transit-lines.ts explains the bundling), from osmium's
 * OPL of the filtered extract. Used by build-transit-lines.sh:
 *
 *   node build-transit-lines.ts <relations.opl> <ways.opl> <nodes.opl> <lines.geojsonl> <stops.geojsonl>
 *
 * ways.opl needs the node locations on the ways (`-f opl,locations_on_ways=true`).
 */
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { createInterface } from "node:readline";
import {
  buildChains,
  bundleOffsets,
  type Chain,
  compareLines,
  darkVariant,
  GROUP_OF,
  type Group,
  isPathRole,
  type Line,
  lineKey,
  lineOf,
  minZoomOf,
  orientChains,
  ownColour,
  parseOplTags,
  refList,
  stopOf,
  textColourOn,
  type Way,
  withSiblingColour,
} from "./transit-lines.ts";

const [relationsPath, waysPath, nodesPath, linesOut, stopsOut] = process.argv.slice(2);
if (!relationsPath || !waysPath || !nodesPath || !linesOut || !stopsOut) {
  console.error(
    "usage: build-transit-lines.ts <relations.opl> <ways.opl> <nodes.opl> <lines.geojsonl> <stops.geojsonl>",
  );
  process.exit(2);
}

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
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity }))
    if (line) yield line;
}

// 1. relations: the lines, and which ways each runs over
const masterOf = new Map<number, Record<string, string>>();
const routes: Array<{ tags: Record<string, string>; members: string }> = [];
for await (const line of lines(relationsPath)) {
  const { id, f } = fields(line);
  const tags = parseOplTags(f.T ?? "");
  if (tags.type === "route_master") {
    for (const m of (f.M ?? "").split(","))
      if (m.startsWith("r")) masterOf.set(Number(m.slice(1, m.indexOf("@"))), tags);
  } else if (tags.type === "route") routes.push({ tags, members: `${id} ${f.M ?? ""}` });
}
// the colours mapped on the routes of each route_master (the same tags object for all of them;
// refs repeat from town to town, even within one network: only a master makes them one line)
const coloured = new Map<Record<string, string>, Set<string>>();
for (const { tags, members } of routes) {
  const master = masterOf.get(Number(members.split(" ")[0]));
  const colour = ownColour(tags, master);
  if (master && colour) coloured.set(master, (coloured.get(master) ?? new Set()).add(colour));
}
const allLines: Line[] = [];
const indexOf = new Map<string, number>();
const wayLines = new Map<number, number[]>();
for (const { tags, members } of routes) {
  const [rid, list = ""] = members.split(" ");
  const master = masterOf.get(Number(rid));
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
    // the same ref and colour in another town (tram 1 in Erfurt and Jena), or a direction
    // named on its own: the name of only one of them would be wrong for the others
    const merged = allLines[index];
    if (merged && merged.name !== line.name) merged.name = "";
  }
  for (const m of list.split(",")) {
    if (!m.startsWith("w")) continue;
    const at = m.indexOf("@");
    if (!isPathRole(m.slice(at + 1))) continue;
    const way = Number(m.slice(1, at));
    const on = wayLines.get(way);
    if (!on) wayLines.set(way, [index]);
    else if (!on.includes(index)) on.push(index);
  }
}
masterOf.clear();
routes.length = 0;
console.error(`${allLines.length} lines over ${wayLines.size} ways`);

// 2. ways: their points, split by group
const waysOf: Record<Group, Way[]> = { rail: [], urban: [], bus: [], ferry: [] };
for await (const line of lines(waysPath)) {
  const space = line.indexOf(" ");
  const on = wayLines.get(Number(line.slice(1, space)));
  if (!on) continue;
  const nodes = line.slice(line.lastIndexOf(" N") + 2).split(",");
  const coords: number[] = [];
  let first = -1;
  let last = -1;
  for (const n of nodes) {
    const x = n.indexOf("x");
    const y = n.indexOf("y", x);
    if (x < 0 || y < 0 || y === x + 1) continue; // location missing (beyond the extract)
    const id = Number(n.slice(1, x));
    if (first < 0) first = id;
    last = id;
    coords.push(Number(n.slice(x + 1, y)), Number(n.slice(y + 1)));
  }
  if (coords.length < 4) continue;
  const byGroup = new Map<Group, number[]>();
  for (const i of on) {
    const g = GROUP_OF[(allLines[i] as Line).mode];
    const list = byGroup.get(g);
    if (list) list.push(i);
    else byGroup.set(g, [i]);
  }
  for (const [g, list] of byGroup)
    waysOf[g].push({ first, last, coords, lines: list.sort((a, b) => a - b) });
}
wayLines.clear();

// 3. chains → features
const round = (n: number) => Math.round(n * 1e6) / 1e6;
function geometry(c: Chain) {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < c.coords.length; i += 2)
    pts.push([round(c.coords[i] as number), round(c.coords[i + 1] as number)]);
  return { type: "LineString", coordinates: pts };
}
function write(out: WriteStream, geometry: object, properties: object, minzoom: number) {
  return out.write(
    `${JSON.stringify({ type: "Feature", tippecanoe: { minzoom }, geometry, properties })}\n`,
  );
}

const out = createWriteStream(linesOut);
const counts: Record<string, number> = {};
for (const group of ["rail", "urban", "bus", "ferry"] as const) {
  const chains = buildChains(waysOf[group]);
  waysOf[group] = [];
  orientChains(chains);
  counts[group] = chains.length;
  for (const c of chains) {
    const ls = c.lines.map((i) => allLines[i] as Line);
    const geom = geometry(c);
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
        if (!write(out, geom, props, minZoomOf(l.mode, false)))
          await new Promise((r) => out.once("drain", r));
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
      if (!write(out, geom, props, minzoom)) await new Promise((r) => out.once("drain", r));
    }
  }
}
await new Promise((r) => out.end(r));
console.error("chains", counts);

// 4. stations and stops
const stops = createWriteStream(stopsOut);
let stopCount = 0;
for await (const line of lines(nodesPath)) {
  const { f } = fields(line);
  const stop = stopOf(parseOplTags(f.T ?? ""));
  if (!stop || !f.x || !f.y) continue;
  stopCount++;
  write(
    stops,
    { type: "Point", coordinates: [round(Number(f.x)), round(Number(f.y))] },
    { kind: stop.kind, name: stop.name },
    stop.minzoom,
  );
}
await new Promise((r) => stops.end(r));
console.error(`${stopCount} stops`);
