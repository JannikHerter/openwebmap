import { createHash, randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { TtlCache } from "./cache.ts";
import { distanceM, type LatLon, METRES_PER_DEG_LAT, metresPerDegLon } from "./geo.ts";
import type { Motis, MotisStop } from "./motis.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Hikes by public transport (GLOSSARY.md: Stage; #179): which waymarked hiking routes a trip
 * from a place can reach, each as a Stage between two stops of a day's length, and the Stages
 * of one route picked on the map. The routes come from the region build
 * (scripts/data/hiking-routes.ts: one line per route relation); the stops a trip reaches from
 * MOTIS' one-to-all; the Stage's time is DIN 33466 with the heights along it (`Heights`: the
 * terrain archive, ADR 0017). The client makes a Stage the Tour of an Outing (ADR 0019).
 */

/**
 * Ground heights at the points, in their order; undefined where there is none (outside the
 * terrain, or a setup without elevation data). A rejected promise: the request failed.
 */
export type Heights = (
  points: LatLon[],
  signal?: AbortSignal,
) => Promise<Array<number | undefined>>;

export interface HikingRouteRow {
  id: string;
  name: string;
  ref?: string;
  network?: string;
  lengthM: number;
  /** Encoded polyline, precision 5. */
  line: string;
}

interface Route {
  index: number;
  id: string;
  name: string;
  ref?: string;
  network?: string;
  /**
   * The line's points, lon and lat in turn. Typed arrays: the region's 2.5 M points took
   * 550 MB as objects. Float32 is ~0.1 m here.
   */
  coords: Float32Array;
  /** Metres along the line to each point. */
  along: Float32Array;
}

const pointOf = (route: Route, i: number): LatLon => ({
  lon: route.coords[2 * i] as number,
  lat: route.coords[2 * i + 1] as number,
});
const pointCount = (route: Route) => route.along.length;
const lengthOf = (route: Route) => route.along[route.along.length - 1] as number;

/** Where a stop meets a route: how far along it, and how far off it the stop is. */
export interface Access {
  stopId: string;
  name: string;
  lat: number;
  lon: number;
  alongM: number;
  offM: number;
  /** From the trip's start to the stop (s); discovery only. */
  travelS?: number;
}

export interface Stage {
  route: { id: string; name: string; ref?: string; network?: string };
  from: Access;
  to: Access;
  lengthM: number;
  /** Metres up and down; both left out when the heights aren't known (then `hikeS` is flat). */
  ascentM?: number;
  descentM?: number;
  /** DIN 33466 time on the route (s), the walks to and from the stops not included. */
  hikeS: number;
  /** The Stage's line, encoded polyline precision 5. */
  shape: string;
}

/** A stop this close to a route is on it (walking there is part of the Approach). */
export const STOP_ROUTE_M = 600;
/** The grid's cell, degrees (~1 km). */
const CELL = 0.01;
/** Flat walking speed of DIN 33466 (4 km/h), m/s. */
const DIN_FLAT = 4000 / 3600;
/** Heights every this many metres; ups and downs smaller than this are noise of the terrain model. */
const HEIGHT_STEP_M = 50;
const HEIGHT_NOISE_M = 5;
/** Stages timed with heights per answer. */
const TIMED = 24;
/** Candidates per route timed in discovery, and Stages answered (one per route). */
const PER_ROUTE = 3;
const HIKES = 10;

/**
 * An encoded polyline (precision 5) as `[lon, lat, lon, lat, …]`, straight into the typed
 * array: decoded as `[lon, lat]` pairs, the 2.6 M points of the region's routes were 150 MB of
 * garbage while the service started.
 */
export function decodeCoords(encoded: string): Float32Array {
  // a number ends with a character below 0x20 + 63; two numbers a point
  let ends = 0;
  for (let i = 0; i < encoded.length; i++) if (encoded.charCodeAt(i) - 63 < 0x20) ends++;
  const out = new Float32Array(ends - (ends % 2));
  let index = 0;
  const next = () => {
    let result = 0;
    let scale = 1;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result += (byte & 0x1f) * scale;
      scale *= 0x20;
    } while (byte >= 0x20 && index < encoded.length);
    return result % 2 ? -(result + 1) / 2 : result / 2;
  };
  let lat = 0;
  let lon = 0;
  for (let i = 0; i < out.length; i += 2) {
    lat += next();
    lon += next();
    out[i] = lon / 1e5;
    out[i + 1] = lat / 1e5;
  }
  return out;
}

type Rows = Pick<HikingRouteRow[], "length" | "at">;

/** Closes a file when nothing uses its rows any more: a request may outlast a reload. */
const unused = new FinalizationRegistry<number>(closeSync);

