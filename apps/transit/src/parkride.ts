import { readFile } from "node:fs/promises";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { ceilMinutes } from "./access.ts";
import { TtlCache } from "./cache.ts";
import { extraInside, type StationExits } from "./exits.ts";
import { boxAround, distanceM, type LatLon, swapLatLon } from "./geo.ts";
import type { Motis, MotisLeg, MotisPlace, PlanOffset } from "./motis.ts";
import { type AccessSide, raceAbort, streetLeg } from "./plan.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Park and ride: drive to a car park tagged `park_ride` in OSM, walk to the stops near it,
 * and go on by public transport. Handed to MOTIS as offsets like the walks (ADR 0012), with
 * the drive and the walk put back into its answer. Only at the start of a trip: the car stays
 * at the car park. The car parks come from scripts/data/build-overlays.sh
 * (docs/data-sources/transit.md#park-and-ride).
 */

export interface CarPark {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** OSM park_ride=* (anything but no) */
  parkRide: boolean;
  /** OSM hiking=yes: a car park for hikers */
  hiking: boolean;
}

/** Straight-line speed (m/s) a drive can't beat: car parks farther away are not asked. */
const CAR_SPEED = 25;
/** Parking and walking off: added between the drive and the walk to the stop. */
export const PARK_S = 5 * 60;
/** Walks from the car park to stops this long at most. */
export const PARK_WALK_S = 10 * 60;
/** Car parks asked per plan (the nearest in a straight line): one walk each. */
const MAX_CAR_PARKS = 30;
/** Grid cells of the index, in degrees. */
const CELL = 0.1;

/** The car parks, by grid cell. */
export class CarParks {
  readonly size: number;
  private readonly cells = new Map<string, CarPark[]>();
  private readonly minRow = Number.POSITIVE_INFINITY;
  private readonly maxRow = Number.NEGATIVE_INFINITY;
  private readonly minCol = Number.POSITIVE_INFINITY;
  private readonly maxCol = Number.NEGATIVE_INFINITY;

  constructor(rows: CarPark[]) {
    this.size = rows.length;
    for (const r of rows) {
      const i = Math.floor(r.lat / CELL);
      const j = Math.floor(r.lon / CELL);
      this.minRow = Math.min(this.minRow, i);
      this.maxRow = Math.max(this.maxRow, i);
      this.minCol = Math.min(this.minCol, j);
      this.maxCol = Math.max(this.maxCol, j);
      const k = cellKey(i, j);
      const cell = this.cells.get(k);
      if (cell) cell.push(r);
      else this.cells.set(k, [r]);
    }
  }

  /** The file build-overlays.sh writes (a JSON array); missing or unreadable: none. */
  static async load(file: string): Promise<CarParks> {
    try {
      const rows = JSON.parse(await readFile(file, "utf8")) as unknown;
      if (!Array.isArray(rows)) return new CarParks([]);
      return new CarParks(rows.filter(isCarPark));
    } catch {
      return new CarParks([]);
    }
  }

  /** Car parks within `radiusM` of `p`, nearest first. */
  near(p: LatLon, radiusM: number): Array<CarPark & { distanceM: number }> {
    // Clip to the indexed grid. Near a pole the longitude range can be so wide that j++ stalls.
    const [south, west, north, east] = boxAround(p, radiusM);
    const i0 = Math.max(this.minRow, Math.floor(south / CELL));
    const i1 = Math.min(this.maxRow, Math.floor(north / CELL));
    const j0 = Math.max(this.minCol, Math.floor(west / CELL));
    const j1 = Math.min(this.maxCol, Math.floor(east / CELL));
    const out: Array<CarPark & { distanceM: number }> = [];
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (const c of this.cells.get(cellKey(i, j)) ?? []) {
          const d = distanceM(p, c);
          if (d <= radiusM) out.push({ ...c, distanceM: d });
        }
    return out.sort((a, b) => a.distanceM - b.distanceM);
  }
}

const cellKey = (i: number, j: number) => `${i},${j}`;

function isCarPark(r: unknown): r is CarPark {
  const c = r as CarPark;
  return (
    !!c &&
    typeof c.id === "string" &&
    typeof c.lat === "number" &&
    typeof c.lon === "number" &&
    Math.abs(c.lat) <= 90 &&
    Math.abs(c.lon) <= 180
  );
}

interface Chain {
  carPark: CarPark;
  driveS: number;
  walkS: number;
  walkM: number;
  /** Of `walkS`, what the way inside the station takes more (exits.ts). */
  insideS: number;
  totalS: number;
}

interface ParkRideDeps {
  motis: Motis;
  valhalla: Valhalla;
  carParks: CarParks;
  stationExits?: StationExits;
}

/** Only the times and distances to the stops. Each plan routes its own legs below. */
async function parkRideAccess(
  deps: ParkRideDeps,
  from: LatLon,
  near: CarPark[],
  maxDriveS: number,
  signal?: AbortSignal,
) {
  const [drives] = await deps.valhalla.matrix([from], near, "auto", signal);
  const reached = near
    .map((carPark, i) => ({ carPark, drive: drives?.[i] }))
    .filter(
      (
        r,
      ): r is {
        carPark: CarPark;
        drive: { timeS: number; distM: number };
      } => !!r.drive && r.drive.timeS <= maxDriveS,
    );
  if (!reached.length) return undefined;
  // per car park the stops a short walk away, by the walking times there
  const best = new Map<string, Chain>();
  let complete = true;
  await Promise.all(
    reached.map(async ({ carPark, drive }) => {
      const walkMax = Math.min(PARK_WALK_S, maxDriveS - drive.timeS);
      const stops = await deps.motis.stopsNear(carPark, walkMax * deps.valhalla.walkSpeed, signal);
      if (!stops.length) return;
      const [walks] = await deps.valhalla.matrix([carPark], stops, "pedestrian", signal);
      for (const [i, stop] of stops.entries()) {
        const w = walks?.[i];
        // A 400 leaves a whole matrix batch null. Use the other parks this time, but
        // don't keep a possibly incomplete answer. The drives above fit in one batch.
        if (!w) {
          complete = false;
          continue;
        }
        const { stationExits, valhalla } = deps;
        const insideS = extraInside(carPark, stop, stationExits, false, valhalla.walkSpeed);
        const walkS = w.timeS + insideS;
        if (walkS > walkMax) continue;
        const totalS = drive.timeS + PARK_S + walkS;
        const known = best.get(stop.stopId);
        if (!known || totalS < known.totalS)
          best.set(stop.stopId, {
            carPark,
            driveS: drive.timeS,
            walkS,
            walkM: w.distM,
            insideS,
            totalS,
          });
      }
    }),
  );
  return best.size ? { best, complete } : undefined;
}

interface Job {
  motis: Motis;
  valhalla: Valhalla;
  graph: Promise<number | undefined>;
  access: ReturnType<typeof parkRideAccess>;
  /** Stops the calculation, and lets no other request join it. */
  cancel: () => void;
  settled: boolean;
  /** How many requests want the result, and the timer that cancels when none does. */
  waiting: number;
  unwanted?: NodeJS.Timeout;
}

// The car park index is replaced on reload. MOTIS' map/stops uses the static timetable,
// whose swaps restart MOTIS and transit together. Road graph swaps can happen independently.
const accessByParks = new WeakMap<CarParks, TtlCache<Job>>();
const MAX_ACTIVE = 16;
let active = 0;
/**
 * Opening the full plan cancels the preview and asks again at the same moment. Work nobody
 * came back for by then is of no use (another start, the panel closed): its up to 31 matrices
 * would only hold up other plans.
 */
export const UNWANTED_MS = 500;
/**
 * When the work a request joined fails, it tries itself until this long after it came: the
 * apps wait 15 s for a plan, and one without park and ride must still reach them.
 */
export const JOINED_MS = 10_000;

/** Keeps the job running until the returned function is called. */
function want(job: Job): () => void {
  clearTimeout(job.unwanted);
  job.waiting++;
  return () => {
    job.waiting--;
    if (!job.waiting && !job.settled) job.unwanted = setTimeout(job.cancel, UNWANTED_MS);
  };
}

async function cachedAccess(deps: ParkRideDeps, from: LatLon, maxS: number, signal?: AbortSignal) {
  const maxDriveS = maxS - PARK_S;
  if (maxDriveS <= 0) return undefined;
  const { carParks, valhalla, motis } = deps;
  const near = carParks
    .near(from, maxDriveS * CAR_SPEED)
    .filter((c) => c.parkRide)
    .slice(0, MAX_CAR_PARKS);
  if (!near.length) return undefined;

  let cache = accessByParks.get(carParks);
  if (!cache) {
    cache = new TtlCache<Job>(32, 60_000);
    accessByParks.set(carParks, cache);
  }
  const abortable = <T>(p: Promise<T>) => (signal ? raceAbort(p, signal) : p);
  const calculate = (until?: AbortSignal) => parkRideAccess(deps, from, near, maxDriveS, until);
  // These matrices have no date_time. Valhalla disables current and predicted speeds
  // (including closures) for them. If that changes, they must no longer be shared.
  // Check the graph in parallel with a cold matrix. Only a hit waits for /status.
  const key = `${from.lat},${from.lon},${maxS},${valhalla.walkSpeed}`;
  const previous = cache.get(key);
  const graph = valhalla
    .status(AbortSignal.timeout(250))
    .then((s) => s.tileset_last_modified)
    .catch(() => undefined);
  if (previous?.valhalla === valhalla && previous.motis === motis) {
    const deadline = AbortSignal.timeout(JOINED_MS);
    const leave = want(previous);
    try {
      const [before, now] = await abortable(Promise.all([previous.graph, graph]));
      if (!now) return await abortable(calculate(signal));
      if (before === now && cache.get(key) === previous) {
        try {
          return await abortable(previous.access);
        } catch {
          signal?.throwIfAborted();
          const own = signal ? AbortSignal.any([signal, deadline]) : deadline;
          return await raceAbort(calculate(own), own);
        }
      }
    } finally {
      leave();
    }
  }

  // Let a cancelled preview go on for the full plan. Bound that work separately from
  // the cache: even eviction must not free a slot while the matrices are still running.
  if (active >= MAX_ACTIVE) return abortable(calculate(signal));
  const controller = new AbortController();
  const access = calculate(controller.signal);
  active++;
  const cancel = () => {
    if (cache.get(key) === job) cache.delete(key);
    controller.abort();
  };
  const job: Job = { motis, valhalla, graph, access, cancel, settled: false, waiting: 0 };
  cache.set(key, job);
  const settle = (complete: boolean) => {
    active--;
    job.settled = true;
    clearTimeout(job.unwanted);
    // incomplete or failed: the next request calculates it anew
    if (!complete) cancel();
  };
  access.then(
    (result) => settle(!!result?.complete),
    () => settle(false),
  );
  graph.then((version) => {
    // no other request can check the graph: don't offer it (the ones waiting keep it)
    if (!version && cache.get(key) === job) cache.delete(key);
  });
  const leave = want(job);
  try {
    return await abortable(access);
  } finally {
    leave();
  }
}

/**
 * The start side of a plan by park and ride: the stops within `maxS` of `from` by driving to
 * a P+R car park, parking and walking. Undefined when no P+R car park is in reach.
 */
export async function parkRideSide(
  deps: ParkRideDeps,
  from: LatLon,
  maxS: number,
  signal?: AbortSignal,
): Promise<AccessSide | undefined> {
  signal?.throwIfAborted();
  const result = await cachedAccess(deps, from, maxS, signal);
  if (!result) return undefined;
  const { best } = result;
  // Several departures often use the same car park and platform. Share only the street
  // routes within this plan (one signal), never the departures' times or stop details.
  const routes = new Map<string, ReturnType<Valhalla["route"]>>();
  const route: Valhalla["route"] = (a, b, costing) => {
    const key = `${costing}|${a.lat},${a.lon}|${b.lat},${b.lon}`;
    let pending = routes.get(key);
    if (!pending) {
      pending = deps.valhalla.route(a, b, costing, signal);
      routes.set(key, pending);
    }
    return pending;
  };
  return {
    offsets: [...best].map(
      ([stopId, c]): PlanOffset => ({ stopId, duration: ceilMinutes(c.totalS), mode: "CAR" }),
    ),
    legsFor: async (leg) => {
      if (leg.mode !== "CAR") return undefined;
      const chain = leg.to.stopId ? best.get(leg.to.stopId) : undefined;
      if (!chain) return undefined;
      return parkRideLegs(route, from, chain, leg);
    },
  };
}

/**
 * MOTIS' CAR leg (START → stop) as a drive to the car park and a walk from it, ending when
 * MOTIS' leg ends (the ride leaves then).
 */
async function parkRideLegs(
  route: Valhalla["route"],
  from: LatLon,
  c: Chain,
  leg: MotisLeg,
): Promise<MotisLeg[]> {
  const [drive, walk] = await Promise.all([
    route(from, c.carPark, "auto"),
    route(c.carPark, leg.to, "pedestrian"),
  ]);
  const shape = (
    a: LatLon,
    b: LatLon,
    r: { shape: string } | undefined,
  ): Array<[number, number]> => [
    [a.lat, a.lon],
    ...(r ? decodePolyline(r.shape, 6).map(swapLatLon) : []),
    [b.lat, b.lon],
  ];
  const walkS = walk ? walk.timeS + c.insideS : c.walkS;
  const driveS = drive?.timeS ?? c.driveS;
  const endMs = Date.parse(leg.endTime);
  const walkStart = endMs - walkS * 1000;
  const driveStart = walkStart - (PARK_S + driveS) * 1000;
  const carPark: MotisPlace = {
    name: c.carPark.name || "P+R",
    lat: c.carPark.lat,
    lon: c.carPark.lon,
    vertexType: "NORMAL",
  };
  return [
    streetLeg(
      "CAR",
      leg.from,
      carPark,
      driveStart,
      driveS,
      drive?.distM ?? distanceM(from, c.carPark),
      shape(from, c.carPark, drive),
    ),
    streetLeg(
      "WALK",
      carPark,
      leg.to,
      walkStart,
      walkS,
      walk?.distM ?? c.walkM,
      shape(c.carPark, leg.to, walk),
    ),
  ];
}
