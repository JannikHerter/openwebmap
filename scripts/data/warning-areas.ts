/**
 * Writes the outlines for MeteoAlarm's warnings that name their area only by a code
 * (apps/places/src/weather/osm-areas.json), from OSM's administrative boundaries:
 *
 *   node scripts/data/warning-areas.ts [cisorp.csv overpass.json …]
 *
 * Without files it asks Overpass three times (~310 MB in all; `OVERPASS` names another server) and
 * the Czech statistical office once. Rerun when districts are merged or renamed, or for another
 * country: add it to `AREA_RULES` (osm-areas.ts) and `SOURCES` here.
 *
 * Never use EUMETNET's own outlines or its list of aliases, also not to compare: their terms
 * grant no use (docs/data-sources/weather.md#outlines-from-openstreetmap).
 *
 * A line between two areas is stored once, for both, so neighbours neither overlap nor leave a gap.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AREA_PRECISION,
  AREA_RULES,
  type AreaRule,
  type AreasFile,
  foldName,
} from "../../apps/places/src/weather/osm-areas.ts";
import type { Position } from "../../packages/shared/src/index.ts";
import { encodePolyline, simplifyLine } from "../../packages/shared/src/polyline.ts";
import { type Arc, joinWays, type Relation, type Way } from "./country-borders.ts";

/** How far a line may be off. */
const TOLERANCE_M = 200;
/** Small islands and towns keep more: a twentieth of their size, at least this. */
const SMALL_M = 50;
/** Islands and exclaves smaller than this go: ~400 m across. */
const DROP_DEG = 0.004;

type Tags = Record<string, string>;

interface Source {
  /** Overpass filters of its relations; `area` is a statement they need before. */
  area?: string;
  query: string[];
  /** Which relations of an answer are this country's. */
  match: (tags: Tags) => boolean;
  /** How many it has: with fewer, one is missing in OSM and its neighbours' borders are open. */
  count: number;
  /** For rules by code: the numbers an area has (`csu`: official Czech name → CISORP). */
  codes?: (tags: Tags, csu: Map<string, string>) => string[];
  /** Several areas have one number: they are its parts. */
  parts?: boolean;
  /** For rules by name: the languages of the names besides `name` and `name:en`. */
  languages?: string[];
}

const iso =
  (country: string, ...levels: string[]) =>
  (tags: Tags) =>
    Boolean(tags["ISO3166-2"]?.startsWith(`${country}-`)) &&
    levels.includes(tags.admin_level ?? "");
const byIso = (country: string, level: string) =>
  `[admin_level=${level}]["ISO3166-2"~"^${country}-"]`;

// The two groups observed in IPMA's CAP, by the regional government's list
// (Jornal Oficial I 61/2024). Only the islands, never the sea between them.
function azores(t: Tags): string | undefined {
  switch (t.name) {
    case "Ilha de São Miguel":
    case "Ilha de Santa Maria":
      return "EMMA_ID:PT003 acores grupo oriental";
    case "Ilha Terceira":
    case "Ilha Graciosa":
    case "Ilha de São Jorge":
    case "Ilha do Pico":
    case "Ilha do Faial":
      return "EMMA_ID:PT002 acores grupo central";
  }
  return undefined;
}