/**
 * The routes of a file. New builds put each route on its own line inside the same JSON array:
 * those stay on disk, and only the rows needed are read and parsed (all of them, 26 MB for
 * seven countries, are a good part of what the service may use). From a copy that is ours
 * alone: a new region is written into the same file. Old files have no line breaks.
 */
async function routeRows(file: string): Promise<Rows> {
  const copy = join(tmpdir(), `owm-hiking-routes-${randomBytes(8).toString("hex")}`);
  let fd: number;
  try {
    await copyFile(file, copy);
    fd = openSync(copy, "r");
  } finally {
    await rm(copy, { force: true }); // the open file stays readable
  }
  const read = (from: number, to: number) => {
    const b = Buffer.allocUnsafe(to - from);
    return b.subarray(0, readSync(fd, b, 0, b.length, from));
  };
  const header = '{"routes":[\n';
  const footer = "\n]}";
  const size = fstatSync(fd).size;
  const end = size - footer.length;
  if (
    end < header.length ||
    read(0, header.length).toString() !== header ||
    read(end, size).toString() !== footer
  ) {
    try {
      const parsed = JSON.parse(readFileSync(fd, "utf8")) as { routes?: HikingRouteRow[] };
      return Array.isArray(parsed.routes) ? parsed.routes : [];
    } finally {
      closeSync(fd);
    }
  }
  // where each row starts: after a line break (JSON has none inside a string)
  const starts: number[] = [];
  const step = 1 << 20;
  for (let from = header.length - 1; from < end; from += step) {
    const block = read(from, Math.min(from + step, end));
    for (let i = block.indexOf(10); i !== -1; i = block.indexOf(10, i + 1))
      starts.push(from + i + 1);
    await setImmediate();
  }
  if (end === header.length) starts.pop(); // no routes, an empty line
  const offsets = Float64Array.from(starts);
  const rows: Rows = {
    length: offsets.length,
    at(i) {
      const start = offsets[i];
      if (start === undefined) return;
      const next = offsets[i + 1];
      const stop = next === undefined ? end : next - ",\n".length;
      return JSON.parse(read(start, stop).toString()) as HikingRouteRow;
    },
  };
  unused.register(rows, fd);
  return rows;
}

/** A 16 × 16 block of 0.01° cells. Even at the poles there are fewer than 4096 block rows. */
const blockKey = (x: number, y: number) => (x >> 4) * 4096 + (y >> 4);
const cellOf = (x: number, y: number) => (x & 15) * 16 + (y & 15);
/** One range of 256 segment numbers per short route, more for longer routes. */
const RANGE = 256;
/** A bad jump in a line mustn't allocate the whole rectangle between two countries. */
const MAX_SEGMENT_CELLS = 4096;
/** Keep decoded lines local to the latest queries, including a limit for very short routes. */
const CACHE_POINTS = 250_000;
const CACHE_ROUTES = 5_000;
/** Limit the hits waiting to be replayed in stop order during discovery. */
const LOOKUP_BATCH = 16_384;

/** DIN 33466: 4 km/h on the flat, 300 m up or 500 m down an hour; the longer plus half the shorter (web: outing.ts). */
export function din33466S(distanceM: number, ascentM: number, descentM: number): number {
  const flat = distanceM / 4000;
  const vertical = ascentM / 300 + descentM / 500;
  return Math.round((Math.max(flat, vertical) + Math.min(flat, vertical) / 2) * 3600);
}

