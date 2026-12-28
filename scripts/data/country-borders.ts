/**
 * Writes the borders of all European countries for `countryAt` (packages/shared/src/countries.ts
 * and its Android port), from the complete OSM relations of regions.sh's table:
 *
 *   node scripts/data/country-borders.ts [overpass.json]
 *
 * Without a file it asks Overpass once (~75 MB; `OVERPASS` names another server). Rerun when the
 * table or a border changes, not for a country we begin to serve: they are all in here.
 *
 * A border is stored once for both its sides: the lines between the points where the countries
 * at it change (`arcs`), and per country which of them surround it. So neighbours neither overlap
 * nor leave a gap. Lines on land are simplified to ~330 m, those at sea (12 nautical miles off
 * the coast) to ~2 km, and rounded to 0.001°. Tiny countries keep more.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "../../packages/shared/src/index.ts";
import { encodePolyline, simplifyLine } from "../../packages/shared/src/polyline.ts";
import { countryTable } from "./offline-areas.ts";

const LAND_M = 330;
const SEA_M = 2000;
/** A line this small (Monaco, an exclave) is kept to ~30 m, at 0.00001°. */
const SMALL_DEG = 0.1;
/** Exclaves smaller than this (Baarle's gardens) go: ~400 m across. */
const DROP_DEG = 0.004;
/** The most a string constant of the JVM may hold is 65,535 bytes. */
const LINES_MAX = 60_000;

export type Way = {
  type: "way";
  id: number;
  nodes: number[];
  geometry: { lat: number; lon: number }[];
  tags?: Record<string, string>;
};
export type Relation = {
  type: "relation";
  id: number;
  tags: Record<string, string>;
  members: { type: string; ref: number; role: string }[];
};
export interface Borders {
  /** Encoded lines, separated by spaces; a leading "5" says precision 5 instead of 3. */
  arcs: string[];
  /** Per country the numbers of its arcs. */
  countries: Record<string, number[]>;
}

export interface Arc {
  owners: string[];
  sea: boolean;
  points: Position[];
  /** The OSM nodes it begins and ends at. */
  from: number;
  to: number;
}

/** The ways joined to lines, each as long as the same countries are on it. */
export function borderArcs(elements: (Way | Relation)[]): Arc[] {
  const ways = new Map<number, Way>();
  for (const e of elements) if (e.type === "way") ways.set(e.id, e);
  const owners = new Map<Way, Set<string>>();
  for (const e of elements) {
    if (e.type !== "relation") continue;
    const code = e.tags["ISO3166-1"]?.toLowerCase();
    if (!code) throw new Error(`relation ${e.id} has no ISO code`);
    for (const m of e.members) {
      const way = m.type === "way" ? ways.get(m.ref) : undefined;
      // (overseas parts are outside the query's box)
      if (way) owners.set(way, (owners.get(way) ?? new Set()).add(code));
    }
  }
  return joinWays(owners);
}

/** Ways joined to lines, each as long as the same areas are on it. */
export function joinWays(owners: Map<Way, Set<string>>): Arc[] {
  const groups = new Map<string, Way[]>();
  for (const [way, codes] of owners) {
    const key = `${[...codes].sort().join()}|${way.tags?.maritime === "yes"}`;
    const group = groups.get(key);
    if (group) group.push(way);
    else groups.set(key, [way]);
  }
  const arcs: Arc[] = [];
  for (const [key, group] of groups) {
    const [codes = "", sea] = key.split("|");
    const at = new Map<number, Way[]>();
    const ends = (w: Way) => [w.nodes[0] as number, w.nodes.at(-1) as number] as const;
    for (const way of group)
      for (const node of ends(way)) {
        const list = at.get(node);
        if (list) list.push(way);
        else at.set(node, [way]);
      }
    const used = new Set<Way>();
    const walk = (first: Way, start: number) => {
      const points: Position[] = [];
      let node = start;
      let way: Way | undefined = first;
      while (way && !used.has(way)) {
        used.add(way);
        const [from, to] = ends(way);
        const line = way.geometry.map(({ lon, lat }): Position => [lon, lat]);
        if (from !== node) line.reverse();
        points.push(...(points.length ? line.slice(1) : line));
        node = from === node ? to : from;
        const here: Way[] = at.get(node) ?? [];
        way = here.length === 2 ? here.find((w) => !used.has(w)) : undefined;
      }
      arcs.push({ owners: codes.split(","), sea: sea === "true", points, from: start, to: node });
    };
    // from the ends and junctions first, then what is left: closed lines
    for (const [node, here] of at)
      if (here.length !== 2) for (const way of here) if (!used.has(way)) walk(way, node);
    for (const way of group) if (!used.has(way)) walk(way, ends(way)[0]);
  }
  return arcs;
}

