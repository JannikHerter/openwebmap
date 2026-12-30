#!/usr/bin/env node
/**
 * The roads and ferries over a line that no route may cross, for download.sh, which leaves them
 * out of the routing graph (CLOSED_AREAS and CLOSED_BORDERS in regions.sh).
 *
 *   node scripts/data/closed-lines.ts ge:2 am-az:3 < <country>.opl   # → "way 123", "country tr" …
 *
 * - `ge:2`: Georgia has two areas that OSM calls a partially recognized state
 *   (`status=partially_recognized_state` on the boundary relation). Nothing crosses their outlines.
 * - `am-az:3`: nothing crosses the border from Armenia to Azerbaijan, which has three enclaves in
 *   Armenia, nor the lines around those.
 * - `am-az:3:trunk:1`: the same, but roads of this class and above still run through the enclaves
 *   (not over the border around the country). One of the three has such a road.
 *
 * The numbers are what OSM had when somebody last looked. Any other, or an outline with a gap, is an
 * error: an edit in OSM must not open a line, or close another one, without anybody noticing.
 * What the last number can't see: another road of the open class through the same enclave, or an open
 * road that lost its class at one end. So ask for a route through it after a build.
 *
 * Only the ways go that have nodes on both sides, or cut a corner of the line. After that no node
 * connects the two sides, so there is no path over the line. The roads inside a closed area stay in
 * the graph on purpose: a stop there is put on one of them, and the router says "no path". Without
 * them it would be put on the nearest road outside, and the apps would show a route that ends there.
 * That still happens in the small enclaves, whose few roads the router skips as an island: the apps
 * know their outlines (closed-areas.ts).
 *
 * The input is OPL, the country relations and the areas with all their members, and the roads and
 * ferries with their nodes. `country` lines name the countries whose extracts may have the ways too.
 */
import { countryAt } from "../../packages/shared/src/countries.ts";
import type { Position } from "../../packages/shared/src/index.ts";

const CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary"];
/** What the router may take as a way (download.sh gives us these). */
const ROAD =
  /(?:^|,)(?:highway|route|ferry|public_transport)=|(?:^|,)(?:man_made=pier|railway=platform)(?:,|$)/;
const AREA_STATUS = "partially_recognized_state";

export interface Osm {
  nodes: Map<number, Position>;
  ways: Map<number, number[]>;
  /** The ways one can travel on (the others are outlines), with their `highway` tag. */
  roads: Map<number, string>;
  relations: { id: number; tags: Map<string, string>; ways: number[] }[];
}

const decode = (s: string) =>
  s.replace(/%([0-9a-f]+)%/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)));

/** osmium's OPL: an object a line, its fields by their first letter. */
export async function readOpl(chunks: AsyncIterable<string> | Iterable<string>): Promise<Osm> {
  const osm: Osm = { nodes: new Map(), ways: new Map(), roads: new Map(), relations: [] };
  const read = (line: string) => {
    const id = Number.parseInt(line.slice(1), 10);
    const field = (letter: string) => {
      const at = line.indexOf(` ${letter}`);
      if (at < 0) return "";
      const end = line.indexOf(" ", at + 2);
      return line.slice(at + 2, end < 0 ? undefined : end);
    };
    if (line[0] === "n") osm.nodes.set(id, [Number(field("x")), Number(field("y"))]);
    else if (line[0] === "w") {
      const tags = field("T");
      if (ROAD.test(tags)) osm.roads.set(id, /(?:^|,)highway=([^,]*)/.exec(tags)?.[1] ?? "");
      osm.ways.set(
        id,
        field("N")
          .split(",")
          .filter(Boolean)
          .map((n) => Number.parseInt(n.slice(1), 10)),
      );
    } else if (line[0] === "r")
      osm.relations.push({
        id,
        tags: new Map(
          field("T")
            .split(",")
            .map((t) => t.split("=").map(decode) as [string, string]),
        ),
        ways: field("M")
          .split(",")
          .filter((m) => /^w\d+@(outer|inner)?$/.test(m))
          .map((m) => Number.parseInt(m.slice(1), 10)),
      });
  };
  // (whole chunks: node:readline takes much longer for millions of lines)
  let rest = "";
  for await (const chunk of chunks) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) read(line);
  }
  if (rest) read(rest);
  return osm;
}

