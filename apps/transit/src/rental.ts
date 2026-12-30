import { decodePolyline } from "@openwebmap/shared/polyline";
import { ceilMinutes, type WalkAccess } from "./access.ts";
import { extraInside } from "./exits.ts";
import type { Circle, GbfsStore, GbfsView } from "./gbfs/store.ts";
import type { Pickup, ReturnStation } from "./gbfs/types.ts";
import { distanceM, type LatLon, nearDistanceM, swapLatLon } from "./geo.ts";
import type { Motis, MotisItinerary, MotisLeg, MotisPlace, MotisStop } from "./motis.ts";
import { type AccessSide, streetLeg } from "./plan.ts";
import { RentalPathCache, type RentalPaths } from "./rental-paths.ts";
import { type ExpansionTree, type Reach, SNAP_SLACK_M, type TreePaths } from "./tree.ts";
import { type Costing, Limiter, type Valhalla, ValhallaError } from "./valhalla.ts";

/**
 * Shared bikes, scooters and cars (GBFS) before, after or instead of public transport, as
 * MOTIS' street router (osr) did it: walk to a vehicle or station, ride, return it where the
 * operator allows that, walk on. osr searched every combination on its own street graph; we
 * take the promising vehicles (per operator the nearest few and the nearest per direction),
 * get one Valhalla tree per vehicle or return point (bikes, scooters) or a few point-to-point
 * times (cars), and combine.
 *
 * Times follow osr's sharing profiles: 1.2 m/s on foot, 4.2 m/s on bikes and scooters,
 * Valhalla's car speeds for cars, 30 s to unlock and 30 s to return.
 */

function logFailure(what: string, e: unknown): void {
  console.error(
    `${new Date().toISOString()} sharing: a Valhalla ${what} failed:`,
    e instanceof Error ? e.message : e,
  );
}

/** osr's kStartSwitchPenalty / kEndSwitchPenalty (seconds). */
export const SWITCH_S = 30;
/** A vehicle must leave time for a ride of at least this. */
const MIN_RIDE_S = 60;
/** Pickups per operator/vehicle type: the nearest few plus the nearest per direction. */
const NEAREST_PER_GROUP = 3;
const SECTORS = 8;
/** Ride trees per trip side at most (each is one Valhalla expansion). */
const MAX_TREES = 16;
/** Walking between a return station or vehicle and a stop: at most this far (crow-fly). */
const NEAR_STOP_M = 500;
/** Walking estimate before the exact walk is known: crow-fly × this. */
const DETOUR = 1.4;
/** Upper bound for shared cars (m/s), only to find the cars and stations worth asking about. */
const CAR_SPEED = 14;
/** Cars per operator considered at the destination side / for a direct trip. */
const MAX_CARS = 12;
/** Return stations per operator near the destination. */
const MAX_RETURN_STATIONS = 3;
/**
 * Ride trees from (to) points this close share one tree: the other point rides the rest on
 * top, crow-fly × DETOUR (≤ ~30 s). Vehicles of several operators stand at the same corners.
 */
const SHARE_TREE_M = 100;

type Pts = Array<[number, number]>;

/** A walk or ride with its time, length and (possibly lazily routed) geometry. */
interface Path {
  timeS: number;
  distM: number;
  shape(signal?: AbortSignal): Promise<Pts>;
}

/** A vehicle or station near O with the walk there. */
interface NearPickup {
  pickup: Pickup;
  walkS: number;
  walk: Path;
}

/** One way to a stop (start side), from a stop (destination side) or the whole trip. */
interface Chain {
  pickup: Pickup;
  /** to the vehicle */
  walk1: Path;
  /** pickup → drop point (without unlocking and returning) */
  ride: Path;
  /** a return station, or undefined for a free-floating end */
  station?: ReturnStation;
  /** a free-floating end short of the destination (outside a no-parking zone) */
  dropAt?: LatLon;
  /** from the drop point on; undefined: the ride ends where the walk would */
  walk2?: Path;
  totalS: number;
}

/**
 * How far a vehicle can still go. Feeds report 0 for bikes without a motor (nextbike), so a
 * range only counts for motorised vehicles, and only when it is positive.
 */
function rangeOf(p: Pickup): number {
  const r = p.maxRangeMeters;
  return r !== undefined && r > 0 && p.rental.propulsionType !== "HUMAN"
    ? r
    : Number.POSITIVE_INFINITY;
}

/**
 * A ride is only worth it when it beats walking the same distance, unlocking and returning
 * included. MOTIS got that from its exact search on one graph; here walks and rides come
 * from different trees, whose small differences could otherwise let a 20 m "ride" win.
 */
export function worthRiding(ride: { timeS: number; distM: number }, walkSpeed: number): boolean {
  return ride.timeS + 2 * SWITCH_S < ride.distM / walkSpeed;
}

/**
 * The latest arrival at (from) a stop that still counts: within `maxS`, and in fewer whole
 * minutes than walking all the way.
 */
function latestS(walk: WalkAccess, stop: MotisStop, maxS: number): number {
  const w = walk.stops.get(stop.stopId);
  return w ? Math.min(maxS, ceilMinutes(w.timeS) - 60) : maxS;
}

/** How far a bike gets at most, as the crow flies, with some room. */
const bikeRadiusM = (maxS: number, bikeSpeed: number) => maxS * bikeSpeed * 1.2;

function costingOf(p: Pickup): Costing {
  return p.formFactor === "CAR" ? "auto" : "bicycle";
}

/** Vehicles that are interchangeable for planning: same operator, type and return rules. */
function groupKey(p: Pickup): string {
  return `${p.feedId}\u0000${p.vehicleTypeId}\u0000${p.returnConstraint}\u0000${p.kind}`;
}

function bearingSector(from: LatLon, to: LatLon): number {
  const r = Math.PI / 180;
  const y = Math.sin((to.lon - from.lon) * r) * Math.cos(to.lat * r);
  const x =
    Math.cos(from.lat * r) * Math.sin(to.lat * r) -
    Math.sin(from.lat * r) * Math.cos(to.lat * r) * Math.cos((to.lon - from.lon) * r);
  const deg = (((Math.atan2(y, x) / r) % 360) + 360) % 360;
  return Math.floor(deg / (360 / SECTORS)) % SECTORS;
}

/**
 * The pickups worth a closer look: per operator/vehicle type the nearest few on foot and the
 * nearest in each direction, at most `max` overall (nearest first).
 */
