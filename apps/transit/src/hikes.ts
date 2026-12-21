import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { TtlCache } from "./cache.ts";
import { distanceM, type LatLon, METRES_PER_DEG_LAT, metresPerDegLon } from "./geo.ts";
import type { Motis } from "./motis.ts";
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

/** At most this many cells in the grid (4 bytes each): Europe at 0.01° would be 24 M. */
const MAX_CELLS = 32_000_000;
/** A segment in a cell: its route and index in one small integer. */
const SEGMENT_BITS = 15;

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

/** The waymarked hiking routes, with a grid to find those near a point. */
export class HikingRoutes {
  readonly routes: Route[];
  private readonly byId = new Map<string, number>();
  /** Up to 8 searches × 3 lengths × 24 pairs. A route reload replaces this cache too. */
  readonly shortlists = new TtlCache<Candidate[][]>(8, 30_000);
  /**
   * The grid over the routes' box, a cell (x, y) at `(x - x0) * rows + (y - y0)`: each segment
   * (route << SEGMENT_BITS | index) listed under every cell its box touches, the cells' runs
   * one after another in `segments`; `starts[c]` where cell c's begins (one more at the end).
   * Built in passes into typed arrays (counted, then filled): building it with lists of
   * numbers took more memory than the service has.
   */
  private readonly x0: number = 0;
  private readonly y0: number = 0;
  private readonly columns: number = 0;
  private readonly rows: number = 0;
  private readonly starts: Uint32Array;
  private readonly segments: Int32Array;

  constructor(rows: HikingRouteRow[]) {
    this.routes = [];
    // the route's index takes the bits above SEGMENT_BITS of a 32-bit integer
    if (rows.length >= 1 << (31 - SEGMENT_BITS))
      throw new Error(`hiking routes: ${rows.length}, at most ${(1 << (31 - SEGMENT_BITS)) - 1}`);
    let [x0, y0, x1, y1] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, -1e9, -1e9];
    for (const r of rows) {
      if (typeof r?.id !== "string" || typeof r.line !== "string") continue;
      const coords = decodeCoords(r.line);
      const n = coords.length / 2;
      // longer lines can't be addressed in a cell (none is: 1,000 km at ~100 m a point)
      if (n < 2 || n >= 1 << SEGMENT_BITS) continue;
      for (let i = 0; i < n; i++) {
        const x = Math.floor((coords[2 * i] as number) / CELL);
        const y = Math.floor((coords[2 * i + 1] as number) / CELL);
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      const along = new Float32Array(n);
      const route: Route = {
        id: r.id,
        name: r.name,
        ref: r.ref,
        network: r.network,
        coords,
        along,
      };
      for (let i = 1; i < n; i++)
        along[i] = (along[i - 1] as number) + distanceM(pointOf(route, i - 1), pointOf(route, i));
      this.byId.set(r.id, this.routes.length);
      this.routes.push(route);
    }
    if (!this.routes.length) {
      this.starts = new Uint32Array(1);
      this.segments = new Int32Array(0);
      return;
    }
    this.x0 = x0;
    this.y0 = y0;
    this.columns = x1 - x0 + 1;
    this.rows = y1 - y0 + 1;
    if (this.columns * this.rows > MAX_CELLS)
      throw new Error(`hiking routes: a grid of ${this.columns} × ${this.rows} cells is too big`);
    // every cell each segment's box touches, handed to `visit`
    const eachEntry = (visit: (cell: number, segment: number) => void) => {
      for (const [index, route] of this.routes.entries())
        for (let i = 1; i < pointCount(route); i++) {
          const a = pointOf(route, i - 1);
          const b = pointOf(route, i);
          const segment = (index << SEGMENT_BITS) | i;
          const xb = Math.floor(Math.max(a.lon, b.lon) / CELL);
          const yb = Math.floor(Math.max(a.lat, b.lat) / CELL);
          for (let x = Math.floor(Math.min(a.lon, b.lon) / CELL); x <= xb; x++)
            for (let y = Math.floor(Math.min(a.lat, b.lat) / CELL); y <= yb; y++)
              visit((x - x0) * this.rows + (y - y0), segment);
        }
    };
    // counted, the runs placed one after another, then filled
    const starts = new Uint32Array(this.columns * this.rows + 1);
    eachEntry((cell) => {
      starts[cell + 1] = (starts[cell + 1] as number) + 1;
    });
    for (let c = 1; c < starts.length; c++)
      starts[c] = (starts[c] as number) + (starts[c - 1] as number);
    const segments = new Int32Array(starts[starts.length - 1] as number);
    const next = starts.slice(0, -1);
    eachEntry((cell, segment) => {
      const at = next[cell] as number;
      segments[at] = segment;
      next[cell] = at + 1;
    });
    this.starts = starts;
    this.segments = segments;
  }

