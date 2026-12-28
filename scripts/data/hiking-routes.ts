/**
 * The waymarked hiking routes as one line each, for finding hikes by public transport
 * (GLOSSARY.md: Stage; #179): the transit service looks up which routes pass the stops a trip
 * can reach and cuts Stages between two of them (apps/transit/src/hikes.ts). From ogr2ogr's
 * GeoJSONSeq of the route relations (build-overlays.sh's routes.raw.geojsonl, MultiLineStrings
 * in no particular order). Used by build-overlays.sh:
 *   node hiking-routes.ts <routes.raw.geojsonl> <out.json>
 *
 * Writes `{"routes":[{"id":"r123","name":…,"ref":…,"network":"rwn","lengthM":…,"line":"…"}]}`,
 * `line` an encoded polyline (precision 5, ≈ 1 m) simplified to ~20 m. A relation's ways come
 * as separate pieces, alternatives and spurs included: they are chained from the longest into
 * one line, end to end; pieces that don't join it (a spur, a variant) are left out.
 */
import { createReadStream, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { encodePolyline, simplifyLine } from "../../packages/shared/src/polyline.ts";
import { geoJsonSeq } from "./lines.ts";

export type Point = [number, number];

interface Input {
  geometry?: { type: string; coordinates: unknown } | null;
  properties?: Record<string, unknown>;
}

export interface HikingRoute {
  id: string;
  name: string;
  ref?: string;
  network?: string;
  lengthM: number;
  /** Encoded polyline, precision 5. */
  line: string;
}

/** Shorter routes are a walk round a village, not a day's hike or Stage. */
export const MIN_LENGTH_M = 5_000;
/** A gap this wide between two pieces of a route still joins them (a missing way). */
const MAX_GAP_M = 500;
/** Douglas-Peucker tolerance. */
const SIMPLIFY_M = 20;

const R = 6_371_000;
const RAD = Math.PI / 180;

export function distanceM(a: Point, b: Point): number {
  const x = (b[0] - a[0]) * RAD * Math.cos(((a[1] + b[1]) / 2) * RAD);
  const y = (b[1] - a[1]) * RAD;
  return Math.sqrt(x * x + y * y) * R;
}

export function lengthOf(line: Point[]): number {
  let m = 0;
  for (let i = 1; i < line.length; i++) m += distanceM(line[i - 1] as Point, line[i] as Point);
  return m;
}

/** Pieces whose ends are this close to the line's end meet it there (a junction). */
const JUNCTION_M = 5;

/** The direction from `a` to `b`, radians. */
const heading = (a: Point, b: Point) =>
  Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD));

/** How far a line going `from` turns to go `to`, 0–π. */
function turn(from: number, to: number): number {
  const d = Math.abs(from - to) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}

/** Starts tried per route (chainFrom): the longest piece and those with a dead end. */
const STARTS = 6;

/**
 * The pieces chained into one line: from the longest piece taking the nearest piece at each
 * end. When that leaves pieces out (a spur or a variant cut it), the longest of it and of
 * chains going on straightest at junctions, from the longest piece and from pieces with an end
 * no other piece meets (the route's own ends are among them; a spur's far end too). Started on
 * a spur, at the junction the line can only go one way; the straightest way can run into a
 * dead end where the nearest doesn't.
 */
export function chain(parts: Point[][], maxGapM = MAX_GAP_M): Point[] {
  const pieces = parts.filter((p) => p.length >= 2).sort((a, b) => lengthOf(b) - lengthOf(a));
  if (!pieces.length) return [];
  const nearest = chainFrom(0, pieces, maxGapM);
  // every piece in it: no other start can do better
  if (nearest.left === 0) return nearest.line;
  // the pieces' ends in cells of ~10 m: the others within JUNCTION_M are in the 3 × 3 around
  const CELL_DEG = 1e-4;
  const cells = new Map<string, Point[]>();
  const cellOf = (p: Point, dx = 0, dy = 0) =>
    `${Math.floor(p[0] / CELL_DEG) + dx},${Math.floor(p[1] / CELL_DEG) + dy}`;
  for (const p of pieces)
    for (const e of [p[0] as Point, p[p.length - 1] as Point]) {
      const k = cellOf(e);
      cells.set(k, [...(cells.get(k) ?? []), e]);
    }
  const met = (at: Point) => {
    let n = 0;
    for (const dx of [-1, 0, 1])
      for (const dy of [-1, 0, 1])
        for (const e of cells.get(cellOf(at, dx, dy)) ?? [])
          if (distanceM(at, e) <= JUNCTION_M) n++;
    return n > 1;
  };
  const starts = [
    0,
    ...pieces
      .map((p, i) => (i > 0 && (!met(p[0] as Point) || !met(p[p.length - 1] as Point)) ? i : -1))
      .filter((i) => i > 0),
  ].slice(0, STARTS);
  // the directions each piece leaves its start and its end in, worked out once
  const dirs = new Map<Point[], [number, number]>(
    pieces.map((p) => [
      p,
      [
        heading(p[0] as Point, p[1] as Point),
        heading(p[p.length - 1] as Point, p[p.length - 2] as Point),
      ],
    ]),
  );
  let best = nearest.line;
  let bestM = lengthOf(best);
  for (const i of starts) {
    const { line } = chainFrom(i, pieces, maxGapM, dirs);
    const m = lengthOf(line);
    if (m > bestM + 1) [best, bestM] = [line, m];
  }
  return best;
}

