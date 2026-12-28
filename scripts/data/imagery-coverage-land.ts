/**
 * The coverage of the aerial imagery sources of whole countries (apps/places): their land, as
 * `scripts/data/imagery-coverage.py` writes the older regions into the same file.
 *
 *   node scripts/data/imagery-coverage-land.ts [overpass.json] [land-polygons.shp]
 *
 * A country's border relation reaches 12 nautical miles out to sea, where the services have no
 * photos and a JPEG tile is white. So it is cut at the coast (OSM's simplified land polygons):
 * tiles at the coast then count as tiles at a border, which are transparent beside the photos.
 *
 * Without files it asks Overpass and osmdata.openstreetmap.de once (~40 MB together). Needs
 * DuckDB (`DUCKDB`, or data/bin/duckdb from build-overture.sh). Only needed when a country is
 * added to COUNTRIES. The other entries of imagery-coverage.json stay as they are.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Position = [number, number];
type Ring = Position[];
type Box = [west: number, south: number, east: number, north: number];

/** Region code → OSM relation, and the part of it that has photos if not all of it. */
export const COUNTRIES: Record<string, { relation: number; only?: Box }> = {
  CZ: { relation: 51684 },
  EE: { relation: 79510 },
  // without the Canaries, though Spain's photos cover them: the overview further out is a mosaic
  // of the European mainland and would paint them over with sea (OVERVIEW_SOURCE)
  ES: { relation: 1311341, only: [-10, 35, 5, 44] },
  FO: { relation: 52939 },
  // European France: the relation's overseas parts aren't asked for (BOX)
  FR: { relation: 2202162 },
  // Italy by region: each year's photos are of other ones (apps/places/src/imagery.ts)
  "IT-21": { relation: 44874 },
  "IT-23": { relation: 45155 },
  "IT-25": { relation: 44879 },
  "IT-32": { relation: 45757 },
  "IT-34": { relation: 43648 },
  "IT-36": { relation: 179296 },
  "IT-42": { relation: 301482 },
  "IT-45": { relation: 42611 },
  "IT-52": { relation: 41977 },
  "IT-55": { relation: 42004 },
  "IT-57": { relation: 53060 },
  "IT-62": { relation: 40784 },
  "IT-65": { relation: 53937 },
  "IT-67": { relation: 41256 },
  "IT-72": { relation: 40218 },
  "IT-75": { relation: 40095 },
  "IT-77": { relation: 40137 },
  "IT-78": { relation: 1783980 },
  "IT-82": { relation: 39152 },
  "IT-88": { relation: 7361997 },
  MC: { relation: 1124039 },
  PL: { relation: 49715 },
  // the photos are of the mainland, not of the Azores and Madeira
  PT: { relation: 295480, only: [-10, 36, -6, 43] },
  SI: { relation: 218657 },
  SK: { relation: 14296 },
  SM: { relation: 54624 },
};
/** Only borders in here: Europe with its islands. */
const BOX: Box = [-32, 27, 47, 72];
/** Degrees (~330 m); half of it for an island this small, which would lose its shape. */
const TOLERANCE = 0.003;
const SMALL_AREA = 0.002;
/** Islands below this (deg², ~0.3 km²) are left out. */
const MIN_AREA = 0.00003;

interface Element {
  type: string;
  id: number;
  nodes?: number[];
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; ref: number; role: string }[];
}

/** The closed rings that ways make, joined at their ends; ways that don't close are left out. */
export function joinRings(ways: { nodes: number[]; line: Position[] }[]): Ring[] {
  const at = new Map<number, Set<number>>();
  ways.forEach(({ nodes }, i) => {
    for (const end of [nodes[0], nodes.at(-1)] as number[])
      at.set(end, (at.get(end) ?? new Set()).add(i));
  });
  const used = new Set<number>();
  const rings: Ring[] = [];
  ways.forEach((first, i) => {
    if (used.has(i)) return;
    used.add(i);
    const ring = [...first.line];
    const start = first.nodes[0];
    let end = first.nodes.at(-1) as number;
    while (end !== start) {
      const next = [...(at.get(end) ?? [])].find((w) => !used.has(w));
      const way = next === undefined ? undefined : ways[next];
      if (next === undefined || !way) return;
      used.add(next);
      const forward = way.nodes[0] === end;
      ring.push(...(forward ? way.line : [...way.line].reverse()).slice(1));
      end = (forward ? way.nodes.at(-1) : way.nodes[0]) as number;
    }
    rings.push(ring);
  });
  return rings;
}

/** A relation's outer rings, from an Overpass answer with the ways' geometry. */
export function outerRings(elements: Element[], relation: number): Ring[] {
  const ways = new Map(elements.filter((e) => e.type === "way").map((e) => [e.id, e]));
  const members = elements.find((e) => e.type === "relation" && e.id === relation)?.members;
  if (!members) throw new Error(`relation ${relation} is missing`);
  return joinRings(
    members.flatMap(({ type, ref, role }) => {
      const way = type === "way" && role === "outer" ? ways.get(ref) : undefined;
      if (!way?.nodes || !way.geometry) return [];
      return [{ nodes: way.nodes, line: way.geometry.map(({ lon, lat }): Position => [lon, lat]) }];
    }),
  );
}