export const SOURCES: Record<string, Source> = {
  // (Brussels is a region, but no part of a province)
  be: {
    query: [byIso("BE", "6"), '["ISO3166-2"="BE-BRU"]'],
    match: (t) => iso("BE", "6")(t) || t["ISO3166-2"] === "BE-BRU",
    count: 11,
    languages: ["nl", "fr", "de"],
  },
  bg: {
    query: [byIso("BG", "4")],
    match: iso("BG", "4"),
    count: 28,
    codes: (t) => [t["ref:nuts:3"] ?? ""],
  },
  // The warnings name islands. A country's borders include territorial waters.
  cy: {
    query: ['[place=island]["name:en"="Cyprus"]'],
    match: (t) => t.place === "island" && t["name:en"] === "Cyprus",
    count: 1,
  },
  gr: {
    query: ['[place=island]["name:en"="Crete"]'],
    match: (t) => t.place === "island" && t["name:en"] === "Crete",
    count: 1,
    languages: ["el"],
  },
  cz: {
    query: [
      '["official_status"="cz:správní obvod obce s rozšířenou působností"]',
      '[admin_level=4]["ISO3166-2"="CZ-10"]',
    ],
    match: (t) =>
      t["ISO3166-2"] === "CZ-10" ||
      t.official_status === "cz:správní obvod obce s rozšířenou působností",
    count: 206,
    // (Prague isn't in a district: it is one itself. By name, as OSM's `ref:cobe` was wrong for
    // three of them on 2026-12-25: Krnov had Kroměříž's)
    codes: (t, csu) => [csu.get((t.name ?? "").replace(/^SO ORP /, "")) ?? ""],
  },
  // The regions, and the municipalities of the two in the north: there the service warns by
  // municipality ("Kuusamo, Kemi, Tornio, Rovaniemi …")
  fi: {
    area: 'area["ISO3166-2"~"^FI-1[04]$"][admin_level=4]->.north;',
    query: [byIso("FI", "4"), '(area.north)[admin_level=8]["name:fi"]'],
    match: (t) => iso("FI", "4")(t) || (t.admin_level === "8" && "name:fi" in t),
    count: 71,
    languages: ["fi", "sv"],
  },
  // NUTS 3 and not admin_level 6: there "Rhône" is without Lyon
  fr: {
    query: ['[admin_level~"^[56]$"]["ref:nuts:3"~"^FR"]'],
    match: (t) => /^FR(?!Y)/.test(t["ref:nuts:3"] ?? "") && /^[56]$/.test(t.admin_level ?? ""),
    count: 96,
  },
  hr: { query: [byIso("HR", "4")], match: iso("HR", "4"), count: 21, languages: ["hr"] },
  hu: {
    query: ['[admin_level=6]["ref:nuts:3"~"^HU"]'],
    match: (t) => /^HU\d{3}$/.test(t["ref:nuts:3"] ?? "") && t.admin_level === "6",
    count: 20,
    // The service still warns for HU10. NUTS 2016 split it into HU11 (Budapest) and HU12 (Pest):
    // Eurostat's table NUTS2013-NUTS2016, Regulation (EU) 2016/2066, applied from 1 January 2018
    codes: (t) => {
      const region = t["ref:nuts:3"]?.slice(0, 4) ?? "";
      return region === "HU11" || region === "HU12" ? [region, "HU10"] : [region];
    },
    parts: true,
  },
  ie: { query: [byIso("IE", "6")], match: iso("IE", "6"), count: 26 },
  it: { query: [byIso("IT", "4")], match: iso("IT", "4"), count: 20, languages: ["it"] },
  lt: { query: [byIso("LT", "4")], match: iso("LT", "4"), count: 10, languages: ["lt"] },
  md: { query: [byIso("MD", "4")], match: iso("MD", "4"), count: 37, languages: ["ro"] },
  pl: {
    query: ['[admin_level=6]["teryt:terc"~"^[0-9]{4}$"]'],
    match: (t) => /^\d{4}$/.test(t["teryt:terc"] ?? "") && t.admin_level === "6",
    count: 380,
    codes: (t) => [t["teryt:terc"] ?? ""],
  },
  pt: {
    query: [byIso("PT", "6"), '[place=island][name~"^Ilha "](36,-32,41,-24)'],
    match: (t) => iso("PT", "6")(t) || (t.place === "island" && !!azores(t)),
    count: 25,
    languages: ["pt"],
  },
  rs: {
    query: ['[admin_level=6]["ISO3166-2"="RS-00"]'],
    match: (t) => t["ISO3166-2"] === "RS-00" && t.admin_level === "6",
    count: 1,
    languages: ["sr-Latn"],
  },
  ro: { query: [byIso("RO", "4")], match: iso("RO", "4"), count: 42, languages: ["ro"] },
  // the districts, and Bratislava and Košice, which have several
  sk: {
    area: 'area["ISO3166-1"="SK"][admin_level=2]->.sk;',
    query: ['[admin_level=6]["ref"~"^SK0[0-9A-Z]{3}$"]', "(area.sk)[admin_level=5]"],
    match: (t) =>
      (/^SK0/.test(t.ref ?? "") && t.admin_level === "6") ||
      (t.admin_level === "5" && /^(Bratislava|Košice)$/.test(t.name ?? "")),
    count: 81,
    languages: ["sk"],
  },
};