/**
 * The pieces chained from piece `start` (and how many didn't join): repeatedly add the piece
 * whose end lies nearest to either end of the line (turned round as needed), as long as it is
 * within `maxGapM`. Given the pieces' directions (`straight`), at a junction (several pieces
 * meeting the line's end) the one that goes on straightest: a spur leaves at an angle, and once
 * taken the rest of the route can't join.
 */
function chainFrom(
  start: number,
  pieces: Point[][],
  maxGapM: number,
  straight?: Map<Point[], [number, number]>,
): { line: Point[]; left: number } {
  const left = pieces.filter((_, i) => i !== start);
  const first = pieces[start] as Point[];
  // the pieces added before and after, each turned to run the line's way (joined at the end)
  const before: Point[][] = [];
  const after: Point[][] = [first];
  let head = first[0] as Point;
  let second = first[1] as Point;
  let tail = first[first.length - 1] as Point;
  let beforeTail = first[first.length - 2] as Point;
  for (;;) {
    let best:
      | { i: number; gap: number; atEnd: boolean; reverse: boolean; turn: number }
      | undefined;
    // the directions the line leaves its ends in
    const outAtEnd = heading(beforeTail, tail);
    const outAtStart = heading(second, head);
    for (const [i, p] of left.entries()) {
      const s = p[0] as Point;
      const e = p[p.length - 1] as Point;
      // (`end`: the candidate's end that joins, whose direction is `dir[end]`)
      for (const c of [
        { gap: distanceM(tail, s), atEnd: true, reverse: false, end: 0 },
        { gap: distanceM(tail, e), atEnd: true, reverse: true, end: 1 },
        { gap: distanceM(head, e), atEnd: false, reverse: false, end: 1 },
        { gap: distanceM(head, s), atEnd: false, reverse: true, end: 0 },
      ]) {
        if (c.gap > maxGapM) continue;
        const dir = straight?.get(p)?.[c.end];
        const bend = dir === undefined ? 0 : turn(c.atEnd ? outAtEnd : outAtStart, dir);
        const better =
          !best ||
          (straight && c.gap <= JUNCTION_M && best.gap <= JUNCTION_M
            ? bend < best.turn
            : c.gap < best.gap);
        if (better) best = { i, gap: c.gap, atEnd: c.atEnd, reverse: c.reverse, turn: bend };
      }
    }
    if (!best) break;
    const piece = left.splice(best.i, 1)[0] as Point[];
    const ordered = best.reverse ? [...piece].reverse() : piece;
    if (best.atEnd) {
      after.push(ordered.slice(1));
      tail = ordered[ordered.length - 1] as Point;
      beforeTail = ordered[ordered.length - 2] as Point;
    } else {
      before.push(ordered.slice(0, -1));
      head = ordered[0] as Point;
      second = ordered[1] as Point;
    }
  }
  return { line: [...before.reverse().flat(), ...after.flat()], left: left.length };
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** One route relation's feature as a hiking route, or undefined (unnamed, too short, a cycle route). */
export function routeOf(f: Input): HikingRoute | undefined {
  const p = f.properties ?? {};
  if (p.route !== "hiking" && p.route !== "foot") return undefined;
  const name = text(p.name) ?? text(p.ref);
  const id = p.osm_id;
  if (!name || (typeof id !== "string" && typeof id !== "number")) return undefined;
  const g = f.geometry;
  const parts =
    g?.type === "MultiLineString"
      ? (g.coordinates as Point[][])
      : g?.type === "LineString"
        ? [g.coordinates as Point[]]
        : [];
  const line = simplifyLine(chain(parts), SIMPLIFY_M) as Point[];
  const lengthM = Math.round(lengthOf(line));
  if (lengthM < MIN_LENGTH_M) return undefined;
  const ref = text(p.ref);
  const network = text(p.network);
  return {
    id: `r${id}`,
    name,
    ...(ref && ref !== name ? { ref } : {}),
    ...(network ? { network } : {}),
    lengthM,
    line: encodePolyline(line, 5),
  };
}

if (import.meta.main) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error("usage: hiking-routes.ts <routes.raw.geojsonl> <out.json>");
    process.exit(2);
  }
  const seen = new Set<string>();
  // One route per line, still a single JSON document. The transit service can keep the
  // UTF-8 bytes and parse one row at a time (apps/transit/src/hikes.ts, routeRows).
  async function* rows(path: string) {
    yield '{"routes":[\n';
    for await (const feature of geoJsonSeq<Input>(createReadStream(path))) {
      const route = routeOf(feature);
      // a relation on a border is in two country extracts
      if (!route || seen.has(route.id)) continue;
      yield (seen.size ? ",\n" : "") + JSON.stringify(route);
      seen.add(route.id);
    }
    yield "\n]}";
  }
  const tmp = `${output}.tmp`;
  try {
    // opened first: a write stream still opening its file when the input fails would create it
    // after the rmSync below
    const file = await open(tmp, "w");
    await pipeline(rows(input), file.createWriteStream());
    renameSync(tmp, output);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  console.error(`${seen.size} hiking routes`);
}