interface Ring {
  nodes: number[];
  /** The way each piece of it is from: `ways[i]` leads from `nodes[i]` to the next one. */
  ways: number[];
}

/** The boundary's ways joined to closed rings. */
function rings(name: string, members: number[], osm: Osm): Ring[] {
  const at = new Map<number, number[]>();
  for (const id of members) {
    const nodes = osm.ways.get(id);
    if (!nodes) throw new Error(`the outline of ${name} has a gap: way ${id} is missing`);
    for (const n of new Set([nodes[0], nodes.at(-1)]) as Set<number>)
      at.set(n, [...(at.get(n) ?? []), id]);
  }
  const left = new Set(members);
  const out: Ring[] = [];
  for (const first of members) {
    if (!left.delete(first)) continue;
    const nodes = [...(osm.ways.get(first) as number[])];
    const ways = nodes.slice(1).map(() => first);
    while (nodes[0] !== nodes.at(-1)) {
      const end = nodes.at(-1) as number;
      const next = at.get(end)?.find((id) => left.has(id));
      if (next === undefined) throw new Error(`the outline of ${name} has a gap at node ${end}`);
      left.delete(next);
      const more = osm.ways.get(next) as number[];
      const on = more[0] === end ? more : more.toReversed();
      nodes.push(...on.slice(1));
      ways.push(...on.slice(1).map(() => next));
    }
    out.push({ nodes, ways });
  }
  return out;
}

interface Edge {
  a: Position;
  b: Position;
  way: number;
}

/** Bands of latitude, so that a point is only compared with the lines beside it. */
const BANDS_PER_DEGREE = 1000;

class Outline {
  readonly edges: Edge[] = [];
  private readonly box = [180, 90, -180, -90] as [number, number, number, number];
  private readonly bands = new Map<number, Edge[]>();

  constructor(outline: Ring[], osm: Osm, name: string) {
    for (const { nodes, ways } of outline)
      ways.forEach((way, i) => {
        const [a, b] = [osm.nodes.get(nodes[i] as number), osm.nodes.get(nodes[i + 1] as number)];
        if (!a || !b) throw new Error(`the outline of ${name} has a gap: a node of way ${way}`);
        const edge = { a, b, way };
        this.edges.push(edge);
        const box = this.box;
        box[0] = Math.min(box[0], a[0]);
        box[1] = Math.min(box[1], a[1]);
        box[2] = Math.max(box[2], a[0]);
        box[3] = Math.max(box[3], a[1]);
        const [from, to] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])].map((y) =>
          Math.floor(y * BANDS_PER_DEGREE),
        ) as [number, number];
        for (let band = from; band <= to; band++) {
          const list = this.bands.get(band);
          if (list) list.push(edge);
          else this.bands.set(band, [edge]);
        }
      });
  }

  /** A node on the line itself is on one side of it, for every way that has it the same one. */
  has([x, y]: Position): boolean {
    const [west, south, east, north] = this.box;
    if (x < west || x > east || y < south || y > north) return false;
    let inside = false;
    for (const { a, b } of this.bands.get(Math.floor(y * BANDS_PER_DEGREE)) ?? [])
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    return inside;
  }

  /** The boundary ways that a stretch from p to q crosses, or also those it only touches. */
  over(p: Position, q: Position, touching: boolean): number[] {
    const [west, south, east, north] = this.box;
    if (Math.max(p[0], q[0]) < west || Math.min(p[0], q[0]) > east) return [];
    const from = Math.max(south, Math.min(p[1], q[1]));
    const to = Math.min(north, Math.max(p[1], q[1]));
    const found = new Set<number>();
    for (let band = Math.floor(from * BANDS_PER_DEGREE); band <= to * BANDS_PER_DEGREE; band++)
      for (const { a, b, way } of this.bands.get(band) ?? []) {
        const [ends, line] = [side(a, b, p) * side(a, b, q), side(p, q, a) * side(p, q, b)];
        if (touching ? ends <= 0 && line <= 0 : ends < 0 && line < 0) found.add(way);
      }
    return [...found];
  }

  /**
   * The same for a stretch with both ends on one side that crosses no edge: its ends can be nodes of
   * the line itself, with the land on the other side between them. Not for one along the line.
   */
  through(p: Position, q: Position): number[] {
    const middle: Position = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    if (this.has(middle) === this.has(p)) return [];
    const near = this.bands.get(Math.floor(middle[1] * BANDS_PER_DEGREE)) ?? [];
    if (near.some(({ a, b }) => offLine(a, b, middle) < ON_LINE)) return [];
    return this.over(p, q, true);
  }
}