export function choosePickups<T extends { pickup: Pickup; walkS: number }>(
  origin: LatLon,
  candidates: T[],
  max = MAX_TREES,
): T[] {
  const groups = new Map<string, T[]>();
  for (const c of candidates) {
    const k = groupKey(c.pickup);
    const g = groups.get(k);
    if (g) g.push(c);
    else groups.set(k, [c]);
  }
  // per group in order of preference: the nearest few, then the nearest per direction
  const lists: T[][] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => a.walkS - b.walkS);
    const list = g.slice(0, NEAREST_PER_GROUP);
    const seen = new Set<number>(list.map((c) => bearingSector(origin, c.pickup)));
    for (const c of g.slice(NEAREST_PER_GROUP)) {
      const s = bearingSector(origin, c.pickup);
      if (seen.has(s)) continue;
      seen.add(s);
      list.push(c);
    }
    lists.push(list);
  }
  // round robin over the groups, so that no operator or vehicle type is left out when there
  // are more than `max` (one fleet with many vehicles nearby would otherwise take all)
  lists.sort((a, b) => (a[0]?.walkS ?? 0) - (b[0]?.walkS ?? 0));
  const chosen: T[] = [];
  for (let k = 0; chosen.length < max; k++) {
    let any = false;
    for (const list of lists) {
      const c = list[k];
      if (!c) continue;
      any = true;
      if (chosen.length < max) chosen.push(c);
    }
    if (!any) break;
  }
  return chosen.sort((a, b) => a.walkS - b.walkS);
}

const placeOf = (name: string, p: LatLon, extra: Partial<MotisPlace> = {}): MotisPlace => ({
  name,
  lat: p.lat,
  lon: p.lon,
  vertexType: "NORMAL",
  ...extra,
});

const straight = (a: LatLon, b: LatLon): Pts => [
  [a.lat, a.lon],
  [b.lat, b.lon],
];

function treePath(tree: TreePaths, reach: Reach, point: LatLon): Path {
  return {
    timeS: reach.timeS,
    distM: reach.distM,
    shape: async () => tree.path(reach, point),
  };
}

/** A walk to or from a platform, with what the way inside the station takes more. */
const withInside = (path: Path, insideS: number): Path =>
  insideS ? { ...path, timeS: path.timeS + insideS } : path;

/**
 * Bike trees for one trip side, shared between points within SHARE_TREE_M of each other.
 * `get` returns the tree and how much to add to its times for the actual point.
 */
class TreeShare<P extends LatLon, T> {
  private readonly reps: Array<{ at: P; tree: T }> = [];
  private readonly make: (at: P, budgetS: number) => T;
  private readonly speed: number;
  private readonly max: number;

  constructor(make: (at: P, budgetS: number) => T, speed: number, max: number) {
    this.make = make;
    this.speed = speed;
    this.max = max;
  }

  /** Call in order of decreasing budget: a shared tree has the first caller's budget. */
  get(at: P, budgetS: number): { tree: T; rep: P; extraS: number; extraM: number } | undefined {
    for (const r of this.reps) {
      const d = distanceM(r.at, at);
      if (d <= SHARE_TREE_M)
        return { tree: r.tree, rep: r.at, extraS: (d * DETOUR) / this.speed, extraM: d * DETOUR };
    }
    if (this.reps.length >= this.max) return undefined;
    const tree = this.make(at, budgetS);
    this.reps.push({ at, tree });
    return { tree, rep: at, extraS: 0, extraM: 0 };
  }
}

/** A path from a shared tree, with the bit between the point and the tree's origin added. */
function sharedPath(
  base: Path,
  point: LatLon,
  extraS: number,
  extraM: number,
  before: boolean,
): Path {
  if (extraS === 0) return base;
  return {
    timeS: base.timeS + extraS,
    distM: base.distM + extraM,
    shape: async (signal) => {
      const pts = await base.shape(signal);
      const p: [number, number] = [point.lat, point.lon];
      return before ? [p, ...pts] : [...pts, p];
    },
  };
}

export interface RentalTripInput {
  from: LatLon;
  to: LatLon;
  walkFrom?: WalkAccess;
  walkTo?: WalkAccess;
  pre: boolean;
  post: boolean;
  direct: boolean;
  preMaxS: number;
  postMaxS: number;
  directMaxS: number;
  time: Date;
  arriveBy: boolean;
  /** Only vehicles of these feeds; without it of all. */
  feeds?: (feedId: string) => boolean;
  signal?: AbortSignal;
}

export interface RentalTrip {
  start?: AccessSide;
  dest?: AccessSide;
  direct: MotisItinerary[];
}

/** Where a vehicle of one group can be returned near the destination, and how to get there. */
interface DestTarget {
  at: LatLon;
  station?: ReturnStation;
  /** from the drop point to X on foot */
  walk?: Path;
  walkS: number;
  /** No ride from there to this target takes less (destination side only). */
  leastRideS?: (p: Pickup) => number;
  /** ride time from a pickup of the group to this target (destination side only) */
  rideFrom?: (p: Pickup) => Path | undefined;
  costing: Costing;
}

export class RentalPlanner {
  private readonly store: Pick<GbfsStore, "freshen" | "near">;
  private readonly motis: Motis;
  private readonly valhalla: Valhalla;
  private readonly gate: Limiter;
  private readonly paths: RentalPathCache;

  constructor(
    store: Pick<GbfsStore, "freshen" | "near">,
    motis: Motis,
    valhalla: Valhalla,
    concurrency = 3,
  ) {
    this.store = store;
    this.motis = motis;
    this.valhalla = valhalla;
    this.paths = new RentalPathCache(valhalla);
    this.gate = new Limiter(concurrency);
  }

  /**
   * A plan with shared vehicles holds a few dozen trees (~1–6 MB each) while it is computed:
   * at most `gate` of them at once (the rest wait). One that isn't `wanted` any more when its turn
   * comes fails without having asked Valhalla for anything. Once begun it goes on: the apps cancel
   * the quick plan just before they ask for the full one of the same trip, which then joins it.
   */
  async plan(q: RentalTripInput, wanted: () => boolean = () => true): Promise<RentalTrip> {
    const reach = this.reach(q);
    // (outside the gate: a publisher that doesn't answer must not hold up plans elsewhere)
    await this.store.freshen(reach, q.feeds);
    return this.gate.run(async () => {
      if (!wanted()) throw new Error("nobody waits for this plan any more");
      const near = await this.store.near(reach, q.feeds);
      return new TripPlan(near, this.motis, this.valhalla, this.paths).plan(q);
    });
  }

  /** Where the plan looks for vehicles: pickupsByWalk() around O, destTargets() around X. */
  private reach(q: RentalTripInput): Circle[] {
    const circles: Circle[] = [];
    const { walkSpeed, bikeSpeed } = this.valhalla;
    const fromS = Math.max(q.pre ? q.preMaxS : 0, q.direct ? q.directMaxS : 0);
    if (q.walkFrom && fromS) circles.push({ ...q.walkFrom.point, radiusM: fromS * walkSpeed });
    const toS = Math.max(q.post ? q.postMaxS : 0, q.direct ? q.directMaxS : 0);
    if (q.walkTo && toS)
      circles.push(
        { ...q.walkTo.point, radiusM: bikeRadiusM(toS, bikeSpeed) },
        { ...q.walkTo.point, radiusM: toS * CAR_SPEED, cars: true },
      );
    return circles;
  }
}