function simplify({ sea, points }: Arc): string | undefined {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const min = (v: number[]) => v.reduce((a, b) => Math.min(a, b));
  const max = (v: number[]) => v.reduce((a, b) => Math.max(a, b));
  const size = Math.max(max(xs) - min(xs), max(ys) - min(ys));
  const [first, last] = [points[0] as Position, points.at(-1) as Position];
  const closed = first[0] === last[0] && first[1] === last[1];
  if (closed && size < DROP_DEG) return undefined;
  const small = size < SMALL_DEG;
  const tolerance = small ? 30 : sea ? SEA_M : LAND_M;
  // (a closed line has no direction to simplify along: from its middle, then)
  const half = Math.floor(points.length / 2);
  const line = closed
    ? [
        ...simplifyLine(points.slice(0, half + 1), tolerance),
        ...simplifyLine(points.slice(half), tolerance).slice(1),
      ]
    : simplifyLine(points, tolerance);
  if (!small) return encodePolyline(line, 3);
  // where it meets another line, both have to end at the same point
  const round = ([x, y]: Position): Position => [Number(x.toFixed(3)), Number(y.toFixed(3))];
  if (!closed) {
    line[0] = round(first);
    line[line.length - 1] = round(last);
  }
  return `5${encodePolyline(line, 5)}`;
}

export function packBorders(elements: (Way | Relation)[], order: string[]): Borders {
  const arcs: string[] = [];
  const countries: Record<string, number[]> = Object.fromEntries(order.map((c) => [c, []]));
  for (const arc of borderArcs(elements)) {
    const line = simplify(arc);
    if (!line) continue;
    for (const code of arc.owners) countries[code]?.push(arcs.length);
    arcs.push(line);
  }
  for (const code of order) if (!countries[code]?.length) throw new Error(`no border of ${code}`);
  return { arcs, countries };
}

/** Numbers of arcs as text: runs ("3-7"), separated by commas. */
const runs = (list: number[]) =>
  list
    .reduce<[number, number][]>((out, n) => {
      const last = out.at(-1);
      if (last && last[1] === n - 1) last[1] = n;
      else out.push([n, n]);
      return out;
    }, [])
    .map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`))
    .join(",");

const CREDIT = `// Generated by scripts/data/country-borders.ts. Do not edit.
// © OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright`;

/** The same data for the web app and services, and for the Android app. */
export function borderFiles({ arcs, countries }: Borders) {
  const lines: string[] = [];
  for (const arc of arcs) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + arc.length < LINES_MAX)
      lines[lines.length - 1] = `${last} ${arc}`;
    else lines.push(arc);
  }
  const list = Object.entries(countries);
  const text = (s: string) => JSON.stringify(s);
  const ts = `${CREDIT}
/** Lines (countries.ts), each in \`encodePolyline\`'s format. */
export const BORDER_LINES = [
${lines.map((l) => `  ${text(l)},\n`).join("")}];
/** Per country the numbers of the lines around it. */
export const BORDERS: Readonly<Record<string, string>> = {
${list.map(([code, own]) => `  ${code}: ${text(runs(own))},\n`).join("")}};
`;
  const kt = `${CREDIT}
package org.openwebmap.app.core.geo

internal val BORDER_LINES = arrayOf(
${lines.map((l) => `    ${text(l)},\n`).join("")})
internal val BORDERS = arrayOf(
${list.map(([code, own]) => `    "${code}" to ${text(runs(own))},\n`).join("")})
`;
  return { ts, kt };
}

async function overpass(): Promise<string> {
  const ids = countryTable()
    .map((c) => c.relation)
    .join();
  const query = `[out:json][timeout:900][maxsize:1073741824];
rel(id:${ids})->.r;.r out body;way(r.r)(27,-32,82,47);out geom;`;
  const res = await fetch(process.env.OVERPASS ?? "https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: { "User-Agent": "OpenWebMap data pipeline" },
    body: new URLSearchParams({ data: query }),
  });
  if (!res.ok) throw new Error(`Overpass: HTTP ${res.status}, try again later`);
  return res.text();
}

if (import.meta.main) {
  const file = process.argv[2];
  const answer = JSON.parse(file ? readFileSync(file, "utf8") : await overpass()) as {
    remark?: string;
    elements: (Way | Relation)[];
  };
  if (answer.remark) throw new Error(`Overpass: ${answer.remark}`);
  const borders = packBorders(
    answer.elements,
    countryTable().map((c) => c.code),
  );
  const { ts, kt } = borderFiles(borders);
  const root = join(import.meta.dirname, "../..");
  writeFileSync(join(root, "packages/shared/src/borders.ts"), ts);
  writeFileSync(
    join(root, "apps/android/app/src/main/java/org/openwebmap/app/core/geo/Borders.kt"),
    kt,
  );
  console.log(`${borders.arcs.length} lines, ${ts.length} bytes`);
}