  get size(): number {
    return this.routes.length;
  }

  route(id: string): Route | undefined {
    const i = this.byId.get(id);
    return i === undefined ? undefined : this.routes[i];
  }

  /** The routes passing within `radiusM` of `p`: for each its index and the nearest point on it. */
  near(p: LatLon, radiusM: number): Map<number, { alongM: number; offM: number }> {
    const out = new Map<number, { alongM: number; offM: number }>();
    const kx = metresPerDegLon(p.lat);
    const dx = radiusM / kx;
    const dy = radiusM / METRES_PER_DEG_LAT;
    const x0 = Math.max(this.x0, Math.floor((p.lon - dx) / CELL));
    const x1 = Math.min(this.x0 + this.columns - 1, Math.floor((p.lon + dx) / CELL));
    const y0 = Math.max(this.y0, Math.floor((p.lat - dy) / CELL));
    const y1 = Math.min(this.y0 + this.rows - 1, Math.floor((p.lat + dy) / CELL));
    // Visiting a segment in two cells gives the same distance. Cheaper than building a
    // set of every segment visited for each of tens of thousands of stops.
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const cell = (x - this.x0) * this.rows + (y - this.y0);
        const end = this.starts[cell + 1] as number;
        for (let i = this.starts[cell] as number; i < end; i++) {
          const segment = this.segments[i] as number;
          const r = segment >> SEGMENT_BITS;
          const hit = nearestOnSegment(
            p,
            this.routes[r] as Route,
            segment & ((1 << SEGMENT_BITS) - 1),
            kx,
            radiusM,
          );
          if (!hit) continue;
          const best = out.get(r);
          if (!best || hit.offM < best.offM) out.set(r, hit);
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

  /** The waymarked routes a stop is on, with where. */
  accessesOf(stop: { stopId: string; name: string; lat: number; lon: number }, travelS?: number) {
    return [...this.near(stop, STOP_ROUTE_M)].map(([r, hit]) => ({
      r,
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
      const data = JSON.parse(await readFile(file, "utf8")) as { routes?: HikingRouteRow[] };
      return new HikingRoutes(Array.isArray(data.routes) ? data.routes : []);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`hikes: ${file}: ${e}`);
      return new HikingRoutes([]);
    }
  }
}

function nearestOnSegment(p: LatLon, route: Route, i: number, kx: number, radiusM: number) {
  const a = pointOf(route, i - 1);
  const b = pointOf(route, i);
  const ax = (a.lon - p.lon) * kx;
  const ay = (a.lat - p.lat) * METRES_PER_DEG_LAT;
  const bx = (b.lon - p.lon) * kx;
  const by = (b.lat - p.lat) * METRES_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  const x = ax + t * dx;
  const y = ay + t * dy;
  if (Math.abs(x) > radiusM || Math.abs(y) > radiusM) return;
  const offM = Math.hypot(x, y);
  if (!(offM <= radiusM)) return;
  const start = route.along[i - 1] as number;
  return { alongM: start + t * ((route.along[i] as number) - start), offM };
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
 * The pairs of stops on one route whose stretch on the flat is no longer than `maxS` and not
 * much shorter than `minS` (heights only make a hike longer: DIN decides after). `score`:
 * the smaller, the better. With a limit keep just the best few, in score order. Inserting
 * after equal scores preserves the order of the pairs just like a stable sort.
 */
export function candidates(
  r: number,
  accesses: Access[],
  minS: number,
  maxS: number,
  score: (from: Access, to: Access, lengthM: number) => number,
  limit?: number,
): Candidate[] {
  const out: Candidate[] = [];
  for (const from of accesses)
    for (const to of accesses) {
      if (from.stopId === to.stopId) continue;
      const lengthM = Math.abs(to.alongM - from.alongM);
      const flatS = lengthM / DIN_FLAT;
      if (flatS > maxS || flatS < minS / CLIMB_FACTOR) continue;
      const value = score(from, to, lengthM);
      if (!Number.isFinite(value)) continue;
      if (limit === undefined) {
        out.push({ r, from, to, lengthM, score: value });
        continue;
      }
      if (out.length === limit && value >= (out[limit - 1] as Candidate).score) continue;
      let i = out.length;
      while (i > 0 && value < (out[i - 1] as Candidate).score) i--;
      out.splice(i, 0, { r, from, to, lengthM, score: value });
      if (out.length > limit) out.pop();
    }
  return out;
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
    const route = deps.hikingRoutes.routes[c.r] as Route;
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
  // the stops to start from, with the walk to them
  const near = await deps.motis.stopsNear(from, START_WALK_S * deps.valhalla.walkSpeed, signal);
  const byName = new Map<string, (typeof near)[number]>();
  for (const s of near.sort((a, b) => distanceM(from, a) - distanceM(from, b)))
    if (!byName.has(s.name)) byName.set(s.name, s);
  const starts = [...byName.values()].slice(0, 10);
  if (!starts.length) return [];
  const [walks] = await deps.valhalla.matrix([from], starts, "pedestrian", signal);
  const first = starts
    .map((s, i) => ({ s, walkS: walks?.[i]?.timeS }))
    .filter(
      (x): x is { s: (typeof starts)[number]; walkS: number } =>
        x.walkS !== undefined && x.walkS <= START_WALK_S,
    )
    .sort((a, b) => a.walkS - b.walkS)
    .slice(0, START_STOPS);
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
    const rank = (min: number, max: number) =>
      rankedPairs(hikingRoutes, perRoute, min, max, minTravelS);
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

async function reachableRoutes(
  deps: HikesDeps,
  first: Array<{ s: { stopId: string }; walkS: number }>,
  time: Date,
  maxTravelS: number,
  signal?: AbortSignal,
) {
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
  // the routes those stops are on; one stop of a name per route (a station's platforms)
  const perRoute = new Map<number, Map<string, Access>>();
  for (const { stop, travelS } of reach.values())
    for (const { r, access } of deps.hikingRoutes.accessesOf(stop, travelS)) {
      const stops = perRoute.get(r) ?? new Map<string, Access>();
      const known = stops.get(stop.name);
      if (!known || (access.travelS ?? 0) < (known.travelS ?? 0)) stops.set(stop.name, access);
      perRoute.set(r, stops);
    }
  return perRoute;
}

function rankedPairs(
  routes: HikingRoutes,
  perRoute: Map<number, Map<string, Access>>,
  minS: number,
  maxS: number,
  minTravelS: number,
): Candidate[] {
  // each route's best candidate, then its second, then its third: as many routes as can be
  // in the ones timed
  const ranks: Candidate[][] = Array.from({ length: PER_ROUTE }, () => []);
  for (const [r, stops] of perRoute) {
    const penalty = networkPenalty(routes.routes[r]?.network);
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
      PER_ROUTE,
    );
    // a few per route: heights can make the best on the flat too long or too short
    for (const [i, c] of list.entries()) ranks[i]?.push(c);
  }
  return ranks.flatMap((rank) => rank.sort((a, b) => a.score - b.score)).slice(0, TIMED);
}

/**
 * Close to a town, the best-centred pairs can all be short walks between nearby stops.
 * Reserve one pair per half hour on the flat (2 km), then fill the remaining height lookups
 * in score order. Keep short pairs too: the climb can make them a full day's hike.
 */
function routeCandidates(ranked: Candidate[]): Candidate[] {
  if (ranked.length <= TIMED) return ranked;
  const byLength = new Map<number, Candidate>();
  for (const c of ranked) {
    const band = Math.floor(c.lengthM / (1800 * DIN_FLAT));
    if (!byLength.has(band)) byLength.set(band, c);
  }
  const chosen = new Set(byLength.values());
  for (const c of ranked) {
    if (chosen.size >= TIMED) break;
    chosen.add(c);
  }
  return ranked.filter((c) => chosen.has(c));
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
  const r = deps.hikingRoutes.routes.indexOf(route);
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
  const ranked = candidates(r, [...stops.values()], minS, maxS, (a, b) => {
    // the point within the stretch, near its middle
    const [x, y] = [Math.min(a.alongM, b.alongM), Math.max(a.alongM, b.alongM)];
    if (hit.alongM < x || hit.alongM > y) return Number.POSITIVE_INFINITY;
    return Math.abs((x + y) / 2 - hit.alongM) + a.offM + b.offM;
  })
    .filter((c) => c.from.alongM < c.to.alongM)
    .sort((a, b) => a.score - b.score);
  const list = routeCandidates(ranked);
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
