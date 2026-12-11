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
import { createReadStream, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { encodePolyline, simplifyLine } from "../../packages/shared/src/polyline.ts";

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

/**
 * The pieces chained into one line: start with the longest, then repeatedly add the piece
 * whose end lies nearest to either end of the line (turned round as needed), as long as it is
 * within `maxGapM`.
 */
export function chain(parts: Point[][], maxGapM = MAX_GAP_M): Point[] {
  const left = parts.filter((p) => p.length >= 2).sort((a, b) => lengthOf(b) - lengthOf(a));
  const first = left.shift();
  if (!first) return [];
  let line = [...first];
  for (;;) {
    let best: { i: number; gap: number; atEnd: boolean; reverse: boolean } | undefined;
    const head = line[0] as Point;
    const tail = line[line.length - 1] as Point;
    for (const [i, p] of left.entries()) {
      const s = p[0] as Point;
      const e = p[p.length - 1] as Point;
      for (const c of [
        { gap: distanceM(tail, s), atEnd: true, reverse: false },
        { gap: distanceM(tail, e), atEnd: true, reverse: true },
        { gap: distanceM(head, e), atEnd: false, reverse: false },
        { gap: distanceM(head, s), atEnd: false, reverse: true },
      ])
        if (c.gap <= maxGapM && (!best || c.gap < best.gap)) best = { i, ...c };
    }
    if (!best) return line;
    const piece = left.splice(best.i, 1)[0] as Point[];
    const ordered = best.reverse ? [...piece].reverse() : piece;
    line = best.atEnd ? [...line, ...ordered.slice(1)] : [...ordered.slice(0, -1), ...line];
  }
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
  const routes: HikingRoute[] = [];
  const seen = new Set<string>();
  for await (const raw of createInterface({ input: createReadStream(input) })) {
    if (!raw.trim()) continue;
    // GeoJSONSeq may start records with the RS character (RFC 8142)
    const line = raw.startsWith(String.fromCharCode(0x1e)) ? raw.slice(1) : raw;
    const route = routeOf(JSON.parse(line) as Input);
    // a relation on a border is in two country extracts
    if (!route || seen.has(route.id)) continue;
    seen.add(route.id);
    routes.push(route);
  }
  writeFileSync(`${output}.tmp`, JSON.stringify({ routes }));
  renameSync(`${output}.tmp`, output);
  console.error(`${routes.length} hiking routes`);
}