/** Like `Promise.all`, but a failure waits for the others to end: they hold trees as well. */
async function allDone<T extends readonly unknown[]>(
  jobs: T,
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  await Promise.allSettled(jobs);
  return Promise.all(jobs);
}

/** One plan, with the vehicles as they were when it began. */
class TripPlan {
  private readonly store: GbfsView;
  private readonly motis: Motis;
  private readonly valhalla: Valhalla;
  private readonly paths: RentalPathCache;
  /** (weak: a tree that no ride uses can go while the plan waits for MOTIS) */
  private readonly snaps = new WeakMap<ExpansionTree, Map<string, Reach | undefined>>();

  constructor(store: GbfsView, motis: Motis, valhalla: Valhalla, paths: RentalPathCache) {
    this.store = store;
    this.motis = motis;
    this.valhalla = valhalla;
    this.paths = paths;
  }

  async plan(asked: RentalTripInput): Promise<RentalTrip> {
    // when one side fails the other one stops too, and is awaited (`allDone`)
    const failed = new AbortController();
    const signal = asked.signal ? AbortSignal.any([asked.signal, failed.signal]) : failed.signal;
    const q = { ...asked, signal };
    const orStop = <T>(side: Promise<T>) =>
      side.catch((e: unknown) => {
        failed.abort(e);
        throw e;
      });
    const load = this.paths.forPlan(q.signal);
    const paths: RentalPaths = (...args) => this.tryTree(() => load(...args), q.signal);
    const { walkFrom } = q;
    const near =
      q.pre && walkFrom ? this.pickupsByWalk(walkFrom, q.preMaxS - 2 * SWITCH_S - MIN_RIDE_S) : [];
    const directNear = q.direct && walkFrom ? this.pickupsByWalk(walkFrom, q.directMaxS) : [];
    const toX = async (): Promise<[AccessSide | undefined, MotisItinerary[]]> => {
      if (!(q.post || q.direct) || !q.walkTo) return [undefined, []];
      const targets = await this.destTargets(
        q.walkTo,
        q.post ? q.postMaxS : 0,
        q.direct ? q.directMaxS : 0,
        directNear.map((n) => n.pickup),
        q.signal,
      );
      return allDone([
        q.post
          ? orStop(this.destSide(q.walkTo, targets, q.postMaxS, paths, q.signal))
          : Promise.resolve(undefined),
        q.direct && q.walkFrom
          ? orStop(this.directTrips(q, directNear, targets))
          : Promise.resolve([]),
      ]);
    };
    const [start, [dest, direct]] = await allDone([
      q.pre && q.walkFrom
        ? orStop(this.startSide(q.walkFrom, near, q.preMaxS, paths, q.signal))
        : Promise.resolve(undefined),
      orStop(toX()),
    ]);
    return { ...(start ? { start } : {}), ...(dest ? { dest } : {}), direct };
  }

  /**
   * Which of our stops MOTIS' leg means: the same, or (MOTIS hands a parent station on to
   * its platforms) one with the same parent.
   */
  private chosenStop(place: MotisPlace, best: Map<string, Chain>): string | undefined {
    const id = place.stopId;
    if (id && best.has(id)) return id;
    const parent = (place as { parentId?: string }).parentId;
    if (parent && best.has(parent)) return parent;
    return undefined;
  }

  /**
   * Leaves out chains whose ride crosses a zone the operator doesn't allow riding through
   * (geofencing `ride_through_allowed`; osr blocked those nodes). Checked on the ride's
   * path every ~50 m.
   */
  private async ridesAllowed<K>(chains: Map<K, Chain>, signal?: AbortSignal): Promise<void> {
    const memo = new Map<Path, boolean>();
    for (const [k, c] of chains) {
      let ok = memo.get(c.ride);
      if (ok === undefined) {
        ok = this.rideAllowed(c.pickup, await c.ride.shape(signal));
        memo.set(c.ride, ok);
      }
      if (!ok) chains.delete(k);
    }
  }

  private rideAllowed(p: Pickup, pts: Pts): boolean {
    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1] as [number, number];
      const b = pts[i] as [number, number];
      const len = nearDistanceM({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
      for (let at = 50 - carry; at < len; at += 50) {
        const t = at / len;
        const lat = a[0] + t * (b[0] - a[0]);
        const lon = a[1] + t * (b[1] - a[1]);
        if (!this.store.rideThroughAllowed(p.feedId, p.vehicleTypeId, lat, lon)) return false;
      }
      carry = (carry + len) % 50;
    }
    return true;
  }

  /** A Valhalla tree, or undefined when there is none or it would be too big to use. */
  private async tryTree<T>(load: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    try {
      return await load();
    } catch (e) {
      // one tree less, not a failed plan (too big, a Valhalla error or timeout)
      if (signal?.aborted) throw e;
      if (!(e instanceof ValhallaError && e.status === 413)) logFailure("tree", e);
      return undefined;
    }
  }