/** Points along a line every `stepM` metres, its ends included. */
export function resample(line: LatLon[], stepM: number): LatLon[] {
  const first = line[0];
  if (!first) return [];
  const out = [first];
  let next = stepM;
  let walked = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as LatLon;
    const b = line[i] as LatLon;
    const d = distanceM(a, b);
    while (d > 0 && next <= walked + d) {
      const f = (next - walked) / d;
      out.push({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
      next += stepM;
    }
    walked += d;
  }
  const last = line[line.length - 1] as LatLon;
  if (line.length > 1 && distanceM(out[out.length - 1] as LatLon, last) > 1) out.push(last);
  return out;
}

/** Ascent and descent of a height profile, steps under the terrain model's noise ignored. */
export function climb(heights: number[]): { ascentM: number; descentM: number } {
  let ascentM = 0;
  let descentM = 0;
  let ref = heights[0];
  for (const h of heights) {
    if (ref === undefined) break;
    if (h - ref >= HEIGHT_NOISE_M) {
      ascentM += h - ref;
      ref = h;
    } else if (ref - h >= HEIGHT_NOISE_M) {
      descentM += ref - h;
      ref = h;
    }
  }
  return { ascentM: Math.round(ascentM), descentM: Math.round(descentM) };
}

/**
 * Only blocks with routes in them get a grid. Block[c] and block[c+1] bound cell c's list.
 * Each entry holds the first segment number and how many more consecutive ones touch that
 * cell, up to 256 segments. A path winding inside a cell costs one entry.
 *
 * A segment's number identifies its route through a small table, one entry per RANGE
 * consecutive numbers. No fixed split of the 32 bits between route and position: a long
 * trail spans several ranges, and adding short trails doesn't use up their segment numbers.
 */
function* buildGrid(rows: Rows) {
  const byId = new Map<string, number>();
  const rowNumbers: number[] = [];
  const blocks = new Map<number, Uint32Array>();
  const longSegments: Array<{
    segment: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }> = [];
  const routeOfRange: number[] = [];
  const firstSegment: number[] = [];

  // Count once, then fill straight into the final array. No lists of JS numbers per cell.
  function* scan(fill?: { segments: Uint32Array; extra: Uint8Array }) {
    let r = 0;
    let first = 0;
    for (let j = 0; j < rows.length; j++) {
      if (j > 0 && j % 512 === 0) yield;
      const row = rows.at(j);
      if (typeof row?.id !== "string" || typeof row.line !== "string") continue;
      const coords = decodeCoords(row.line);
      const n = coords.length / 2;
      if (n < 2 || !coords.every((v, i) => Math.abs(v) <= (i % 2 ? 90 : 180))) continue;
      const next = first + Math.ceil((n - 1) / RANGE) * RANGE;
      if (!fill) {
        if (next > 2 ** 32) throw new Error("hiking routes: too many segments");
        byId.set(row.id, r);
        rowNumbers.push(j);
        firstSegment.push(first);
        for (let k = first; k < next; k += RANGE) routeOfRange.push(r);
      }
      let x0 = Math.floor((coords[0] as number) / CELL);
      let y0 = Math.floor((coords[1] as number) / CELL);
      let prevMinX = 0,
        prevMaxX = -1,
        prevMinY = 0,
        prevMaxY = -1;
      for (let i = 1; i < n; i++) {
        const x1 = Math.floor((coords[2 * i] as number) / CELL);
        const y1 = Math.floor((coords[2 * i + 1] as number) / CELL);
        const minX = Math.min(x0, x1),
          maxX = Math.max(x0, x1);
        const minY = Math.min(y0, y1),
          maxY = Math.max(y0, y1);
        x0 = x1;
        y0 = y1;
        if ((maxX - minX + 1) * (maxY - minY + 1) > MAX_SEGMENT_CELLS) {
          if (!fill) longSegments.push({ segment: first + i - 1, minX, maxX, minY, maxY });
          prevMinX = Number.POSITIVE_INFINITY;
          continue;
        }
        for (let x = minX; x <= maxX; x++) {
          for (let y = minY; y <= maxY; y++) {
            const key = blockKey(x, y);
            let block = blocks.get(key);
            if (!block) {
              block = new Uint32Array(16 * 16 + 1);
              blocks.set(key, block);
            }
            const c = cellOf(x, y) + 1;
            const at = block[c] as number;
            // If the previous segment touched this cell, extend its run. Start a new
            // one at every RANGE boundary so the length fits in a byte.
            if (
              (i - 1) % RANGE &&
              x >= prevMinX &&
              x <= prevMaxX &&
              y >= prevMinY &&
              y <= prevMaxY
            ) {
              if (fill) fill.extra[at - 1] = (fill.extra[at - 1] as number) + 1;
              continue;
            }
            if (fill) fill.segments[at] = first + i - 1;
            block[c] = at + 1;
          }
        }
        prevMinX = minX;
        prevMaxX = maxX;
        prevMinY = minY;
        prevMaxY = maxY;
      }
      first = next;
      r++;
    }
  }
  yield* scan();
  // Each counter becomes a write cursor, then the end of that cell's run. The untouched
  // slot 0 holds the first cell's start. No second grid needed, even while loading.
  let entries = 0;
  for (const block of blocks.values())
    for (let i = 0; i < block.length; i++) {
      const count = block[i] as number;
      block[i] = entries;
      entries += count;
    }
  if (entries > 2 ** 32 - 1) throw new Error("hiking routes: too many grid entries");
  const segments = new Uint32Array(entries);
  const extra = new Uint8Array(entries);
  yield* scan({ segments, extra });
  return { blocks, segments, extra, byId, rowNumbers, longSegments, routeOfRange, firstSegment };
}

/** For small in-memory inputs. File loads use the same generator in batches. */
function buildNow(rows: Rows) {
  const build = buildGrid(rows);
  for (;;) {
    const step = build.next();
    if (step.done) return step.value;
  }
}

/** The waymarked hiking routes, with a grid to find those near a point. */
export class HikingRoutes {
  private readonly rows: Rows;
  private readonly grid: ReturnType<typeof buildNow>;
  private readonly decoded = new Map<number, Route>();
  private cachedPoints = 0;
  /** Up to 8 searches × 3 lengths × 24 pairs. A route reload replaces this cache too. */
  readonly shortlists = new TtlCache<Candidate[][]>(8, 30_000);

  constructor(rows: Rows, grid = buildNow(rows)) {
    this.rows = rows;
    this.grid = grid;
  }

  get size(): number {
    return this.grid.rowNumbers.length;
  }

  route(id: string): Route | undefined {
    const i = this.grid.byId.get(id);
    return i === undefined ? undefined : this.at(i);
  }

  /** Materialize the exact same Float32 points and cumulative distances on the first hit. */
  at(index: number): Route {
    const known = this.decoded.get(index);
    if (known) return known;
    const r = this.rows.at(this.grid.rowNumbers[index] as number) as HikingRouteRow;
    const coords = decodeCoords(r.line);
    const along = new Float32Array(coords.length / 2);
    const route = { index, id: r.id, name: r.name, ref: r.ref, network: r.network, coords, along };
    for (let i = 1; i < along.length; i++)
      along[i] = (along[i - 1] as number) + distanceM(pointOf(route, i - 1), pointOf(route, i));
    if (this.cachedPoints + along.length > CACHE_POINTS || this.decoded.size >= CACHE_ROUTES) {
      this.decoded.clear();
      this.cachedPoints = 0;
    }
    this.decoded.set(index, route);
    this.cachedPoints += along.length;
    return route;
  }

  /** The routes passing within `radiusM` of `p`: for each its index and the nearest point on it. */
  near(p: LatLon, radiusM: number): Map<number, { alongM: number; offM: number }> {
    const out = new Map<number, { alongM: number; offM: number }>();
    const kx = metresPerDegLon(p.lat);
    const dx = radiusM / kx;
    const dy = radiusM / METRES_PER_DEG_LAT;
    const visit = (first: number, extra: number) => {
      const r = this.grid.routeOfRange[Math.floor(first / RANGE)] as number;
      const start = this.grid.firstSegment[r] as number;
      const route = this.at(r);
      const hit = nearestOnRun(p, route, first - start + 1, extra, kx, radiusM, out.get(r));
      if (hit) out.set(r, hit);
    };
    const minX = Math.floor(Math.max(-180, p.lon - dx) / CELL);
    const maxX = Math.floor(Math.min(180, p.lon + dx) / CELL);
    const minY = Math.floor((p.lat - dy) / CELL);
    const maxY = Math.floor((p.lat + dy) / CELL);
    // Merge a large jump into the first cell where the dense grid would have found it.
    // Visit order decides both ties on a retraced trail and the order of returned routes.
    let jumps: Map<number, number[]> | undefined;
    const height = maxY - minY + 1;
    for (const s of this.grid.longSegments) {
      if (s.minX > maxX || s.maxX < minX || s.minY > maxY || s.maxY < minY) continue;
      const key = Math.max(minX, s.minX) * height + Math.max(minY, s.minY);
      jumps ??= new Map();
      const ids = jumps.get(key) ?? [];
      ids.push(s.segment);
      jumps.set(key, ids);
    }
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        const block = this.grid.blocks.get(blockKey(x, y));
        const ids = jumps?.get(x * height + y);
        if (!block && !ids) continue;
        const c = cellOf(x, y);
        const end = block?.[c + 1] ?? 0;
        let i = 0;
        for (let j = block?.[c] ?? 0; j < end; j++) {
          const first = this.grid.segments[j] as number;
          while (ids && i < ids.length && (ids[i] as number) < first) visit(ids[i++] as number, 0);
          visit(first, this.grid.extra[j] as number);
        }
        if (ids) for (; i < ids.length; i++) visit(ids[i] as number, 0);
      }
    }
    return out;
  }

  /** The part of a route between two distances along it, in the order given. */
  slice(route: Route, fromM: number, toM: number): LatLon[] {
    const lo = Math.min(fromM, toM);
    const hi = Math.max(fromM, toM);
    const out = [pointAt(route, lo)];
    for (let i = 0; i < pointCount(route); i++) {
      const a = route.along[i] as number;
      if (a > lo && a < hi) out.push(pointOf(route, i));
    }
    out.push(pointAt(route, hi));
    return fromM <= toM ? out : out.reverse();
  }

  /**
   * The waymarked routes a stop is on, with where. Their network comes along: the lines were
   * just decoded here, and ranking all reachable routes later would decode them again.
   */
  accessesOf(stop: { stopId: string; name: string; lat: number; lon: number }, travelS?: number) {
    return [...this.near(stop, STOP_ROUTE_M)].map(([r, hit]) => ({
      r,
      network: this.at(r).network,
      access: {
        stopId: stop.stopId,
        name: stop.name,
        lat: stop.lat,
        lon: stop.lon,
        ...hit,
        ...(travelS === undefined ? {} : { travelS }),
      } as Access,
    }));
  }

  /** The routes in `file`, none when it is missing; a file that can't be read is logged. */
  static async load(
    file: string,
    log: (message: string) => void = console.error,
  ): Promise<HikingRoutes> {
    try {
      const rows = await routeRows(file);
      const build = buildGrid(rows);
      for (;;) {
        const step = build.next();
        if (step.done) return new HikingRoutes(rows, step.value);
        // Keep serving requests on the old grid while loading a new region in the background.
        await setImmediate();
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`hikes: ${file}: ${e}`);
      return new HikingRoutes([]);
    }
  }
}

