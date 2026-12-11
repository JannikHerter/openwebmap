import { readFile } from "node:fs/promises";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { distanceM, type LatLon, METRES_PER_DEG_LAT, metresPerDegLon } from "./geo.ts";
import type { Motis } from "./motis.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Hikes by public transport (GLOSSARY.md: Stage; #179): which waymarked hiking routes a trip
 * from a place can reach, each as a Stage between two stops of a day's length, and the Stages
 * of one route picked on the map. The routes come from the region build
 * (scripts/data/hiking-routes.ts: one line per route relation); the stops a trip reaches from
 * MOTIS' one-to-all; the Stage's time is DIN 33466 with the heights from Valhalla. The client
 * makes a Stage the Tour of an Outing (ADR 0019).
 */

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
  ascentM: number;
  descentM: number;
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
/** Stages timed with heights (each one Valhalla request) per answer. */
const TIMED = 24;
/** Candidates per route timed in discovery, and Stages answered (one per route). */
const PER_ROUTE = 3;
const HIKES = 10;

const cellKey = (x: number, y: number) => (x + 20_000) * 40_000 + (y + 20_000);
/** A segment in a cell: its route and index in one small integer. */
const SEGMENT_BITS = 15;

/** DIN 33466: 4 km/h on the flat, 300 m up or 500 m down an hour; the longer plus half the shorter (web: outing.ts). */
export function din33466S(distanceM: number, ascentM: number, descentM: number): number {
  const flat = distanceM / 4000;
  const vertical = ascentM / 300 + descentM / 500;
  return Math.round((Math.max(flat, vertical) + Math.min(flat, vertical) / 2) * 3600);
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
  /**
   * The grid: each segment (route << SEGMENT_BITS | index) listed under every cell its box
   * touches, sorted by cell. `cellKeys` are the cells with segments, `starts` where each
   * one's run in `segments` begins (one more at the end).
   */
  private readonly cellKeys: Float64Array;
  private readonly starts: Uint32Array;
  private readonly segments: Int32Array;

  constructor(rows: HikingRouteRow[]) {
    this.routes = [];
    const keys: number[] = [];
    const segs: number[] = [];
    for (const r of rows) {
      if (typeof r?.id !== "string" || typeof r.line !== "string") continue;
      const points = decodePolyline(r.line, 5);
      // longer lines can't be addressed in a cell (none is: 1,000 km at ~100 m a point)
      if (points.length < 2 || points.length >= 1 << SEGMENT_BITS) continue;
      const coords = new Float32Array(points.flat());
      const along = new Float32Array(points.length);
      const route: Route = {
        id: r.id,
        name: r.name,
        ref: r.ref,
        network: r.network,
        coords,
        along,
      };
      for (let i = 1; i < points.length; i++)
        along[i] = (along[i - 1] as number) + distanceM(pointOf(route, i - 1), pointOf(route, i));
      const index = this.routes.length;
      this.byId.set(r.id, index);
      this.routes.push(route);
      for (let i = 1; i < points.length; i++) {
        const a = pointOf(route, i - 1);
        const b = pointOf(route, i);
        for (
          let x = Math.floor(Math.min(a.lon, b.lon) / CELL);
          x <= Math.floor(Math.max(a.lon, b.lon) / CELL);
          x++
        )
          for (
            let y = Math.floor(Math.min(a.lat, b.lat) / CELL);
            y <= Math.floor(Math.max(a.lat, b.lat) / CELL);
            y++
          ) {
            keys.push(cellKey(x, y));
            segs.push((index << SEGMENT_BITS) | i);
          }
      }
    }
    const order = Uint32Array.from(keys.keys()).sort(
      (a, b) => (keys[a] as number) - (keys[b] as number),
    );
    this.segments = Int32Array.from(order, (i) => segs[i] as number);
    const cellKeys: number[] = [];
    const starts: number[] = [];
    for (const [n, i] of order.entries()) {
      const k = keys[i] as number;
      if (cellKeys[cellKeys.length - 1] !== k) {
        cellKeys.push(k);
        starts.push(n);
      }
    }
    starts.push(order.length);
    this.cellKeys = Float64Array.from(cellKeys);
    this.starts = Uint32Array.from(starts);
  }

  /** The segments listed under a cell. */
  private cell(key: number): Int32Array {
    let lo = 0;
    let hi = this.cellKeys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const k = this.cellKeys[mid] as number;
      if (k === key) return this.segments.subarray(this.starts[mid], this.starts[mid + 1]);
      if (k < key) lo = mid + 1;
      else hi = mid - 1;
    }
    return this.segments.subarray(0, 0);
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
    const dx = radiusM / metresPerDegLon(p.lat);
    const dy = radiusM / METRES_PER_DEG_LAT;
    const seen = new Set<number>();
    for (let x = Math.floor((p.lon - dx) / CELL); x <= Math.floor((p.lon + dx) / CELL); x++)
      for (let y = Math.floor((p.lat - dy) / CELL); y <= Math.floor((p.lat + dy) / CELL); y++)
        for (const segment of this.cell(cellKey(x, y))) {
          if (seen.has(segment)) continue;
          seen.add(segment);
          const r = segment >> SEGMENT_BITS;
          const hit = nearestOnSegment(
            p,
            this.routes[r] as Route,
            segment & ((1 << SEGMENT_BITS) - 1),
          );
          const best = out.get(r);
          if (hit.offM <= radiusM && (!best || hit.offM < best.offM)) out.set(r, hit);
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

  static async load(file: string): Promise<HikingRoutes> {
    try {
      const data = JSON.parse(await readFile(file, "utf8")) as { routes?: HikingRouteRow[] };
      return new HikingRoutes(Array.isArray(data.routes) ? data.routes : []);
    } catch {
      return new HikingRoutes([]);
    }
  }
}

function nearestOnSegment(p: LatLon, route: Route, i: number): { alongM: number; offM: number } {
  const a = pointOf(route, i - 1);
  const b = pointOf(route, i);
  const kx = metresPerDegLon(p.lat);
  const ax = (a.lon - p.lon) * kx;
  const ay = (a.lat - p.lat) * METRES_PER_DEG_LAT;
  const bx = (b.lon - p.lon) * kx;
  const by = (b.lat - p.lat) * METRES_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  const offM = Math.hypot(ax + t * dx, ay + t * dy);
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
 * The pairs of stops on one route whose stretch on the flat is no longer than `maxS` and not
 * much shorter than `minS` (heights only make a hike longer: DIN decides after). `score`:
 * the smaller, the better.
 */
export function candidates(
  r: number,
  accesses: Access[],
  minS: number,
  maxS: number,
  score: (from: Access, to: Access, lengthM: number) => number,
): Candidate[] {
  const out: Candidate[] = [];
  for (const from of accesses)
    for (const to of accesses) {
      if (from.stopId === to.stopId) continue;
      const lengthM = Math.abs(to.alongM - from.alongM);
      const flatS = lengthM / DIN_FLAT;
      // DIN with heights is up to ~1.5x the flat time on a hilly route
      if (flatS > maxS || flatS < minS / 1.5) continue;
      out.push({ r, from, to, lengthM, score: score(from, to, lengthM) });
    }
  return out;
}

/** The candidates timed with heights (DIN 33466); those within [minS, maxS], best first. */
async function timed(
  routes: HikingRoutes,
  valhalla: Valhalla,
  list: Candidate[],
  minS: number,
  maxS: number,
  signal?: AbortSignal,
): Promise<Stage[]> {
  const stages = await Promise.all(
    list.slice(0, TIMED).map(async (c) => {
      const route = routes.routes[c.r] as Route;
      const line = routes.slice(route, c.from.alongM, c.to.alongM);
      const heights = await valhalla.heights(line, HEIGHT_STEP_M, signal).catch(() => []);
      const { ascentM, descentM } = climb(heights);
      const hikeS = din33466S(c.lengthM, ascentM, descentM);
      const stage: Stage = {
        route: { id: route.id, name: route.name, ref: route.ref, network: route.network },
        from: c.from,
        to: c.to,
        lengthM: Math.round(c.lengthM),
        ascentM,
        descentM,
        hikeS,
        shape: encodeLine(line),
      };
      return stage;
    }),
  );
  return stages.filter((s) => s.hikeS >= minS && s.hikeS <= maxS);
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
  hikingRoutes: HikingRoutes;
}

/** Stops this close along a route are one place (a village's stops). */
const SAME_PLACE_M = 1000;

/** Spacing of the circles a route's stops are looked up in (stagesOfRoute). */
const SAMPLE_M = 2500;

/** Stops a trip starts from: the nearest ones (one per name) within this walk. */
const START_WALK_S = 20 * 60;
const START_STOPS = 2;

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
      if (!known || travelS < known.travelS)
        reach.set(r.stop.stopId, {
          stop: { stopId: r.stop.stopId, name: r.stop.name, lat: r.stop.lat, lon: r.stop.lon },
          travelS,
        });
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
  const best: Candidate[] = [];
  for (const [r, stops] of perRoute) {
    const network = deps.hikingRoutes.routes[r]?.network;
    const list = candidates(
      r,
      [...stops.values()],
      minS,
      maxS,
      (a, b, lengthM) =>
        // there + back, the bigger networks a little ahead; a stretch shorter than asked on
        // the flat only counts with heights: behind those that are long enough already
        (a.travelS ?? 0) +
        (b.travelS ?? 0) +
        networkPenalty(network) +
        2 * Math.max(0, minS - lengthM / DIN_FLAT),
    )
      // from the stop reached first: the Return from the other end is the longer trip
      .filter((c) => (c.from.travelS ?? 0) <= (c.to.travelS ?? 0))
      .filter((c) => (c.from.travelS ?? 0) >= minTravelS)
      .sort((a, b) => a.score - b.score);
    // a few per route: heights can make the best on the flat too long or too short
    best.push(...list.slice(0, PER_ROUTE));
  }
  best.sort((a, b) => a.score - b.score);
  const stages = await timed(deps.hikingRoutes, deps.valhalla, best, minS, maxS, signal);
  const seen = new Set<string>();
  return stages.filter((s) => !seen.has(s.route.id) && seen.add(s.route.id)).slice(0, HIKES);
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
  const list = candidates(r, [...stops.values()], minS, maxS, (a, b) => {
    // the point within the stretch, near its middle
    const [x, y] = [Math.min(a.alongM, b.alongM), Math.max(a.alongM, b.alongM)];
    if (hit.alongM < x || hit.alongM > y) return Number.POSITIVE_INFINITY;
    return Math.abs((x + y) / 2 - hit.alongM) + a.offM + b.offM;
  })
    .filter((c) => Number.isFinite(c.score) && c.from.alongM < c.to.alongM)
    .sort((a, b) => a.score - b.score);
  // a village's stops are one place: Stages from and to the same places once
  const out: Stage[] = [];
  for (const stage of await timed(deps.hikingRoutes, deps.valhalla, list, minS, maxS, signal)) {
    const same = (a: Access, b: Access) => Math.abs(a.alongM - b.alongM) < SAME_PLACE_M;
    if (out.some((o) => same(o.from, stage.from) && same(o.to, stage.to))) continue;
    out.push(stage);
    if (out.length >= 3) break;
  }
  return out;
}