  /** Point-to-point times; failures count as "no way" (logged). */
  private async matrix(
    sources: LatLon[],
    targets: LatLon[],
    costing: Costing,
    signal?: AbortSignal,
  ): Promise<Array<Array<{ timeS: number; distM: number } | null>>> {
    try {
      return await this.valhalla.matrix(sources, targets, costing, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      logFailure("matrix", e);
      return sources.map(() => targets.map(() => null));
    }
  }

  /** A routed path between two points, its geometry fetched only when a leg needs it. */
  private lazyRoute(a: LatLon, b: LatLon, costing: Costing, timeS: number, distM: number): Path {
    let shape: Promise<Pts> | undefined;
    return {
      timeS,
      distM,
      shape: (signal) => {
        shape ??= this.valhalla
          .route(a, b, costing, signal)
          .then(
            (r) =>
              (r
                ? [[a.lat, a.lon], ...decodePolyline(r.shape, 6).map(swapLatLon), [b.lat, b.lon]]
                : straight(a, b)) as Pts,
          )
          .catch(() => straight(a, b));
        return shape;
      },
    };
  }

  /** Where a vehicle is on a tree, looked up once for all that stand on the same spot. */
  private snap(tree: ExpansionTree, { lat, lon }: LatLon): Reach | undefined {
    const known = this.snaps.get(tree) ?? new Map<string, Reach | undefined>();
    this.snaps.set(tree, known);
    const at = `${lat},${lon}`;
    if (!known.has(at)) known.set(at, tree.snap(lat, lon));
    return known.get(at);
  }

  /** Pickups around O with the walk there from O's tree. */
  private pickupsByWalk(walk: WalkAccess, maxS: number): NearPickup[] {
    const out: NearPickup[] = [];
    const { lat, lon } = walk.point;
    for (const pickup of this.store.pickupsNear(lat, lon, maxS * this.valhalla.walkSpeed)) {
      if (pickup.returnConstraint === "ROUNDTRIP_STATION") continue;
      const reach = this.snap(walk.tree, pickup);
      if (!reach || reach.timeS > maxS) continue;
      out.push({ pickup, walkS: reach.timeS, walk: treePath(walk.tree, reach, pickup) });
    }
    return out;
  }

  /** What the way inside the station takes more, between a stop and a place near it. */
  private insideS(
    { exits, reverse }: WalkAccess,
    at: LatLon,
    stop: MotisStop,
    speed?: number,
  ): number {
    return extraInside(at, stop, exits, reverse, this.valhalla.walkSpeed, speed);
  }

  // ---- start side: O → walk → pickup → ride → stop (or station → walk → stop) ----------

  private async startSide(
    walk: WalkAccess,
    near: NearPickup[],
    maxS: number,
    paths: RentalPaths,
    signal?: AbortSignal,
  ): Promise<AccessSide | undefined> {
    if (!near.length) return undefined;
    const chosen = choosePickups(walk.point, near);
    const bikeRadius = bikeRadiusM(maxS, this.valhalla.bikeSpeed);
    const stops = await this.motis.stopsNear(walk.point, bikeRadius, signal);
    const best = new Map<string, Chain>();
    const consider = (stop: MotisStop, found: Chain) => {
      // without a station the ride goes on to the exit
      const insideS = found.station
        ? this.insideS(walk, found.station, stop)
        : this.insideS(walk, found.pickup, stop, this.valhalla.bikeSpeed);
      const onFoot = { timeS: 0, distM: 0, shape: async () => straight(stop, stop) };
      const c = insideS
        ? {
            ...found,
            walk2: withInside(found.walk2 ?? onFoot, insideS),
            totalS: found.totalS + insideS,
          }
        : found;
      // only where it beats walking there
      if (c.totalS > latestS(walk, stop, maxS)) return;
      if (!worthRiding(c.ride, this.valhalla.walkSpeed)) return;
      const prev = best.get(stop.stopId);
      if (!prev || c.totalS < prev.totalS) best.set(stop.stopId, c);
    };
    // geofencing checks, per vehicle kind and stop (vehicles of one operator share them)
    const ends = new Map<string, boolean>();
    const endsAt = (p: Pickup, stop: MotisStop) => {
      const k = `${p.feedId}\u0000${p.vehicleTypeId}\u0000${stop.stopId}`;
      let v = ends.get(k);
      if (v === undefined) {
        v = this.store.canEndRide(p.feedId, p.vehicleTypeId, stop.lat, stop.lon);
        ends.set(k, v);
      }
      return v;
    };
    // Collect all the stops and stations needed on each shared tree before loading it.
    const bikeTrees = new TreeShare(
      (at: Pickup, budget) => {
        const index = new Map<string, number>();
        const targets: (MotisStop | ReturnStation)[] = [];
        let result: ReturnType<RentalPaths> | undefined;
        return {
          add(key: string, p: MotisStop | ReturnStation) {
            if (!index.has(key)) index.set(key, targets.push(p) - 1);
            return index.get(key) as number;
          },
          load: () => (result ??= paths(at, "bicycle", budget, false, targets)),
        };
      },
      this.valhalla.bikeSpeed,
      MAX_TREES,
    );
    // per return station the best way there; the walk on to the stops comes after
    const viaStation = new Map<string, { chain: Chain; arriveS: number }>();
    const reachStation = (c: Omit<Chain, "totalS">, arriveS: number) => {
      if (arriveS >= maxS || !worthRiding(c.ride, this.valhalla.walkSpeed)) return;
      const id = `${c.station?.feedId}\u0000${c.station?.stationId}`;
      const prev = viaStation.get(id);
      if (!prev || arriveS < prev.arriveS)
        viaStation.set(id, { arriveS, chain: { ...c, totalS: arriveS } });
    };
    const jobs = chosen.map(({ pickup, walkS, walk: walk1 }) => {
      const budget = maxS - walkS - 2 * SWITCH_S;
      if (budget < MIN_RIDE_S) return undefined;
      const range = rangeOf(pickup);
      const radius = pickup.formFactor === "CAR" ? budget * CAR_SPEED : bikeRadius;
      const stations = this.store.returnStationsNear(
        pickup.feedId,
        pickup.vehicleTypeId,
        walk.point.lat,
        walk.point.lon,
        radius,
      );
      if (pickup.formFactor === "CAR") {
        // cars: a few point-to-point times to the return stations (no free-floating end at
        // stops: shared cars end in parking areas, which we don't know)
        const st = stations.slice(0, 50);
        return async () => {
          const m = await this.matrix([pickup], st, "auto", signal);
          st.forEach((s, i) => {
            const r = m[0]?.[i];
            if (!r || r.distM > range) return;
            reachStation(
              {
                pickup,
                walk1,
                ride: this.lazyRoute(pickup, s, "auto", r.timeS, r.distM),
                station: s,
              },
              walkS + SWITCH_S + r.timeS + SWITCH_S,
            );
          });
        };
      }
      const share = bikeTrees.get(pickup, budget);
      if (!share) return undefined;
      const reachM = budget * this.valhalla.bikeSpeed * 1.2 + SHARE_TREE_M;
      const nearbyStops =
        pickup.returnConstraint === "NONE"
          ? stops
              .filter((s) => nearDistanceM(share.rep, s) <= reachM)
              .map((stop) => ({ stop, i: share.tree.add(stop.stopId, stop) }))
          : [];
      const nearbyStations = stations
        .filter((s) => nearDistanceM(share.rep, s) <= reachM)
        .map((s) => ({ s, i: share.tree.add(`station:${s.feedId}:${s.stationId}`, s) }));
      return async () => {
        const batch = await share.tree.load();
        if (!batch) return;
        const { tree, reaches } = batch;
        const ridePath = (r: Reach, to: LatLon) =>
          sharedPath(treePath(tree, r, to), pickup, share.extraS, share.extraM, true);
        for (const { stop, i } of nearbyStops) {
          const r = reaches[i];
          if (!r || r.distM + share.extraM > range) continue;
          if (!endsAt(pickup, stop)) continue;
          consider(stop, {
            pickup,
            walk1,
            ride: ridePath(r, stop),
            totalS: walkS + SWITCH_S + r.timeS + share.extraS + SWITCH_S,
          });
        }
        for (const { s, i } of nearbyStations) {
          const r = reaches[i];
          if (!r || r.distM + share.extraM > range) continue;
          reachStation(
            { pickup, walk1, ride: ridePath(r, s), station: s },
            walkS + SWITCH_S + r.timeS + share.extraS + SWITCH_S,
          );
        }
      };
    });
    await allDone(jobs.map((job) => job?.()));
    // from the stations on foot: estimate, then walk exactly from the useful ones
    if (viaStation.size) {
      const useful = new Map<string, { chain: Chain; arriveS: number }>();
      // a stop only gains from a station reached before the way it has already
      const limits = new Map(
        stops.map((s) => [
          s,
          Math.min(latestS(walk, s, maxS), best.get(s.stopId)?.totalS ?? Number.POSITIVE_INFINITY),
        ]),
      );
      const walkable = (st: LatLon, arriveS: number) =>
        stops.filter(
          (stop) =>
            arriveS <= (limits.get(stop) as number) && distanceM(st, stop) <= NEAR_STOP_M * 1.5,
        );
      for (const stop of stops) {
        let bestEst: { id: string; est: number } | undefined;
        for (const [id, v] of viaStation) {
          const station = v.chain.station as ReturnStation;
          const d = distanceM(station, stop);
          if (d > NEAR_STOP_M) continue;
          const walkS = (d * DETOUR) / this.valhalla.walkSpeed + this.insideS(walk, station, stop);
          const est = v.arriveS + walkS;
          if (est <= maxS && (!bestEst || est < bestEst.est)) bestEst = { id, est };
        }
        const v = bestEst && viaStation.get(bestEst.id);
        if (bestEst && v) useful.set(bestEst.id, v);
      }
      const stations = [...useful.values()]
        .sort((a, b) => a.arriveS - b.arriveS)
        .slice(0, MAX_TREES)
        .map(({ chain, arriveS }) => {
          const st = chain.station as ReturnStation;
          return { chain, arriveS, st, near: walkable(st, arriveS) };
        })
        // (after the cut: no station takes the place of one that is of no use)
        .filter(({ near }) => near.length);
      await allDone(
        stations.map(async ({ chain, arriveS, st, near }) => {
          const t = await paths(st, "pedestrian", maxS - arriveS, false, near);
          if (!t) return;
          for (const [i, stop] of near.entries()) {
            const r = t.reaches[i];
            if (!r) continue;
            consider(stop, {
              ...chain,
              walk2: treePath(t.tree, r, stop),
              totalS: arriveS + r.timeS,
            });
          }
        }),
      );
    }
    await this.ridesAllowed(best, signal);
    if (!best.size) return undefined;
    const stopById = new Map(stops.map((s) => [s.stopId, s]));
    return {
      offsets: [...best].map(([stopId, c]) => ({
        stopId,
        duration: ceilMinutes(c.totalS),
        mode: c.pickup.formFactor === "CAR" ? "CAR" : "BIKE",
      })),
      legsFor: async (leg) => {
        if (leg.mode !== "BIKE" && leg.mode !== "CAR") return undefined;
        const id = this.chosenStop(leg.to, best);
        const c = id ? best.get(id) : undefined;
        const stop = id ? stopById.get(id) : undefined;
        if (!c || !stop) return undefined;
        return this.chainLegs(c, walk.point, stop, leg.to, Date.parse(leg.startTime), true, signal);
      },
    };
  }

  // ---- destination side: stop → walk → pickup → ride → X (or station → walk → X) -------

  /**
   * Per operator/vehicle type, where its vehicles can be returned near X (X itself, or the
   * nearest return stations on foot), with ride times from the pickups to there: reverse
   * Valhalla trees for bikes and scooters, point-to-point times for cars.
   */
  private async destTargets(
    walk: WalkAccess,
    /** ride trees for the destination side within this; 0: none (direct trips only) */
    postMaxS: number,
    directMaxS: number,
    directPickups: Pickup[],
    signal?: AbortSignal,
  ): Promise<{ targets: Map<string, DestTarget[]>; pickups: Pickup[] }> {
    const X = walk.point;
    const maxS = Math.max(postMaxS, directMaxS);
    const bikeRadius = bikeRadiusM(maxS, this.valhalla.bikeSpeed);
    const near = this.store
      .pickupsNear(X.lat, X.lon, maxS * CAR_SPEED)
      .filter(
        (p) =>
          p.returnConstraint !== "ROUNDTRIP_STATION" &&
          (p.formFactor === "CAR" || p.distanceM <= bikeRadius),
      );
    // cars: the nearest few per operator, plus those near O for a direct trip
    const carCount = new Map<string, number>();
    const pickups = near.filter((p) => {
      if (p.formFactor !== "CAR") return true;
      const n = carCount.get(p.feedId) ?? 0;
      carCount.set(p.feedId, n + 1);
      return n < MAX_CARS;
    });
    const all = [...pickups, ...directPickups.filter((p) => !pickups.includes(p))];
    const groups = new Map<string, Pickup[]>();
    for (const p of all) {
      const k = groupKey(p);
      const g = groups.get(k);
      if (g) g.push(p);
      else groups.set(k, [p]);
    }
    type Pending = {
      key: string;
      at: LatLon;
      station?: ReturnStation;
      walk?: Path;
      walkS: number;
      costing: Costing;
    };
    const pending: Pending[] = [];
    // every street corner around X is checked for them: once for all types with the same rules
    const drops = new Map<string, ReturnType<TripPlan["allowedDrops"]>>();
    const dropsFor = (p: Pickup) => {
      const key = this.store.endRulesKey(p.feedId, p.vehicleTypeId);
      const d = drops.get(key) ?? this.allowedDrops(walk, p, maxS / 2);
      drops.set(key, d);
      return d;
    };
    for (const [key, list] of groups) {
      const p = list[0] as Pickup;
      const costing = costingOf(p);
      if (p.returnConstraint === "NONE" && costing === "bicycle") {
        if (this.store.canEndRide(p.feedId, p.vehicleTypeId, X.lat, X.lon))
          pending.push({ key, at: X, walkS: 0, costing });
        // X is in a no-parking zone: end the ride at the nearest allowed places, walk on
        else
          for (const d of dropsFor(p))
            pending.push({ key, at: d.at, walk: d.walk, walkS: d.walk.timeS, costing });
      }
      const stations = this.store
        .returnStationsNear(p.feedId, p.vehicleTypeId, X.lat, X.lon, maxS * this.valhalla.walkSpeed)
        .map((st) => ({ st, r: this.snap(walk.tree, st) }))
        .filter((x): x is { st: ReturnStation; r: Reach } => !!x.r && x.r.timeS < maxS)
        .sort((a, b) => a.r.timeS - b.r.timeS)
        .slice(0, MAX_RETURN_STATIONS);
      for (const { st, r } of stations)
        pending.push({
          key,
          at: st,
          station: st,
          walk: treePath(walk.tree, r, st),
          walkS: r.timeS,
          costing,
        });
    }
    pending.sort((a, b) => a.walkS - b.walkS);
    // bikes: one reverse tree per distinct point; cars: times from the group's cars
    const trees = new TreeShare(
      (at: LatLon, budget) =>
        this.tryTree(() => this.valhalla.expansion(at, "bicycle", budget, true, signal), signal),
      this.valhalla.bikeSpeed,
      MAX_TREES,
    );
    const targets = new Map<string, DestTarget[]>();
    await allDone(
      pending.map(async (t) => {
        const budget = postMaxS - t.walkS - 2 * SWITCH_S;
        let rideFrom: DestTarget["rideFrom"];
        let leastRideS: DestTarget["leastRideS"];
        if (budget <= 0) {
          // no ride from a stop gets here in time: only for direct trips (no tree needed)
        } else if (t.costing === "auto") {
          const cars = (groups.get(t.key) ?? []).slice(0, MAX_CARS * 2);
          const m = await this.matrix(cars, [t.at], "auto", signal);
          const times = new Map<Pickup, Path>();
          cars.forEach((c, i) => {
            const r = m[i]?.[0];
            if (r) times.set(c, this.lazyRoute(c, t.at, "auto", r.timeS, r.distM));
          });
          rideFrom = (p) => times.get(p);
          leastRideS = (p) => times.get(p)?.timeS ?? Number.POSITIVE_INFINITY;
        } else {
          const share = trees.get(t.at, budget);
          const tree = await share?.tree;
          // a shared tree ends at a point near this target: ride on to it
          if (share && tree) {
            leastRideS = (p) => tree.leastTimeS(nearDistanceM(share.rep, p)) + share.extraS;
            rideFrom = (p) => {
              if (nearDistanceM(share.rep, p) > budget * this.valhalla.bikeSpeed * 1.2)
                return undefined;
              const r = this.snap(tree, p);
              return r
                ? sharedPath(treePath(tree, r, p), t.at, share.extraS, share.extraM, false)
                : undefined;
            };
          }
        }
        const list = targets.get(t.key) ?? [];
        list.push({
          at: t.at,
          ...(t.station ? { station: t.station } : {}),
          ...(t.walk ? { walk: t.walk } : {}),
          walkS: t.walkS,
          ...(rideFrom ? { rideFrom } : {}),
          ...(leastRideS ? { leastRideS } : {}),
          costing: t.costing,
        });
        targets.set(t.key, list);
      }),
    );
    return { targets, pickups };
  }

  /**
   * Up to MAX_RETURN_STATIONS places near X (on X's walking tree, in different directions)
   * where a free-floating vehicle of p's kind may be parked.
   */
  private allowedDrops(
    walk: WalkAccess,
    p: Pickup,
    maxWalkS: number,
  ): Array<{ at: LatLon; walk: Path }> {
    const out: Array<{ at: LatLon; walk: Path }> = [];
    const sectors = new Set<number>();
    for (const c of walk.tree.nodesByTime()) {
      if (c.timeS > maxWalkS || out.length >= MAX_RETURN_STATIONS) break;
      const sector = bearingSector(walk.point, c);
      if (sectors.has(sector)) continue;
      if (!this.store.canEndRide(p.feedId, p.vehicleTypeId, c.lat, c.lon)) continue;
      const reach = this.snap(walk.tree, c);
      if (!reach) continue;
      sectors.add(sector);
      out.push({ at: { lat: c.lat, lon: c.lon }, walk: treePath(walk.tree, reach, c) });
    }
    return out;
  }

  /** The best way from a pickup to X: ride, return, walk. */
  private rideToX(
    targets: Map<string, DestTarget[]>,
    p: Pickup,
  ):
    | { ride: Path; station?: ReturnStation; dropAt?: LatLon; walk2?: Path; restS: number }
    | undefined {
    let best:
      | { ride: Path; station?: ReturnStation; dropAt?: LatLon; walk2?: Path; restS: number }
      | undefined;
    const range = rangeOf(p);
    for (const t of targets.get(groupKey(p)) ?? []) {
      const ride = t.rideFrom?.(p);
      if (!ride || ride.distM > range) continue;
      if (!worthRiding(ride, this.valhalla.walkSpeed)) continue;
      const restS = SWITCH_S + ride.timeS + SWITCH_S + t.walkS;
      if (!best || restS < best.restS)
        best = {
          ride,
          ...(t.station ? { station: t.station } : !t.walk ? {} : { dropAt: t.at }),
          ...(t.walk ? { walk2: t.walk } : {}),
          restS,
        };
    }
    return best;
  }

  /** No way from a pickup to X takes less than this. */
  private leastRestS(targets: Map<string, DestTarget[]>, p: Pickup): number {
    let least = Number.POSITIVE_INFINITY;
    for (const t of targets.get(groupKey(p)) ?? [])
      if (t.leastRideS) least = Math.min(least, 2 * SWITCH_S + t.leastRideS(p) + t.walkS);
    return least;
  }

  private async destSide(
    walk: WalkAccess,
    d: { targets: Map<string, DestTarget[]>; pickups: Pickup[] },
    maxS: number,
    paths: RentalPaths,
    signal?: AbortSignal,
  ): Promise<AccessSide | undefined> {
    if (!d.targets.size) return undefined;
    // the vehicles in a grid of ~NEAR_STOP_M cells: per stop only those near it
    const cell = NEAR_STOP_M / 110_574;
    const grid = new Map<string, Array<{ pickup: Pickup; leastS: number }>>();
    for (const pickup of d.pickups) {
      const leastS = this.leastRestS(d.targets, pickup);
      if (leastS >= maxS) continue;
      const k = `${Math.floor(pickup.lat / cell)},${Math.floor(pickup.lon / cell)}`;
      const g = grid.get(k);
      if (g) g.push({ pickup, leastS });
      else grid.set(k, [{ pickup, leastS }]);
    }
    if (!grid.size) return undefined;
    // Looking up a ride in a tree is the expensive part, and a city has thousands of vehicles:
    // per stop the most promising first, until the rest can't be quicker
    const rides = new Map<Pickup, ReturnType<TripPlan["rideToX"]>>();
    const rideOf = (p: Pickup) => {
      if (!rides.has(p)) rides.set(p, this.rideToX(d.targets, p));
      return rides.get(p);
    };
    const stops = await this.motis
      .stopsNear(walk.point, bikeRadiusM(maxS, this.valhalla.bikeSpeed), signal)
      .catch((e) => {
        if (signal?.aborted) throw e;
        // (without a possible ride no stop is needed: the direct trips are still good)
        const possible = [...grid.values()].flat().some(({ pickup }) => {
          const r = rideOf(pickup);
          return r && r.restS < maxS;
        });
        if (possible) throw e;
        return [];
      });
    const best = new Map<string, Chain>();
    for (const stop of stops) {
      const latest = latestS(walk, stop, maxS);
      const cy = Math.floor(stop.lat / cell);
      const cx = Math.floor(stop.lon / cell);
      // a cell is NEAR_STOP_M high and less wide: 2 cells east and west cover it
      const near: Array<{
        pickup: Pickup;
        dist: number;
        walk1S: number;
        leastS: number;
        nth: number;
      }> = [];
      for (let y = cy - 1; y <= cy + 1; y++)
        for (let x = cx - 2; x <= cx + 2; x++)
          for (const { pickup, leastS } of grid.get(`${y},${x}`) ?? []) {
            const dist = nearDistanceM(stop, pickup);
            if (dist > NEAR_STOP_M) continue;
            const walk1S =
              (dist * DETOUR) / this.valhalla.walkSpeed + this.insideS(walk, pickup, stop);
            if (walk1S + leastS <= latest)
              near.push({ pickup, dist, walk1S, leastS: walk1S + leastS, nth: near.length });
          }
      near.sort((a, b) => a.leastS - b.leastS);
      // (of two that take as long the one listed first, whatever the order they are looked at)
      let first = 0;
      for (const { pickup, dist, walk1S, leastS, nth } of near) {
        const prev = best.get(stop.stopId);
        if (prev && prev.totalS < leastS) break;
        const r = rideOf(pickup);
        if (!r || r.restS >= maxS) continue;
        const { restS, ...rest } = r;
        const totalS = walk1S + restS;
        if (totalS > latest) continue;
        if (prev && (prev.totalS < totalS || (prev.totalS === totalS && first < nth))) continue;
        first = nth;
        best.set(stop.stopId, {
          pickup,
          ...rest,
          walk1: this.lazyRoute(stop, pickup, "pedestrian", walk1S, dist * DETOUR),
          totalS,
        });
      }
    }
    if (!best.size) return undefined;
    const stopById = new Map(stops.map((s) => [s.stopId, s]));
    // The walks from the stops to the vehicles were estimates: walk them exactly before MOTIS
    // ranks anything (one small tree towards each vehicle used, the most used first). A
    // stop that is then too far, or no faster than walking, is left out.
    const uses = new Map<Pickup, MotisStop[]>();
    for (const [id, c] of best) {
      const list = uses.get(c.pickup) ?? [];
      list.push(stopById.get(id) as MotisStop);
      uses.set(c.pickup, list);
    }
    const walks = new Map<string, Path | undefined>();
    const walkAll = (NEAR_STOP_M * 2) / this.valhalla.walkSpeed;
    /** Stops that a small tree doesn't reach, or only from a street farther away (`snapM`). */
    const doubtful: Array<{ pickup: Pickup; stop: MotisStop; snapM: number }> = [];
    const walkFrom = async (p: Pickup, budget: number) => {
      const targets = uses.get(p) as MotisStop[];
      const t = await paths(p, "pedestrian", budget, true, targets);
      if (!t) return;
      targets.forEach((stop, i) => {
        const r = t.reaches[i];
        walks.set(
          stop.stopId,
          r && withInside(treePath(t.tree, r, stop), this.insideS(walk, p, stop)),
        );
        if (budget < walkAll && !(r && r.snapM <= SNAP_SLACK_M))
          doubtful.push({ pickup: p, stop, snapM: r?.snapM ?? Number.POSITIVE_INFINITY });
      });
    };
    await allDone(
      [...uses]
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 2 * MAX_TREES)
        .map(([p, targets]) => {
          // No farther than the walks that still count. What a small tree finds is as good as in
          // a long one: Valhalla lists every street that begins within the time, to its end.
          const longest = targets.map((stop) => {
            const c = best.get(stop.stopId) as Chain;
            return latestS(walk, stop, maxS) - (c.totalS - c.walk1.timeS);
          });
          return walkFrom(p, Math.min(walkAll, Math.max(...longest)));
        }),
    );
    // A small tree may end before it reaches the street a stop is on, and then the stop seems to
    // be on the next one, across a railway for example. Look farther where there is a nearer one.
    if (doubtful.length) {
      const streetM = await this.valhalla
        .streetDistances(
          doubtful.map((x) => x.stop),
          signal,
        )
        .catch((e) => {
          if (signal?.aborted) throw e;
          logFailure("locate", e);
          return doubtful.map(() => 0);
        });
      // (a metre to spare: the two places on a street aren't computed in the same way)
      const again = doubtful.filter((x, i) => x.snapM > (streetM[i] ?? 0) + SNAP_SLACK_M - 1);
      const pickups = [...new Set(again.map((x) => x.pickup))];
      // (if the long tree fails, all its stops keep their estimate, as without any tree)
      for (const p of pickups) for (const stop of uses.get(p) ?? []) walks.delete(stop.stopId);
      await allDone(pickups.map((p) => walkFrom(p, walkAll)));
    }
    const exact = new Set<string>();
    const late = new Map<string, Promise<Awaited<ReturnType<Valhalla["route"]>>>>();
    for (const [stopId, c] of best) {
      if (!walks.has(stopId)) continue;
      const r = walks.get(stopId);
      const totalS = r ? c.totalS - c.walk1.timeS + r.timeS : Number.POSITIVE_INFINITY;
      if (!r || totalS > latestS(walk, stopById.get(stopId) as MotisStop, maxS)) {
        best.delete(stopId);
        continue;
      }
      best.set(stopId, { ...c, walk1: r, totalS });
      exact.add(stopId);
    }
    await this.ridesAllowed(best, signal);
    if (!best.size) return undefined;
    return {
      offsets: [...best].map(([stopId, c]) => ({
        stopId,
        duration: ceilMinutes(c.totalS),
        mode: c.pickup.formFactor === "CAR" ? "CAR" : "BIKE",
      })),
      legsFor: async (leg) => {
        if (leg.mode !== "BIKE" && leg.mode !== "CAR") return undefined;
        const id = this.chosenStop(leg.from, best);
        const c = id ? best.get(id) : undefined;
        const stop = id ? stopById.get(id) : undefined;
        if (!c || !stop) return undefined;
        if (exact.has(stop.stopId))
          return this.chainLegs(
            c,
            stop,
            walk.point,
            leg.from,
            Date.parse(leg.startTime),
            false,
            signal,
          );
        // still an estimate (a vehicle beyond the exact trees): route it now, use its time.
        // (once: a stop has this walk for every departure)
        let routed = late.get(stop.stopId);
        if (!routed) {
          routed = this.valhalla.route(stop, c.pickup, "pedestrian", signal).catch(() => {
            // (the next departure may ask again)
            late.delete(stop.stopId);
            return undefined;
          });
          late.set(stop.stopId, routed);
        }
        const r = await routed;
        const timeS = (r?.timeS ?? 0) + this.insideS(walk, c.pickup, stop);
        const exactChain: Chain = r
          ? {
              ...c,
              walk1: {
                timeS,
                distM: r.distM,
                shape: async () =>
                  [
                    [stop.lat, stop.lon],
                    ...decodePolyline(r.shape, 6).map(swapLatLon),
                    [c.pickup.lat, c.pickup.lon],
                  ] as Pts,
              },
              totalS: c.totalS - c.walk1.timeS + timeS,
            }
          : c;
        return this.chainLegs(
          exactChain,
          stop,
          walk.point,
          leg.from,
          Date.parse(leg.startTime),
          false,
          signal,
        );
      },
    };
  }