/** The countries asked for in one request: Overpass answers no more than ~100 MB in good time. */
const REQUESTS = [
  ["pl", "cz", "sk", "hu"],
  ["fr", "be", "ie", "pt", "rs", "gr", "cy"],
  ["it", "lt", "md", "ro", "hr", "fi", "bg"],
];

export function overpassQuery(countries: string[]): string {
  const sources = countries.map((c) => SOURCES[c] as Source);
  const relations = sources.flatMap((s) =>
    // (an area's filter comes before the tags)
    s.query.map(
      (q) => `rel${q}${q.startsWith("[place=island]") ? "" : "[boundary=administrative]"};`,
    ),
  );
  return `[out:json][timeout:900][maxsize:1073741824];
${sources.map((s) => s.area ?? "").join("")}(${relations.join("\n")})->.r;
.r out body;way(r.r);out skel geom;`;
}

/** An area's keys: its numbers, or its folded names. */
function keysOf(tags: Tags, source: Source, rule: AreaRule, csu: Map<string, string>): string[] {
  const group = tags.place === "island" && azores(tags);
  if (group) return [group];
  if (rule.by === "code") return (source.codes?.(tags, csu) ?? []).filter(Boolean);
  const names = [
    "name",
    "name:en",
    "alt_name",
    "official_name",
    ...(source.languages ?? []).map((l) => `name:${l}`),
  ].flatMap((key) => tags[key]?.split(";") ?? []);
  return [...new Set(names.map((name) => foldName(name, rule)).filter(Boolean))];
}

const sizeOf = (points: Position[]) => {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    w = Math.min(w, x);
    s = Math.min(s, y);
    e = Math.max(e, x);
    n = Math.max(n, y);
  }
  return { box: [w, s, e, n] as const, size: Math.max(e - w, n - s) };
};

function simplify({ points, from, to }: Arc): Position[] {
  const { size } = sizeOf(points);
  if (from === to && size < DROP_DEG) return [];
  const tolerance = Math.max(SMALL_M, Math.min(TOLERANCE_M, (size * 111_000) / 20));
  // (a closed line has no direction to simplify along: from its middle, then)
  const half = Math.floor(points.length / 2);
  const line =
    from === to
      ? [
          ...simplifyLine(points.slice(0, half + 1), tolerance),
          ...simplifyLine(points.slice(half), tolerance).slice(1),
        ]
      : simplifyLine(points, tolerance);
  const factor = 10 ** AREA_PRECISION;
  const round = (v: number) => Math.round(v * factor) / factor;
  return line
    .map(([x, y]): Position => [round(x), round(y)])
    .filter(([x, y], i, all) => !i || x !== all[i - 1]?.[0] || y !== all[i - 1]?.[1]);
}

/** A ring: its lines in order, and which of them run the other way. */
interface Ring {
  lines: { arc: number; back: boolean }[];
  points: Position[];
}

/** The lines around an area joined to rings. Throws if one stays open. */
function ringsOf(own: number[], arcs: Arc[], name: string): Ring[] {
  const at = new Map<number, number[]>();
  for (const i of own)
    for (const node of [arcs[i]?.from as number, arcs[i]?.to as number])
      at.set(node, [...(at.get(node) ?? []), i]);
  const used = new Set<number>();
  const rings: Ring[] = [];
  for (const first of own) {
    if (used.has(first)) continue;
    const ring: Ring = { lines: [], points: [] };
    const start = arcs[first]?.from as number;
    let node = start;
    let next: number | undefined = first;
    while (next !== undefined) {
      used.add(next);
      const arc: Arc = arcs[next] as Arc;
      const back = arc.from !== node;
      const points = back ? arc.points.toReversed() : arc.points;
      ring.lines.push({ arc: next, back });
      // (not a spread as arguments: a coast has more points than a call may have)
      ring.points = ring.points.concat(ring.points.length ? points.slice(1) : points);
      node = back ? arc.from : arc.to;
      next = node === start ? undefined : at.get(node)?.find((i) => !used.has(i));
    }
    if (node !== start) throw new Error(`${name}: its border is open at node ${node}`);
    rings.push(ring);
  }
  return rings;
}