/** On which side of the line from a to b a point is: 1, -1, or 0 on it. */
const side = (a: Position, b: Position, p: Position) =>
  Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));

/** Degrees, about a centimetre: OSM's coordinates are no finer. */
const ON_LINE = 1e-7;

/** How far a point is from the stretch from a to b, in degrees. */
function offLine(a: Position, b: Position, p: Position): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
  const on = Math.min(1, Math.max(0, t));
  return Math.hypot(p[0] - a[0] - on * dx, p[1] - a[1] - on * dy);
}

const contains = (outer: Ring, inner: Ring, osm: Osm, name: string) =>
  outer !== inner &&
  new Outline([outer], osm, name).has(osm.nodes.get(inner.nodes[0] as number) as Position);

export interface Closed {
  ways: number[];
  countries: string[];
  /** For the log: what was closed, with how many ways. */
  report: string[];
}

export function closedLines(entries: string[], osm: Osm): Closed {
  const country = (code: string) => {
    const found = osm.relations.filter(
      (r) =>
        r.tags.get("admin_level") === "2" &&
        r.tags.get("boundary") === "administrative" &&
        r.tags.get("ISO3166-1")?.toLowerCase() === code,
    );
    if (found.length !== 1)
      throw new Error(`${found.length} country relations of "${code}" instead of one`);
    return found[0] as Osm["relations"][number];
  };
  const roads = [...osm.roads.keys()].map((id) => {
    const points: Position[] = [];
    for (const n of osm.ways.get(id) ?? []) {
      const p = osm.nodes.get(n);
      if (p) points.push(p);
    }
    return { id, points };
  });
  const ways = new Set<number>();
  const countries = new Set<string>();
  const report: string[] = [];

  /**
   * The ways with nodes on both sides of the outline, and those that only cut a corner of it, where
   * `closed` says so of the boundary way. Roads of the classes in `open` stay. Every line has some
   * over it: none means that the reading went wrong. Returns how many went, and how many stayed.
   */
  const cut = (
    line: string,
    outline: Outline,
    closed?: (way: number) => boolean,
    open: string[] = [],
  ) => {
    let [count, stayed] = [0, 0];
    for (const { id, points: at } of roads) {
      const sides = at.map((p) => outline.has(p));
      const crosses = at.some((q, i) => {
        const p = at[i - 1];
        if (!p) return false;
        // (from one side to the other over a node on the line: it touches the line there)
        const changes = sides[i] !== sides[i - 1];
        let over = outline.over(p, q, changes);
        if (!over.length && !changes) over = outline.through(p, q);
        return over.some((w) => closed?.(w) ?? true);
      });
      if (!crosses) continue;
      if (open.includes(osm.roads.get(id)?.replace(/_link$/, "") ?? "")) {
        stayed++;
        continue;
      }
      count++;
      ways.add(id);
      // a ferry is also in the extract of the country at its other end
      for (const p of at) {
        const there = countryAt(p);
        if (there) countries.add(there);
      }
    }
    if (!count && !stayed) throw new Error(`${line}: no roads or ferries over the line`);
    return { count, stayed };
  };

  for (const entry of entries) {
    const [, code = "", other, wanted, from, through] =
      /^([a-z]{2})(?:-([a-z]{2}))?:(\d+)(?::([a-z]+):(\d+))?$/.exec(entry) ?? [];
    if (!code || (from && (!other || !CLASSES.includes(from))))
      throw new Error(`"${entry}" is neither like "ge:2" nor like "am-az:3" or "am-az:3:trunk:1"`);
    const home = country(code);
    const around = rings(code, home.ways, osm);
    const homeWays = new Set(home.ways);
    // the neighbours' extracts have the roads across the border too
    countries.add(code);
    for (const r of osm.relations) {
      const iso = r.tags.get("ISO3166-1")?.toLowerCase();
      if (iso && r.ways.some((w) => homeWays.has(w))) countries.add(iso);
    }
    if (other) {
      const theirs = country(other).ways;
      const shared = new Set(theirs.filter((w) => homeWays.has(w)));
      if (!shared.size) throw new Error(`${entry}: the two countries have no border in OSM`);
      // The neighbour's outline goes on where the shared border ends. (The rest of it isn't in the
      // extract.) A border way that only its relation lost would open the road there
      const ends = (w: number) => {
        const nodes = osm.ways.get(w);
        return [nodes?.[0], nodes?.at(-1)];
      };
      const count = new Map<number | undefined, number>();
      for (const w of theirs) for (const end of ends(w)) count.set(end, (count.get(end) ?? 0) + 1);
      for (const w of shared)
        for (const end of ends(w))
          if ((count.get(end) ?? 0) < 2)
            throw new Error(`the outline of ${other} has a gap at node ${end}`);
      // enclaves: the neighbour's land inside the country, rings within another one that are
      // only the neighbour's border
      const enclaves = around.filter(
        (r) => r.ways.every((w) => shared.has(w)) && around.some((o) => contains(o, r, osm, code)),
      );
      if (enclaves.length !== Number(wanted))
        throw new Error(
          `${entry}: OSM has ${enclaves.length} enclaves of "${other}" in "${code}", not ${wanted}. ` +
            "Look at what changed, then at CLOSED_BORDERS in regions.sh",
        );
      const outline = new Outline(
        around.filter((r) => !enclaves.includes(r)),
        osm,
        code,
      );
      const over = cut(entry, outline, (w) => shared.has(w));
      const open = from ? CLASSES.slice(0, CLASSES.indexOf(from) + 1) : [];
      const into = enclaves.map((r, i) =>
        cut(`${entry}, enclave ${i + 1}`, new Outline([r], osm, code), undefined, open),
      );
      const passed = into.filter((i) => i.stayed).length;
      if (from && passed !== Number(through))
        throw new Error(
          `${entry}: in OSM a road of class ${from} or above runs over the line of ${passed} enclaves, not ` +
            `${through}. Look at what changed, then at CLOSED_BORDERS in regions.sh`,
        );
      const at = into.map((i) => `${i.count}${i.stayed ? ` (${i.stayed} stay open)` : ""}`);
      report.push(`${entry}: ${over.count} ways, and at the enclaves ${at.join(", ") || "none"}`);
      continue;
    }
    const land = new Outline(around, osm, code);
    const areas = osm.relations.filter((r) => {
      if (r.tags.get("status") !== AREA_STATUS || r.tags.get("boundary") !== "administrative")
        return false;
      // (a neighbour's may be in the extract as well)
      return r.ways.some((w) => insideMostly(land, w, osm));
    });
    if (areas.length !== Number(wanted))
      throw new Error(
        `${entry}: OSM has ${areas.length} areas with status=${AREA_STATUS} in "${code}", not ${wanted}. ` +
          "Look at what changed, then at CLOSED_AREAS in regions.sh",
      );
    for (const area of areas) {
      const name = area.tags.get("name:en") ?? area.tags.get("name") ?? `relation ${area.id}`;
      const { count } = cut(
        `${entry}, ${name}`,
        new Outline(rings(name, area.ways, osm), osm, name),
      );
      report.push(`${entry}: ${name}, ${count} ways`);
    }
  }
  return { ways: [...ways].sort((a, b) => a - b), countries: [...countries].sort(), report };
}

/** Whether a boundary way runs through the country instead of along its border. */
function insideMostly(land: Outline, way: number, osm: Osm): boolean {
  const known = (osm.ways.get(way) ?? [])
    .map((n) => osm.nodes.get(n))
    .filter((p) => p !== undefined);
  return known.length > 0 && known.filter((p) => land.has(p)).length > known.length * 0.9;
}

if (import.meta.main) {
  const entries = process.argv.slice(2);
  if (!entries.length) throw new Error("usage: closed-lines.ts <ge:2 | am-az:3> … < country.opl");
  const osm = await readOpl(process.stdin.setEncoding("utf8"));
  const { ways, countries, report } = closedLines(entries, osm);
  for (const line of report) console.error(`    ${line}`);
  for (const id of ways) console.log(`way ${id}`);
  for (const code of countries) console.log(`country ${code}`);
}