  // ---- direct: O → walk → pickup → ride → X (or station → walk → X) ---------------------

  private async directTrips(
    q: RentalTripInput,
    near: NearPickup[],
    d: { targets: Map<string, DestTarget[]> },
  ): Promise<MotisItinerary[]> {
    // per operator the nearest few vehicles, ridden to where they may be returned near X:
    // a handful of point-to-point times (a 20 min bike tree would be ~70k edges)
    const perFeed = new Map<string, number>();
    const cands = near
      .filter((n) => {
        const k = perFeed.get(n.pickup.feedId) ?? 0;
        perFeed.set(n.pickup.feedId, k + 1);
        return k < 2 && (d.targets.get(groupKey(n.pickup))?.length ?? 0) > 0;
      })
      .slice(0, 12);
    const bySystem = new Map<string, Chain>();
    await allDone(
      (["bicycle", "auto"] as const).map(async (costing) => {
        const cs = cands.filter((c) => costingOf(c.pickup) === costing);
        const pts = [...new Set(cs.flatMap((c) => d.targets.get(groupKey(c.pickup)) ?? []))];
        if (!cs.length || !pts.length) return;
        const m = await this.matrix(
          cs.map((c) => c.pickup),
          pts.map((t) => t.at),
          costing,
          q.signal,
        );
        cs.forEach((c, i) => {
          const range = rangeOf(c.pickup);
          for (const t of d.targets.get(groupKey(c.pickup)) ?? []) {
            const r = m[i]?.[pts.indexOf(t)];
            if (!r || r.distM > range) continue;
            if (!worthRiding(r, this.valhalla.walkSpeed)) continue;
            const totalS = c.walkS + SWITCH_S + r.timeS + SWITCH_S + t.walkS;
            if (totalS > q.directMaxS) continue;
            const prev = bySystem.get(c.pickup.feedId);
            if (prev && prev.totalS <= totalS) continue;
            bySystem.set(c.pickup.feedId, {
              pickup: c.pickup,
              walk1: c.walk,
              ride: this.lazyRoute(c.pickup, t.at, costing, r.timeS, r.distM),
              ...(t.station ? { station: t.station } : t.walk ? { dropAt: t.at } : {}),
              ...(t.walk ? { walk2: t.walk } : {}),
              totalS,
            });
          }
        });
      }),
    );
    // A direct ride needs a street route to check for no-ride zones. Only three
    // choices are shown. Check those together, then fill any gaps in time order.
    const candidates = [...bySystem.values()].sort((a, b) => a.totalS - b.totalS);
    const chains: Chain[] = [];
    while (candidates.length && chains.length < 3) {
      const next = candidates.splice(0, 3 - chains.length);
      const allowed = await allDone(
        next.map(async (c) => this.rideAllowed(c.pickup, await c.ride.shape(q.signal))),
      );
      chains.push(...next.filter((_, i) => allowed[i]));
    }
    return allDone(
      chains.map(async (c) => {
        const startMs = q.arriveBy ? q.time.getTime() - c.totalS * 1000 : q.time.getTime();
        const legs = await this.chainLegs(c, q.from, q.to, undefined, startMs, true, q.signal);
        const first = legs[0] as MotisLeg;
        const last = legs[legs.length - 1] as MotisLeg;
        return {
          duration: Math.round(c.totalS),
          startTime: first.startTime,
          endTime: last.endTime,
          transfers: 0,
          legs,
        };
      }),
    );
  }