/** Find only improvements. A repeated segment in an adjacent cell cannot beat itself. */
function nearestOnRun(
  p: LatLon,
  route: Route,
  first: number,
  extra: number,
  kx: number,
  radiusM: number,
  best?: { offM: number },
): { alongM: number; offM: number } | undefined {
  let offM = best?.offM ?? Number.POSITIVE_INFINITY;
  let alongM: number | undefined;
  const { coords, along } = route;
  let bx = ((coords[2 * first - 2] as number) - p.lon) * kx;
  let by = ((coords[2 * first - 1] as number) - p.lat) * METRES_PER_DEG_LAT;
  for (let i = first; i <= first + extra; i++) {
    const ax = bx,
      ay = by;
    bx = ((coords[2 * i] as number) - p.lon) * kx;
    by = ((coords[2 * i + 1] as number) - p.lat) * METRES_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const x = ax + t * dx;
    const y = ay + t * dy;
    // Either component alone can rule out the projected point. Keep exact distances for hits.
    if (
      Math.abs(x) > radiusM ||
      Math.abs(y) > radiusM ||
      Math.abs(x) >= offM ||
      Math.abs(y) >= offM
    )
      continue;
    const d = Math.hypot(x, y);
    if (d > radiusM || d >= offM) continue;
    const start = along[i - 1] as number;
    alongM = start + t * ((along[i] as number) - start);
    offM = d;
  }
  return alongM === undefined ? undefined : { alongM, offM };
}