const inBox = (ring: Ring, [w, s, e, n]: Box) =>
  ring.every(([x, y]) => x >= w && x <= e && y >= s && y <= n);

function landQuery(input: string, land: string): string {
  const box = "ST_MakeEnvelope(-3600000, 3000000, 5300000, 11600000)";
  return `LOAD spatial;
SET geometry_always_xy = true;
SET memory_limit = '1GB';
SET threads = 2;
CREATE TABLE land AS SELECT ST_Transform(geom, 'EPSG:3857', 'EPSG:4326') AS geom
  FROM ST_Read('${land}') WHERE ST_Intersects(geom, ${box});
CREATE TABLE borders AS SELECT code, ST_MakeValid(ST_GeomFromText(wkt)) AS geom
  FROM read_json('${input}', columns = {code: 'VARCHAR', wkt: 'VARCHAR'});
CREATE TABLE parts AS SELECT code, UNNEST(ST_Dump(geom)).geom AS geom FROM (
  SELECT code, ST_Union_Agg(ST_Intersection(b.geom, l.geom)) AS geom
  FROM borders b JOIN land l ON ST_Intersects(b.geom, l.geom) GROUP BY code);
SELECT code, ST_AsText(ST_ExteriorRing(ST_SimplifyPreserveTopology(ST_MakePolygon(ST_ExteriorRing(geom)),
  CASE WHEN ST_Area(geom) < ${SMALL_AREA} THEN ${TOLERANCE / 2} ELSE ${TOLERANCE} END))) AS ring
FROM parts WHERE ST_GeometryType(geom) = 'POLYGON' AND ST_Area(geom) >= ${MIN_AREA}
ORDER BY code, ST_Area(geom) DESC, ring;`;
}

/** "LINESTRING (1 2, 3 4)" → rounded positions (0.0001°, ~10 m), without repeats. */
export function parseRing(wkt: string): Ring {
  const ring: Ring = [];
  for (const pair of wkt.slice(wkt.indexOf("(") + 1, -1).split(",")) {
    const [x = 0, y = 0] = pair
      .trim()
      .split(" ")
      .map((v) => Number(Number(v).toFixed(4)));
    const last = ring.at(-1);
    if (last?.[0] !== x || last[1] !== y) ring.push([x, y]);
  }
  return ring;
}

async function download(url: string, file: string, body?: string): Promise<void> {
  const res = await fetch(url, {
    headers: { "User-Agent": "map-data-script/1.0" },
    ...(body ? { method: "POST", body } : {}),
  });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}, try again later`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "../..");
  const work = mkdtempSync(join(tmpdir(), "imagery-coverage-"));
  try {
    let [, , borders, land] = process.argv;
    if (!borders) {
      borders = join(work, "borders.json");
      const ids = Object.values(COUNTRIES).map((c) => c.relation);
      const [w, s, e, n] = BOX;
      const query = `[out:json][timeout:900];rel(id:${ids});out body;way(r)(${s},${w},${n},${e});out geom;`;
      const server = process.env.OVERPASS ?? "https://overpass-api.de/api/interpreter";
      await download(server, borders, `data=${encodeURIComponent(query)}`);
    }
    if (!land) {
      const zip = join(work, "land.zip");
      const name = "simplified-land-polygons-complete-3857";
      await download(`https://osmdata.openstreetmap.de/download/${name}.zip`, zip);
      execFileSync("unzip", ["-q", zip, "-d", work]);
      land = join(work, name, "simplified_land_polygons.shp");
    }
    const answer = JSON.parse(readFileSync(borders, "utf8")) as {
      remark?: string;
      elements: Element[];
    };
    if (answer.remark) throw new Error(`Overpass: ${answer.remark}`);
    const rows = Object.entries(COUNTRIES).map(([code, { relation, only }]) => {
      const rings = outerRings(answer.elements, relation).filter((r) => inBox(r, only ?? BOX));
      if (!rings.length) throw new Error(`no border of ${code}`);
      const polygon = (r: Ring) => `((${r.map(([x, y]) => `${x} ${y}`).join(",")}))`;
      return { code, wkt: `MULTIPOLYGON(${rings.map(polygon).join(",")})` };
    });
    const input = join(work, "input.json");
    writeFileSync(input, JSON.stringify(rows));
    const duckdb = process.env.DUCKDB ?? join(root, "data/bin/duckdb");
    if (!existsSync(duckdb)) throw new Error(`no ${duckdb}: run scripts/data/build-overture.sh`);
    const out = execFileSync(duckdb, ["-no-agent", "-json", "-c", landQuery(input, land)], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const found: Record<string, Ring[]> = {};
    for (const { code, ring } of JSON.parse(out) as { code: string; ring: string }[]) {
      const points = parseRing(ring);
      if (points.length < 4) continue;
      found[code] = [...(found[code] ?? []), points];
    }
    const file = join(root, "apps/places/src/imagery-coverage.json");
    const all: Record<string, Ring[]> = JSON.parse(readFileSync(file, "utf8"));
    for (const code of Object.keys(COUNTRIES)) {
      const rings = found[code];
      if (!rings) throw new Error(`no land of ${code}`);
      all[code] = rings;
      console.log(`${code} ${rings.length} rings, ${rings.flat().length} points`);
    }
    const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)));
    writeFileSync(file, `${JSON.stringify(sorted)}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