const inside = ([x, y]: Position, ring: Position[]) =>
  ring.reduce((odd, [ax, ay], i) => {
    const [bx, by] = ring[i ? i - 1 : ring.length - 1] as Position;
    return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !odd : odd;
  }, false);

/** Rings as polygons, each with its holes. */
function polygonsOf(rings: Ring[]): Ring[][] {
  const known = rings.map((ring) => ({ ring, ...sizeOf(ring.points) }));
  // the rings around one, the smallest (nearest) first
  const around = known.map(({ ring, box }) => {
    // a point that isn't also one of the other ring's
    const mid = (other: Position[]) =>
      ring.points.find(([x, y]) => !other.some(([ox, oy]) => ox === x && oy === y));
    return known
      .filter(
        (o) =>
          o.ring !== ring &&
          o.box[0] <= box[0] &&
          o.box[1] <= box[1] &&
          o.box[2] >= box[2] &&
          o.box[3] >= box[3] &&
          inside(mid(o.ring.points) ?? (ring.points[0] as Position), o.ring.points),
      )
      .sort((a, b) => a.size - b.size)
      .map((o) => o.ring);
  });
  const holes = new Map<Ring, Ring[]>();
  rings.forEach((ring, i) => {
    if (((around[i]?.length ?? 0) & 1) === 0) holes.set(ring, []);
  });
  rings.forEach((ring, i) => {
    const [outer] = around[i] ?? [];
    if (outer && !holes.has(ring)) holes.get(outer)?.push(ring);
  });
  return [...holes].map(([outer, inner]) => [outer, ...inner]);
}

const LICENCE =
  "Generated by scripts/data/warning-areas.ts, do not edit. A database derived from OpenStreetMap: © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0, https://www.openstreetmap.org/copyright. Numbers of the Czech districts: Czech Statistical Office, CISORP, CC BY 4.0";

export function packAreas(
  elements: (Way | Relation)[],
  csu: Map<string, string>,
  sources: Record<string, Source> = SOURCES,
  log: (line: string) => void = () => {},
): AreasFile {
  const ways = new Map<number, Way>();
  const relations = new Map<number, Relation>();
  for (const e of elements) {
    if (e.type === "way") ways.set(e.id, e);
    else if (e.type === "relation") relations.set(e.id, e);
  }
  const owners = new Map<Way, Set<string>>();
  const areas: { id: string; country: string; keys: string[]; name: string; tags: Tags }[] = [];
  for (const [country, source] of Object.entries(sources)) {
    const rule = AREA_RULES[country] as AreaRule;
    const own = [...relations.values()].filter((r) => source.match(r.tags));
    if (own.length !== source.count)
      throw new Error(`${country}: ${own.length} areas instead of ${source.count}`);
    const all = own.map((r) => ({ r, keys: keysOf(r.tags, source, rule, csu) }));
    // a name of several areas says nothing
    const times = Map.groupBy(
      all.flatMap((a) => a.keys),
      (key) => key,
    );
    for (const { r, keys } of all) {
      const id = String(r.id);
      const good = keys.filter(
        (k) => source.parts || k.startsWith("EMMA_ID:PT") || times.get(k)?.length === 1,
      );
      const lost = keys.filter((k) => !good.includes(k));
      if (lost.length) log(`${country}: ${r.tags.name}: "${lost.join('", "')}" is ambiguous`);
      if (!good.length) throw new Error(`${country}: no name or number of ${r.tags.name}`);
      areas.push({ id, country, keys: good, name: `${country} ${r.tags.name}`, tags: r.tags });
      for (const m of r.members) {
        if (m.type !== "way" || !/^(outer|inner|)$/.test(m.role)) continue;
        const way = ways.get(m.ref);
        if (!way) throw new Error(`${country}: way ${m.ref} of ${r.tags.name} is missing`);
        owners.set(way, (owners.get(way) ?? new Set()).add(id));
      }
    }
  }

  const arcs = joinWays(owners);
  const lines = arcs.map(simplify);
  const byArea = new Map<string, number[]>();
  arcs.forEach((arc, i) => {
    for (const id of arc.owners) {
      const own = byArea.get(id);
      if (own) own.push(i);
      else byArea.set(id, [i]);
    }
  });
  const file: AreasFile = { licence: LICENCE, lines: [], areas: {} };
  const numbers = new Map<number, number>();
  const numberOf = (arc: number) => {
    let n = numbers.get(arc);
    if (n === undefined) {
      n = file.lines.push(encodePolyline(lines[arc] ?? [], AREA_PRECISION)) - 1;
      numbers.set(arc, n);
    }
    return n;
  };
  let dropped = 0;
  for (const { id, country, keys, name, tags } of areas) {
    const polygons = polygonsOf(ringsOf(byArea.get(id) ?? [], arcs, name)).flatMap((rings) => {
      const kept = rings.flatMap((ring, i) => {
        const own = ring.lines.filter(({ arc }) => (lines[arc]?.length ?? 0) > 1);
        // (three corners and back to the first)
        const points = own.reduce((n, { arc }) => n + (lines[arc]?.length ?? 0) - 1, 1);
        if (points >= 4)
          return [own.map(({ arc, back }) => `${back ? "~" : ""}${numberOf(arc)}`).join(",")];
        if (!i) dropped++;
        return i ? [] : [""];
      });
      return kept[0] ? [kept.join(" ")] : [];
    });
    if (!polygons.length) throw new Error(`${name} is too small`);
    file.areas[country] ??= [];
    const rule = AREA_RULES[country] as AreaRule;
    file.areas[country].push([
      keys.join("|"),
      polygons.join(";"),
      ...((rule.named ? [foldName(tags.name ?? "", rule)] : []) as [string?]),
    ]);
  }
  for (const list of Object.values(file.areas)) list.sort(([a], [b]) => (a < b ? -1 : 1));
  log(`${dropped} islands and exclaves smaller than ${DROP_DEG}° left out`);
  return file;
}