function pointAt(route: Route, m: number): LatLon {
  const { along } = route;
  for (let i = 1; i < along.length; i++) {
    const end = along[i] as number;
    if (m <= end) {
      const start = along[i - 1] as number;
      const t = end > start ? (m - start) / (end - start) : 0;
      const a = pointOf(route, i - 1);
      const b = pointOf(route, i);
      return { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
    }
  }
  return pointOf(route, along.length - 1);
}

/** A pair of stops on a route whose stretch between them may be a Stage (before heights). */
interface Candidate {
  r: number;
  from: Access;
  to: Access;
  lengthM: number;
  score: number;
}

/**
 * How much longer than on the flat DIN can make a Stage: 10 km with 1,500 m up are 2.5 h on
 * the flat and 6.25 h by DIN.
 */
const CLIMB_FACTOR = 3;

/**
 * Score all feasible pairs in stop order. A long route can have hundreds of reachable
 * stops. Only the best three pairs per route reach discovery, or 24 for a picked route.
 * Keep just those, plus each length band's best pair for the latter. A non-finite score
 * rejects the pair. Among equal scores the first pair wins, as in a full stable sort.
 */
export function candidates(
  r: number,
  accesses: Access[],
  minS: number,
  maxS: number,
  score: (from: Access, to: Access, lengthM: number) => number,
  mode: "discovery" | "route" = "discovery",
): Candidate[] {
  type Ranked = Candidate & { order: number };
  const limit = mode === "route" ? TIMED : PER_ROUTE;
  const best: Ranked[] = [];
  const byLength = new Map<number, Ranked>();
  let order = 0;
  for (const from of accesses)
    for (const to of accesses) {
      if (from.stopId === to.stopId) continue;
      const lengthM = Math.abs(to.alongM - from.alongM);
      const flatS = lengthM / DIN_FLAT;
      if (flatS > maxS || flatS < minS / CLIMB_FACTOR) continue;
      const value = score(from, to, lengthM);
      if (!Number.isFinite(value)) continue;
      const top = best.length < limit || value < (best[limit - 1] as Ranked).score;
      const band = Math.floor(lengthM / (1800 * DIN_FLAT));
      const winner =
        mode === "route" && value < (byLength.get(band)?.score ?? Number.POSITIVE_INFINITY);
      if (!top && !winner) continue;
      const c = { r, from, to, lengthM, score: value, order: order++ };
      if (winner) byLength.set(band, c);
      if (top) {
        let i = best.length;
        while (i && (best[i - 1] as Ranked).score > value) i--;
        best.splice(i, 0, c);
        if (best.length > limit) best.pop();
      }
    }
  if (mode === "discovery") return best;
  // Near a town the best-centred pairs can all be short. Reserve one per half hour
  // on the flat (2 km), then fill the remaining height lookups in stable score order.
  const chosen = new Set(byLength.values());
  for (const c of best) {
    if (chosen.size >= TIMED) break;
    chosen.add(c);
  }
  return [...chosen].sort((a, b) => a.score - b.score || a.order - b.order).slice(0, TIMED);
}

/**
 * Time the same first TIMED candidates in rank order. Terrain lookups already run one
 * line at a time (heights.ts): skip a duplicate of an accepted Stage and stop once full.
 * A failed lookup or an out-of-band DIN time still uses up its place in the first TIMED.
 */
async function timed(
  deps: HikesDeps,
  list: Candidate[],
  minS: number,
  maxS: number,
  limit: number,
  duplicate: (stage: Stage, c: Candidate, route: Route) => boolean,
  signal?: AbortSignal,
): Promise<Stage[]> {
  const stages: Stage[] = [];
  const getHeights = heightsOf(deps);
  for (const c of list.slice(0, TIMED)) {
    signal?.throwIfAborted();
    const route = deps.hikingRoutes.at(c.r);
    if (stages.some((stage) => duplicate(stage, c, route))) continue;
    const line = deps.hikingRoutes.slice(route, c.from.alongM, c.to.alongM);
    // a failed request: left out, its time would be the flat one
    const heights = await getHeights(resample(line, HEIGHT_STEP_M), signal).catch(() => undefined);
    signal?.throwIfAborted();
    if (!heights) continue;
    // a point without a height (no elevation data there): the climb is unknown, not 0. The
    // flat time is all there is then (docs/hosting.md), and the clients show no climb
    const known = heights.every((h) => h !== undefined) ? climb(heights as number[]) : undefined;
    const hikeS = din33466S(c.lengthM, known?.ascentM ?? 0, known?.descentM ?? 0);
    if (!(hikeS >= minS && hikeS <= maxS)) continue;
    stages.push({
      route: { id: route.id, name: route.name, ref: route.ref, network: route.network },
      from: c.from,
      to: c.to,
      lengthM: Math.round(c.lengthM),
      ...known,
      hikeS,
      shape: encodeLine(line),
    });
    if (stages.length === limit) break;
  }
  return stages;
}

const encodeLine = (line: LatLon[]) =>
  encodePolyline(
    line.map((p) => [p.lon, p.lat]),
    5,
  );

/** Bigger networks first when two Stages are otherwise alike: international, national, regional. */
const NETWORK_BONUS: Record<string, number> = { iwn: 0, nwn: 300, rwn: 600 };
const networkPenalty = (n: string | undefined) => (n ? (NETWORK_BONUS[n] ?? 1200) : 1200);

export interface HikesDeps {
  motis: Motis;
  valhalla: Valhalla;
  /** Valhalla's `/height` without one. */
  heights?: Heights;
  hikingRoutes: HikingRoutes;
  /** MOTIS' timetable file when the two services share it. */
  hikeTimetable?: string;
}

const heightsOf = (deps: HikesDeps): Heights =>
  deps.heights ?? ((points, signal) => deps.valhalla.heights(points, signal));

/** Stops this close along a route are one place (a village's stops). */
const SAME_PLACE_M = 1000;

/** Spacing of the circles a route's stops are looked up in (stagesOfRoute). */
const SAMPLE_M = 2500;

/** Stops a trip starts from: the nearest ones (one per name) within this walk. */
const START_WALK_S = 20 * 60;
const START_STOPS = 2;

/** The length buttons on web and Android. Other ranges work the same without reuse. */
const LENGTHS = [
  [7200, 14400],
  [10800, 21600],
  [18000, 28800],
] as const;
const salt = randomBytes(16);

/** The stops a trip can start at, with the walk to each, the quickest first. */
export async function firstStops(
  deps: { motis: Motis; valhalla: Valhalla },
  from: LatLon,
  signal?: AbortSignal,
): Promise<Array<{ s: MotisStop; walkS: number }>> {
  const near = await deps.motis.stopsNear(from, START_WALK_S * deps.valhalla.walkSpeed, signal);
  const byName = new Map<string, MotisStop>();
  for (const s of near.sort((a, b) => distanceM(from, a) - distanceM(from, b)))
    if (!byName.has(s.name)) byName.set(s.name, s);
  const starts = [...byName.values()].slice(0, 10);
  if (!starts.length) return [];
  const [walks] = await deps.valhalla.matrix([from], starts, "pedestrian", signal);
  return starts
    .map((s, i) => ({ s, walkS: walks?.[i]?.timeS }))
    .filter(
      (x): x is { s: MotisStop; walkS: number } => x.walkS !== undefined && x.walkS <= START_WALK_S,
    )
    .sort((a, b) => a.walkS - b.walkS)
    .slice(0, START_STOPS);
}

/**
 * Stages of waymarked routes reachable from `from` by public transport within `maxTravelS`
 * and starting no sooner than `minTravelS` (out of town), each between two stops, DIN time
 * within [minS, maxS]. One per route, the quickest to get to and back first (the way back
 * assumed as long as the way there to its end).
 */
export async function discoverHikes(
  deps: HikesDeps,
  from: LatLon,
  time: Date,
  minS: number,
  maxS: number,
  maxTravelS: number,
  signal?: AbortSignal,
  minTravelS = 0,
): Promise<Stage[]> {
  const first = await firstStops(deps, from, signal);
  if (!first.length) return [];

  // Always refresh the starts and their walks. Only share the work *after* them for the
  // exact same scheduled trips. No home coordinates, client identifier or raw query kept.
  const band = LENGTHS.findIndex(([min, max]) => min === minS && max === maxS);
  const timetable =
    band >= 0 && deps.hikeTimetable
      ? await deps.motis.oneToAllTimetable(deps.hikeTimetable, signal)
      : undefined;
  const trip = first.map(({ s, walkS }) => [s.stopId, walkS]);
  const key = timetable
    ? createHash("sha256")
        .update(salt)
        .update(JSON.stringify([timetable, trip, time.getTime(), minTravelS, maxTravelS]))
        .digest("hex")
    : undefined;
  const { hikingRoutes } = deps;
  let best = key ? hikingRoutes.shortlists.get(key)?.[band] : undefined;
  if (!best) {
    const perRoute = await reachableRoutes(deps, first, time, maxTravelS, signal);
    const rank = (min: number, max: number) => rankedPairs(perRoute, min, max, minTravelS);
    if (key) {
      // Only rank the other lengths. No speculative terrain requests, and no big stop
      // lists kept live between searches.
      const lists = LENGTHS.map(([min, max]) => rank(min, max));
      hikingRoutes.shortlists.set(key, lists);
      best = lists[band] as Candidate[];
    } else best = rank(minS, maxS);
  }
  // one per route, and one per pair of places: routes that share a trail (an E path and a
  // national one) give the same Stage
  const same = (a: Access, b: Access) => distanceM(a, b) < SAME_PLACE_M;
  return timed(
    deps,
    best,
    minS,
    maxS,
    HIKES,
    (o, c, route) => o.route.id === route.id || (same(o.from, c.from) && same(o.to, c.to)),
    signal,
  );
}

/** By route index: its network and the quickest stop of each name on it. */
type ReachableRoutes = Map<number, { network?: string; stops: Map<string, Access> }>;

async function reachableRoutes(
  deps: HikesDeps,
  first: Array<{ s: { stopId: string }; walkS: number }>,
  time: Date,
  maxTravelS: number,
  signal?: AbortSignal,
): Promise<ReachableRoutes> {
  // every stop reachable from them: the quickest way to each
  const reach = new Map<
    string,
    { stop: { stopId: string; name: string; lat: number; lon: number }; travelS: number }
  >();
  // one after another: each answer is tens of thousands of stops (~10 MB), only what's
  // needed of it is kept
  for (const { s: start, walkS } of first) {
    const list = await deps.motis.oneToAll(
      start.stopId,
      new Date(time.getTime() + walkS * 1000),
      (maxTravelS - walkS) / 60,
      signal,
    );
    for (const r of list) {
      const travelS = walkS + r.minutes * 60;
      const known = reach.get(r.stop.stopId);
      if (!known || travelS < known.travelS) reach.set(r.stop.stopId, { stop: r.stop, travelS });
    }
  }
  // MOTIS can interleave distant stops. Look up nearby ones together so their decoded
  // lines stay in the cache. Replay each batch in the original order: it breaks ties
  // between platforms, stop pairs and routes. Yield during large one-to-all searches.
  const reached = [...reach.values()];
  reach.clear();
  const perRoute: ReachableRoutes = new Map();
  for (let start = 0; start < reached.length; start += LOOKUP_BATCH) {
    const batch = reached.slice(start, start + LOOKUP_BATCH).map(({ stop, travelS }, i) => ({
      stop,
      travelS,
      i,
      block: blockKey(Math.floor(stop.lon / CELL), Math.floor(stop.lat / CELL)),
    }));
    const hits: ReturnType<HikingRoutes["accessesOf"]>[] = [];
    for (const [j, { stop, travelS, i }] of batch.sort((a, b) => a.block - b.block).entries()) {
      if (j % 512 === 0) await setImmediate(undefined, { signal });
      hits[i] = deps.hikingRoutes.accessesOf(stop, travelS);
    }
    for (const matches of hits)
      for (const { r, network, access } of matches) {
        let route = perRoute.get(r);
        if (!route) {
          route = { network, stops: new Map() };
          perRoute.set(r, route);
        }
        const known = route.stops.get(access.name);
        if (!known || (access.travelS ?? 0) < (known.travelS ?? 0))
          route.stops.set(access.name, access);
      }
  }
  return perRoute;
}

function rankedPairs(
  perRoute: ReachableRoutes,
  minS: number,
  maxS: number,
  minTravelS: number,
): Candidate[] {
  // each route's best candidate, then its second, then its third: as many routes as can be
  // in the ones timed
  const ranks: Candidate[][] = Array.from({ length: PER_ROUTE }, () => []);
  for (const [r, { network, stops }] of perRoute) {
    const penalty = networkPenalty(network);
    // Both ends must be at least minTravelS away. Only filter after the fastest platform
    // has won each name: a later arrival at the same station mustn't put it back in.
    const list = candidates(
      r,
      [...stops.values()].filter((a) => (a.travelS ?? 0) >= minTravelS),
      minS,
      maxS,
      (a, b, lengthM) => {
        const there = a.travelS ?? 0;
        const back = b.travelS ?? 0;
        // from the stop reached first: the Return from the other end is the longer trip
        if (there > back) return Number.POSITIVE_INFINITY;
        // there + back, the bigger networks a little ahead; a stretch shorter than asked on
        // the flat only counts with heights: behind those that are long enough already
        return there + back + penalty + 2 * Math.max(0, minS - lengthM / DIN_FLAT);
      },
    );
    // a few per route: heights can make the best on the flat too long or too short
    for (const [i, c] of list.entries()) ranks[i]?.push(c);
  }
  return ranks.flatMap((rank) => rank.sort((a, b) => a.score - b.score)).slice(0, TIMED);
}

/**
 * Stages of one route around a point on it (a route picked on the map): between two stops
 * on it, one before and one after the point, DIN time within [minS, maxS], the stretch
 * centred on the point first.
 */
export async function stagesOfRoute(
  deps: HikesDeps,
  id: string,
  at: LatLon,
  minS: number,
  maxS: number,
  signal?: AbortSignal,
): Promise<Stage[] | undefined> {
  const route = deps.hikingRoutes.route(id);
  if (!route) return undefined;
  const r = route.index;
  const hit = deps.hikingRoutes.near(at, 2000).get(r);
  if (!hit) return [];
  // the stops along the stretch a Stage can reach: circles every 2.5 km along it, each wide
  // enough for the stops within STOP_ROUTE_M of its part of the route
  const reachM = maxS * DIN_FLAT;
  const lo = Math.max(0, hit.alongM - reachM);
  const hi = Math.min(lengthOf(route), hit.alongM + reachM);
  const samples: LatLon[] = [];
  for (let m = lo; m <= hi + SAMPLE_M / 2; m += SAMPLE_M)
    samples.push(pointAt(route, Math.min(m, hi)));
  const found = await Promise.all(
    samples.map((p) => deps.motis.stopsNear(p, Math.hypot(SAMPLE_M / 2, STOP_ROUTE_M), signal)),
  );
  const stops = new Map<string, Access>();
  for (const s of found.flat())
    for (const { r: other, access } of deps.hikingRoutes.accessesOf(s))
      if (other === r && access.alongM >= lo && access.alongM <= hi) {
        const known = stops.get(s.name);
        if (!known || access.offM < known.offM) stops.set(s.name, access);
      }
  const list = candidates(
    r,
    [...stops.values()],
    minS,
    maxS,
    (a, b) => {
      // The point within the stretch, near its middle.
      if (a.alongM >= b.alongM || hit.alongM < a.alongM || hit.alongM > b.alongM)
        return Number.POSITIVE_INFINITY;
      return Math.abs((a.alongM + b.alongM) / 2 - hit.alongM) + a.offM + b.offM;
    },
    "route",
  );
  // a village's stops are one place: Stages from and to the same places once
  const same = (a: Access, b: Access) => Math.abs(a.alongM - b.alongM) < SAME_PLACE_M;
  return timed(
    deps,
    list,
    minS,
    maxS,
    3,
    (o, c) => same(o.from, c.from) && same(o.to, c.to),
    signal,
  );
}