  // ---- legs ----------------------------------------------------------------------------

  /**
   * WALK → RENTAL → WALK for a chain from `a` to `b`. `fromPoint`: `a` is O (start side,
   * direct); else `a` is a stop and `b` is X. `stopPlace` is MOTIS' place of the stop.
   */
  private async chainLegs(
    c: Chain,
    a: LatLon,
    b: LatLon,
    stopPlace: MotisPlace | undefined,
    startMs: number,
    fromPoint: boolean,
    signal?: AbortSignal,
  ): Promise<MotisLeg[]> {
    const p = c.pickup;
    const pickupPlace = placeOf(p.stationName ?? p.rental.systemName, p, {
      vertexType: "BIKESHARE",
    });
    const from = fromPoint ? placeOf("START", a) : (stopPlace ?? placeOf("", a));
    const to = fromPoint ? (stopPlace ?? placeOf("END", b)) : placeOf("END", b);
    const dropPlace = c.station
      ? placeOf(c.station.name, c.station)
      : c.dropAt
        ? placeOf("", c.dropAt)
        : to;
    const [walk1, ride, walk2] = await allDone([
      c.walk1.shape(signal),
      c.ride.shape(signal),
      c.walk2?.shape(signal),
    ]);
    const legs: MotisLeg[] = [];
    let t = startMs;
    if (c.walk1.timeS >= 1) {
      legs.push(streetLeg("WALK", from, pickupPlace, t, c.walk1.timeS, c.walk1.distM, walk1));
      t += c.walk1.timeS * 1000;
    }
    // unlocking and returning are part of the rental leg, as in MOTIS
    const rentalS = SWITCH_S + c.ride.timeS + SWITCH_S;
    const rental = streetLeg("RENTAL", pickupPlace, dropPlace, t, rentalS, c.ride.distM, ride);
    rental.rental = {
      ...p.rental,
      ...(p.stationName ? { fromStationName: p.stationName } : {}),
      ...(c.station ? { toStationName: c.station.name } : {}),
    };
    legs.push(rental);
    t += rentalS * 1000;
    if (c.walk2 && walk2 && c.walk2.timeS >= 1)
      legs.push(streetLeg("WALK", dropPlace, to, t, c.walk2.timeS, c.walk2.distM, walk2));
    return legs;
  }
}