/** The file with a line per outline, for a readable diff. */
export const areasText = ({ licence, lines, areas }: AreasFile) =>
  `{
"licence": ${JSON.stringify(licence)},
"lines": [
${lines.map((l) => JSON.stringify(l)).join(",\n")}
],
"areas": {
${Object.entries(areas)
  .map(([country, list]) => `"${country}": [\n${list.map((a) => JSON.stringify(a)).join(",\n")}\n]`)
  .join(",\n")}
}
}
`;

/**
 * CISORP, the Czech statistical office's numbers of the districts, by their official names, which
 * OSM has too.
 */
export function readCisorp(csv: string): Map<string, string> {
  const [head = "", ...rows] = csv.trim().split(/\r?\n/);
  const cells = (row: string) => row.split(",").map((c) => c.replace(/^"|"$/g, ""));
  const code = cells(head).indexOf("chodnota");
  const name = cells(head).indexOf("text");
  if (code < 0 || name < 0) throw new Error("CISORP: unknown columns");
  return new Map(rows.map(cells).map((c) => [c[name] ?? "", c[code] ?? ""]));
}

const CISORP_URL =
  "https://apl.czso.cz/iSMS/do_cis_export?kodcis=65&typdat=0&cisjaz=203&format=2&separator=%2C";
const USER_AGENT = { "User-Agent": "OpenWebMap data pipeline" };

async function download(): Promise<[string, ...string[]]> {
  const get = async (url: string, query?: string) => {
    const res = await fetch(url, {
      headers: USER_AGENT,
      ...(query ? { method: "POST", body: new URLSearchParams({ data: query }) } : {}),
    });
    if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}, try again later`);
    return res.text();
  };
  const answers: string[] = [];
  for (const countries of REQUESTS)
    answers.push(
      await get(
        process.env.OVERPASS ?? "https://overpass-api.de/api/interpreter",
        overpassQuery(countries),
      ),
    );
  return [await get(CISORP_URL), ...answers];
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  const [cisorp = "", ...answers] = files.length
    ? files.map((file) => readFileSync(file, "utf8"))
    : await download();
  const elements = answers.flatMap((text) => {
    const answer = JSON.parse(text) as { remark?: string; elements: (Way | Relation)[] };
    if (answer.remark) throw new Error(`Overpass: ${answer.remark}`);
    return answer.elements;
  });
  const text = areasText(packAreas(elements, readCisorp(cisorp), SOURCES, console.log));
  writeFileSync(join(import.meta.dirname, "../../apps/places/src/weather/osm-areas.json"), text);
  console.log(`${text.length} bytes`);
}
