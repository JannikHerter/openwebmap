import { randomUUID } from "node:crypto";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { ceilMinutes, type WalkAccess, walkAccess, walkOffsets } from "./access.ts";
import type { Airports, Door } from "./airports.ts";
import { TtlCache } from "./cache.ts";
import {
  type SearchOn,
  stepFree,
  suggest,
  suggestBy,
  type WaysAhead,
  waysAhead,
} from "./changes.ts";
import { nearbyExit, type StationExits } from "./exits.ts";
import { distanceM, type LatLon, swapLatLon } from "./geo.ts";
import {
  chargedOffsets,
  isOn,
  LONG_WALK_S,
  longWalkQueries,
  onCall,
  type Page,
  pageOf,
  realWalks,
  stretches,
  timeOn,
  withLongWalks,
  worthWalking,
} from "./longwalks.ts";
import type {
  Motis,
  MotisItinerary,
  MotisLeg,
  MotisPlace,
  MotisPlan,
  PlanOffset,
  Turn,
} from "./motis.ts";
import { nameTrains } from "./names.ts";
import { type CarParks, parkRideSide } from "./parkride.ts";
import type { RentalPlanner, RentalTrip, RentalTripInput } from "./rental.ts";
import { namesPublishers } from "./sharing-credits.ts";
import { type ChancesOf, chancesOf } from "./strategy/chances.ts";
import { type Aboard, isSameTrip, staysOn } from "./strategy/underway.ts";
import { fillTransfers, withoutPointlessWalks } from "./transfers.ts";
import { type Costing, Limiter, type Valhalla } from "./valhalla.ts";

/** How the walks to, from and between stops are made: on foot, or step-free. */
type WalkCosting = Extract<Costing, "pedestrian" | "wheelchair">;

/**
 * GET /v6/plan with MOTIS' query parameters and response format, for a MOTIS without a
 * street graph: we compute the ways to and from the stops (and the direct ways) with
 * Valhalla, MOTIS plans the public transport part with them as offsets (POST
 * /api/v6/plan), and we put the walking (and shared-vehicle) legs back into its answer.
 */

/** One side of the trip (start or destination) for one kind of access (walking, sharing). */
export interface AccessSide {
  offsets: PlanOffset[];
  /**
   * The legs that replace MOTIS' leg for an offset (START → stop or stop → END, without a
   * geometry), or undefined if this side didn't make that offset.
   */
  legsFor(leg: MotisLeg): MotisLeg[] | undefined | Promise<MotisLeg[] | undefined>;
}

export interface PlanDeps {
  /** Every search of the plan in MOTIS waits for its turn here (line.ts); none: at once. */
  turn?: Turn;
  motis: Motis;
  valhalla: Valhalla;
  stationExits?: StationExits;
  /** Shared vehicles (GBFS); none: plans with sharing are plans on foot. */
  rental?: RentalPlanner;
  rentalOpen?: (it: MotisItinerary) => boolean;
  /** The feeds for an app that doesn't ask with `credits=1` (sharing-credits.ts); none: all. */
  forOldApps?: (feedId: string) => boolean;
  /** Park-and-ride car parks (parkride.ts); none: `preTransitModes=CAR` plans on foot. */
  carParks?: CarParks;
  /** Airports' terminals (airports.ts); none: a plan to an airport goes to the middle of it. */
  airports?: Airports;
  /**
   * MOTIS' street_routing_max_prepost_transit_seconds / _max_direct_seconds. To and from the
   * stops only for vehicles: walks may take LONG_WALK_S.
   */
  maxPrePostS: number;
  maxDirectS: number;
  now?: () => Date;
  /** Keeps what to ask for the chances of a plan's trips (`/v6/chances`); none: there are none. */
  chances?: { set: (id: string, question: ChancesOf) => void };
  /**
   * Gets the trips of MOTIS' first answer, if there are any, as soon as they are there: most of them
   * stay in the plan (docs/data-sources/transit.md#first-trips-at-once).
   */
  early?: (plan: MotisPlan) => void;
  /** For somebody on their way: what is left of their trip (if they can take its next ride) and whether a later one breaks, the vehicle they sit in, and when they want to be there. */
  following?: {
    rest?: MotisItinerary;
    broken?: boolean;
    suggested?: boolean;
    aboard?: Aboard;
    deadline?: number;
    /** A ride that is known not to be, which MOTIS doesn't know (any more). */
    isGone?: (leg: MotisLeg) => boolean;
  };
}

export class PlanError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "PlanError";
    this.status = status;
  }
}

const COORD = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?:\s*,\s*-?\d+(?:\.\d+)?)?\s*$/;

/** "lat,lon" or "lat,lon,level" → point; anything else (a stop id) → undefined. */
export function parsePlace(s: string | null): LatLon | undefined {
  if (!s) return undefined;
  const m = COORD.exec(s);
  if (!m) return undefined;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new PlanError(400, "invalid place");
  return { lat, lon };
}

function modes(params: URLSearchParams, name: string): Set<string> {
  const v = params.get(name);
  return new Set(
    (v ?? "WALK")
      .split(",")
      .map((m) => m.trim().toUpperCase())
      .filter(Boolean),
  );
}

function seconds(params: URLSearchParams, name: string, fallback: number, max: number): number {
  const v = params.get(name);
  const n = v === null || v === "" ? fallback : Number(v);
  if (!Number.isFinite(n) || n < 0) throw new PlanError(400, `invalid ${name}`);
  return Math.min(n, max);
}

const iso = (ms: number) =>
  new Date(Math.floor(ms / 60_000) * 60_000).toISOString().replace(".000Z", "Z");

/** A MOTIS street leg (WALK, RENTAL …) with a geometry. */
export function streetLeg(
  mode: string,
  from: MotisPlace,
  to: MotisPlace,
  startMs: number,
  durationS: number,
  distM: number,
  shape: Array<[number, number]>,
): MotisLeg {
  const endMs = startMs + durationS * 1000;
  const start = iso(startMs);
  const end = iso(endMs);
  return {
    mode,
    from: { ...from, departure: start, scheduledDeparture: start },
    to: { ...to, arrival: end, scheduledArrival: end },
    duration: Math.round(durationS),
    startTime: start,
    endTime: end,
    scheduledStartTime: start,
    scheduledEndTime: end,
    realTime: false,
    scheduled: false,
    distance: Math.round(distM),
    legGeometry: {
      points: encodePolyline(shape.map(swapLatLon), 6),
      precision: 6,
      length: shape.length,
    },
  };
}

/** The walking side: offsets to every stop in reach, and the walk legs from the tree. */
export function walkSide(access: WalkAccess | undefined, exits?: StationExits): AccessSide {
  return {
    offsets: walkOffsets(access),
    legsFor(leg) {
      if (!access || leg.mode !== "WALK") return undefined;
      const stopPlace = access.reverse ? leg.from : leg.to;
      const known = stopPlace.stopId ? access.stops.get(stopPlace.stopId) : undefined;
      // MOTIS hands parent stations on to their platforms: those we place on the tree here
      const reach = known?.reach ?? access.tree.snap(stopPlace.lat, stopPlace.lon);
      if (!reach) return [leg];
      const shape = access.tree.path(reach, known?.exit ?? stopPlace);
      // (the line has no floors: from the exit straight to the platform)
      if (known?.exit) shape[access.reverse ? "unshift" : "push"]([stopPlace.lat, stopPlace.lon]);
      const exit =
        exits &&
        stopPlace.stopId &&
        (known?.exit ? known.exit.label : nearbyExit(exits.get(stopPlace.stopId), shape));
      return [
        {
          ...leg,
          ...(exit ? { nearbyExit: exit } : {}),
          distance: Math.round(known?.distM ?? reach.distM),
          legGeometry: {
            points: encodePolyline(shape.map(swapLatLon), 6),
            precision: 6,
            length: shape.length,
          },
        },
      ];
    },
  };
}

/** Replaces MOTIS' first and last street legs with ours. */
async function fillLegs(
  it: MotisItinerary,
  start: AccessSide[],
  dest: AccessSide[],
): Promise<MotisItinerary> {
  const legs = it.legs;
  const replace = async (leg: MotisLeg, sides: AccessSide[]): Promise<MotisLeg[]> => {
    for (const side of sides) {
      const r = await side.legsFor(leg);
      if (r) return r;
    }
    return [leg];
  };
  const first = legs[0];
  const last = legs[legs.length - 1];
  const isStart = first && first.from.name === "START" && !first.from.stopId;
  const isEnd = last && last !== first && last.to.name === "END" && !last.to.stopId;
  const [head, tail] = await Promise.all([
    isStart && first ? replace(first, start) : undefined,
    isEnd && last ? replace(last, dest) : undefined,
  ]);
  const middle = legs.slice(head ? 1 : 0, tail ? legs.length - 1 : legs.length);
  const out = [...(head ?? []), ...middle, ...(tail ?? [])];
  const s0 = out[0]?.startTime ?? it.startTime;
  const e0 = out[out.length - 1]?.endTime ?? it.endTime;
  // a walk to a shared vehicle known only after planning can end a little later
  return {
    ...it,
    legs: out,
    startTime: s0,
    endTime: e0,
    duration: Math.round((Date.parse(e0) - Date.parse(s0)) / 1000),
  };
}

/** Longer walks are routed: the tree doesn't tell whether they take a ferry. */
const TREE_WALK_S = 900;

export async function directWalk(
  valhalla: Valhalla,
  from: LatLon,
  to: LatLon,
  maxS: number,
  time: Date,
  arriveBy: boolean,
  signal?: AbortSignal,
  /** the start's walking tree: short walks come from it, like the walks to the stops */
  walkFrom?: WalkAccess,
  costing: WalkCosting = "pedestrian",
): Promise<MotisItinerary | undefined> {
  // farther than one can walk in that time: don't ask
  if (distanceM(from, to) > maxS * valhalla.walkSpeed) return undefined;
  let r: { timeS: number; distM: number; shape: Array<[number, number]> } | undefined;
  const reach = walkFrom?.tree.snap(to.lat, to.lon);
  if (walkFrom && reach && reach.timeS <= TREE_WALK_S)
    r = { timeS: reach.timeS, distM: reach.distM, shape: walkFrom.tree.path(reach, to) };
  else {
    const routed = await valhalla.route(from, to, costing, signal);
    // the ferry may not run then: the route knows no timetable (MOTIS has those with one)
    if (routed?.ferry) return undefined;
    if (routed)
      r = {
        timeS: routed.timeS,
        distM: routed.distM,
        shape: [
          [from.lat, from.lon],
          ...decodePolyline(routed.shape, 6).map(swapLatLon),
          [to.lat, to.lon],
        ],
      };
  }
  if (!r || r.timeS > maxS) return undefined;
  const startMs = arriveBy ? time.getTime() - r.timeS * 1000 : time.getTime();
  const leg = streetLeg(
    "WALK",
    { name: "START", lat: from.lat, lon: from.lon, vertexType: "NORMAL" },
    { name: "END", lat: to.lat, lon: to.lon, vertexType: "NORMAL" },
    startMs,
    r.timeS,
    r.distM,
    r.shape,
  );
  return {
    duration: Math.round(r.timeS),
    startTime: leg.startTime,
    endTime: leg.endTime,
    transfers: 0,
    legs: [leg],
  };
}

/** Walking access per point: the app asks for a quick and a full plan of the same trip. */
const accessCache = new TtlCache<Promise<WalkAccess | undefined>>(64, 60_000);

/**
 * Work that outlives the request that started it (shared by requests for the same trip, so
 * it isn't cancelled when one of them goes away). Bounded: a client that aborts every
 * request at once must not pile it up.
 */
let detached = 0;
const MAX_DETACHED = 48;

function detach<T>(make: () => Promise<T>): Promise<T> {
  if (detached >= MAX_DETACHED) throw new PlanError(503, "busy");
  detached++;
  const v = make();
  const done = () => {
    detached--;
  };
  v.then(done, done);
  return v;
}

function cachedWalk(
  deps: PlanDeps,
  p: LatLon,
  maxS: number,
  reverse: boolean,
  costing: WalkCosting,
): Promise<WalkAccess | undefined> {
  const key = `${p.lat.toFixed(6)},${p.lon.toFixed(6)},${maxS},${reverse ? 1 : 0},${costing}`;
  let v = accessCache.get(key);
  if (!v) {
    // not tied to this request's signal: another request may use it
    const exits = costing === "wheelchair" ? undefined : deps.stationExits;
    v = detach(() =>
      walkAccess(deps.motis, deps.valhalla, p, maxS, reverse, undefined, costing, exits),
    );
    v.catch(() => accessCache.delete(key));
    // a longer walk (the app's second try) is a tree of up to ~4 MB: shared only while it
    // is being computed, not kept
    if (maxS > 900) v.finally(() => accessCache.delete(key)).catch(() => {});
    accessCache.set(key, v);
  }
  return v;
}

/**
 * Plans looking for longer walks at once: in a city each holds ~30 MB (two large trees). So do up
 * to MAX_AHEAD others, whose trees are there before it is their turn.
 */
const longWalkLimiter = new Limiter(3);

/** This long after the plain search the plan goes out without them: the apps wait 15 s for it. */
const LONG_WALK_MS = 3_000;

/**
 * They are only looked for if that won't take MOTIS longer than this: about as long again as the
 * plain search, but for a day at most where that had to search several. (It takes longer for trips
 * across countries, or when MOTIS is busy.)
 */
const LONG_WALK_SEARCH_MS = 2_000;
/** Nor after a plain search that took this long: the apps would give up. */
const LONG_WALK_LAST_MS = 8_000;

/**
 * When MOTIS' first search took longer than this, those for better trips (transfers.ts,
 * longwalks.ts) together get this share of that time: the apps wait 15 s, and the first answer
 * is right without them. What missed changes cost has a limit of its own.
 * The time in line for MOTIS (line.ts) counts too: the apps wait through both.
 */
const SLOW_MS = 3_000;
const SLOW_MORE = 0.3;

/**
 * Nor is that search started before the plain trips are final (`withoutPointlessWalks`) when MOTIS'
 * first one took longer than this for the same time of day: it may turn out to take too long.
 */
const LONG_WALK_EARLY_MS = 1_000;
/** Plans that compute the two large trees while MOTIS still looks for the plain trips. */
const MAX_AHEAD = 3;
let plansAhead = 0;

type LongWalkTrees = [WalkAccess | undefined, WalkAccess | undefined];

/** The trees for the longer walks. Not tied to a request, see `cachedWalk`. */
async function longWalkTrees(deps: PlanDeps, from: LatLon, to: LatLon): Promise<LongWalkTrees> {
  return Promise.all([
    cachedWalk(deps, from, LONG_WALK_S, false, "pedestrian"),
    cachedWalk(deps, to, LONG_WALK_S, true, "pedestrian"),
  ]);
}

interface LongWalkInput {
  query: URLSearchParams;
  preMaxS: number;
  postMaxS: number;
  fast: ReturnType<typeof fastestDirect>;
  /** Not for a trip that has gone. */
  canCatch: (it: MotisItinerary) => boolean;
  /** The ways that aren't on foot (shared vehicles, park and ride). */
  otherStart: AccessSide[];
  otherDest: AccessSide[];
  exits?: StationExits;
}

/** The searches for trips with longer walks, once the trees are there. */
function longWalkSearch(
  deps: PlanDeps,
  [walkFrom, walkTo]: LongWalkTrees,
  q: LongWalkInput,
  signal: AbortSignal,
) {
  const start = [walkSide(walkFrom), ...q.otherStart];
  const dest = [walkSide(walkTo, q.exits), ...q.otherDest];
  const pre = mergeOffsets(start);
  const post = mergeOffsets(dest);
  const fromOffsets = pruneOffsets(pre, post, q.fast.all);
  const toOffsets = pruneOffsets(post, pre, q.fast.all);
  const farther = (maxS: number) => (o: PlanOffset) =>
    o.mode === "WALK" && o.duration > ceilMinutes(maxS);
  const farFrom = fromOffsets.filter(farther(q.preMaxS));
  const farTo = toOffsets.filter(farther(q.postMaxS));
  const nearFrom = fromOffsets.filter((o) => !farFrom.includes(o));
  const done = new Map<string, Promise<MotisItinerary[]>>();
  return {
    start,
    dest,
    any: farFrom.length > 0 || farTo.length > 0,
    /**
     * MOTIS' trips in `time`, which must be answered `until` then (epoch ms). `plain`: the page's
     * trips, of which only what the search depends on counts. The same search is made only once.
     */
    find(time: Page, plain: MotisItinerary[], until: number): Promise<MotisItinerary[]> {
      // one change more than the page's trips: a walk is rarely worth it for a trip with even more
      const maxTransfers = plain.length
        ? Math.max(...plain.map((it) => it.transfers)) + 1
        : undefined;
      const called = plain.some(onCall);
      const key = `${time.from} ${time.to} ${maxTransfers} ${called}`;
      const known = done.get(key);
      if (known) return known;
      // MOTIS would drop a walk to a bus that runs for one near by that has to be called, where the
      // timetable doesn't type that as such: then the stops farther away are searched on their own
      const sides: Array<[PlanOffset[], PlanOffset[]]> = called
        ? [
            [farFrom, toOffsets],
            [nearFrom, farTo],
          ]
        : [[fromOffsets, toOffsets]];
      const timeoutS = Math.max(1, Math.ceil((until - Date.now()) / 1000));
      const found = Promise.all(
        longWalkQueries(q.query, time, q.preMaxS, q.postMaxS, maxTransfers, timeoutS).flatMap(
          (query) =>
            sides
              .filter(([a, b]) => a.length && b.length)
              .map(([a, b]) =>
                deps.motis.plan(
                  query,
                  chargedOffsets(a, q.preMaxS),
                  chargedOffsets(b, q.postMaxS),
                  signal,
                  deps.turn,
                ),
              ),
        ),
      ).then((all) => all.flatMap((r) => r.itineraries));
      done.set(key, found);
      return found;
    },
  };
}

/**
 * MOTIS' answer (`plain`, its trips filled in) with those trips that walk farther than asked
 * for to the first or from the last stop and are worth it (longwalks.ts).
 */
async function planLongWalks(
  { res, kept, filled }: { res: MotisPlan; kept: MotisItinerary[]; filled: MotisItinerary[] },
  page: Page,
  { preMaxS, postMaxS, fast, canCatch }: LongWalkInput,
  search: Promise<ReturnType<typeof longWalkSearch>>,
  /** When the plan goes out without them (epoch ms). */
  until: number,
  /** Only in the first stretch of the page: there is no time for more. */
  once: boolean,
): Promise<MotisPlan> {
  const { any, start, dest, find } = await search;
  if (!any) return res;
  const trips = filled.map((it, i) => ({ it, at: timeOn(page, kept[i] ?? it) }));
  for (const stretch of stretches(page).slice(0, once ? 1 : undefined)) {
    const far = new Map<MotisItinerary, number>();
    for (const found of await find(stretch, res.itineraries, until)) {
      const long = realWalks(found, preMaxS, postMaxS);
      if (!long || !isOn(stretch, timeOn(page, long)) || slowerThanDirect(long, fast)) continue;
      const it = await fillLegs(long, start, dest);
      if (canCatch(it)) far.set(it, timeOn(page, long));
    }
    const added = worthWalking(filled, [...far.keys()]).map((it) => ({ it, at: far.get(it) ?? 0 }));
    if (added.length) return withLongWalks(res, trips, added, page, stretch);
  }
  return res;
}

export function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    p.catch(() => {}); // nobody waits for it: its own failure would end the process
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * Shared-vehicle options being computed, per trip: the app asks for a quick and a full plan
 * of the same trip at once. Only while in flight: a finished one holds its Valhalla trees.
 */
const rentalInFlight = new Map<string, RentalJob>();

interface RentalJob {
  /** Requests that want its answer now, from when they join until they have it or go away. */
  waiting: number;
  trip?: Promise<RentalTrip>;
}

async function cachedRental(
  rental: RentalPlanner,
  q: Omit<RentalTripInput, "walkFrom" | "walkTo" | "signal">,
  walkFromP: Promise<WalkAccess | undefined>,
  walkToP: Promise<WalkAccess | undefined>,
  signal?: AbortSignal,
): Promise<RentalTrip> {
  const key = [
    q.from.lat.toFixed(6),
    q.from.lon.toFixed(6),
    q.to.lat.toFixed(6),
    q.to.lon.toFixed(6),
    q.pre,
    q.post,
    q.direct,
    q.preMaxS,
    q.postMaxS,
    q.directMaxS,
    q.arriveBy,
    // (an old app must not get a new one's vehicles)
    !q.feeds,
    Math.floor(q.time.getTime() / 60_000),
  ].join(",");
  const job: RentalJob = rentalInFlight.get(key) ?? { waiting: 0 };
  rentalInFlight.set(key, job);
  // (after a skipped one there may be a new one for the same trip already)
  const forget = () => {
    if (rentalInFlight.get(key) === job) rentalInFlight.delete(key);
  };
  // Asked when its turn comes. Whoever joins until then gets this one's answer; if nobody waits,
  // it is forgotten in the same step, so nobody can join it and get the skip's error.
  const wanted = () => {
    if (!job.waiting) forget();
    return job.waiting > 0;
  };
  // Join before waiting so a request that needs a fresh walking tree can still use
  // a ride that finishes first. Each request can cancel its own wait for the walks.
  job.waiting++;
  try {
    if (!job.trip) {
      const [walkFrom, walkTo] = await Promise.all([walkFromP, walkToP]);
      signal?.throwIfAborted();
      if (!job.trip) {
        job.trip = detach(() => rental.plan({ ...q, walkFrom, walkTo }, wanted));
        job.trip.then(forget, forget);
      }
    }
    return await (signal ? raceAbort(job.trip, signal) : job.trip);
  } finally {
    job.waiting--;
    if (!job.waiting && !job.trip) forget();
  }
}

/** No further terminal is tried after this: the apps wait 15 s. */
const OTHER_TERMINALS_MS = 5_000;

/**
 * Where to plan to (or from) when that end of the trip is an airport's own point: its terminals
 * with a stop in reach, the main one first (none: no stop near any). Undefined: no airport.
 */
function terminalDoors(
  deps: PlanDeps,
  place: string | null,
  signal?: AbortSignal,
): Promise<Door[]> | undefined {
  const p = parsePlace(place);
  const doors = p && deps.airports?.doorsAt(deps, p);
  if (!doors) return undefined;
  return (signal ? raceAbort(doors, signal) : doors).catch((e) => {
    if (signal?.aborted) throw e;
    console.error(
      `${new Date().toISOString()} terminals failed, planning to the airport's middle:`,
      e instanceof Error ? e.message : e,
    );
    return [];
  });
}

/** The terminals' names at the ends of the trips: MOTIS calls both ends START and END. */
function nameTerminals(plan: MotisPlan, from?: Door, to?: Door): MotisPlan {
  if (!from?.name && !to?.name) return plan;
  const named = (it: MotisItinerary): MotisItinerary => {
    const legs = [...it.legs];
    const first = legs[0];
    if (from?.name && first?.from.name === "START")
      legs[0] = { ...first, from: { ...first.from, name: from.name } };
    const last = legs.at(-1);
    if (to?.name && last?.to.name === "END")
      legs[legs.length - 1] = { ...last, to: { ...last.to, name: to.name } };
    return { ...it, legs };
  };
  return { ...plan, direct: plan.direct.map(named), itineraries: plan.itineraries.map(named) };
}

/** Parameters MOTIS must not see: we do the street routing. */
const STREET_PARAMS = [
  // (ours: what missing a change costs, changes.ts)
  "missedChanges",
  // (ours: whether somebody will ask for the chances, strategy/chances.ts)
  "chances",
  // (ours: the first trips before the whole plan, server.ts)
  "early",
  // (ours: the app names the publisher on each rental leg, sharing-credits.ts)
  "credits",
  "preTransitModes",
  "postTransitModes",
  "directModes",
  "directRentalFormFactors",
  "preTransitRentalFormFactors",
  "postTransitRentalFormFactors",
  "directRentalPropulsionTypes",
  "preTransitRentalPropulsionTypes",
  "postTransitRentalPropulsionTypes",
  "directRentalProviders",
  "preTransitRentalProviders",
  "postTransitRentalProviders",
];

export async function plan(
  deps: PlanDeps,
  params: URLSearchParams,
  signal?: AbortSignal,
): Promise<MotisPlan> {
  const starts = terminalDoors(deps, params.get("fromPlace"), signal);
  const goals = terminalDoors(deps, params.get("toPlace"), signal);
  // (most plans: at once, with nothing to wait for)
  if (!starts && !goals) return planBetween(deps, params, signal);
  const [from = [], to = []] = await Promise.all([starts, goals]);
  // The main terminal is the largest, which isn't always one that public transport serves then:
  // the others follow, the pairs with the main ones first
  const pairs = (from.length ? from : [undefined])
    .flatMap((a, i) => (to.length ? to : [undefined]).map((b, j) => ({ a, b, rank: i + j })))
    .filter(({ a, b }) => a || b)
    .sort((x, y) => x.rank - y.rank);
  const until = Date.now() + OTHER_TERMINALS_MS;
  /** The way to a terminal without public transport: on foot, and only by a shared bike. */
  let walk: { res: MotisPlan; fast: ReturnType<typeof fastestDirect> } | undefined;
  let ride: MotisPlan | undefined;
  for (const { a, b, rank } of pairs) {
    if (rank && Date.now() > until) break;
    const query = new URLSearchParams(params);
    if (a) query.set("fromPlace", `${a.lat},${a.lon}`);
    if (b) query.set("toPlace", `${b.lat},${b.lon}`);
    // (of the others it isn't known yet whether they are the answer)
    const early = rank ? undefined : deps.early;
    const named = early && ((res: MotisPlan) => early(nameTerminals(res, a, b)));
    const found = await planBetween({ ...deps, early: named }, query, signal);
    const res = nameTerminals(found, a, b);
    // (no bus to a terminal farther away instead of a shorter walk)
    const { fast } = walk ?? {};
    if (found.itineraries.some((it) => !fast || !slowerThanDirect(it, fast))) return res;
    const direct = fastestDirect(found.direct.filter(stepFree), directFactor(params));
    if (Number.isFinite(direct.walk)) walk ??= { res, fast: direct };
    else if (res.direct.length) ride ??= res;
  }
  if (walk) return walk.res;
  // (a shared bike to a terminal must not hide the bus to the airport either)
  const middle = await planBetween({ ...deps, early: undefined }, params, signal);
  return ride && !middle.itineraries.length ? ride : middle;
}

/** How much longer than walking the whole way a trip may take (MOTIS' parameter). */
function directFactor(params: URLSearchParams): number {
  const factor = Number(params.get("fastestDirectFactor") ?? "1");
  return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

/** A plan with what its trips' chances can be asked for with, while the trips may still change. */
type Askable = MotisPlan & {
  asking?: Parameters<typeof chancesOf>[1];
  /** When the last trip arrives that was left out because it has gone (epoch seconds). */
  gone?: number;
};

/** The plan with the id for `/v6/chances`, if they may be asked for: their answer goes by the order of its trips. */
function withChancesId({ chances }: PlanDeps, { asking, ...res }: Askable): MotisPlan {
  const of = asking && chancesOf(res.itineraries, asking);
  if (!of || !chances) return res;
  const id = randomUUID();
  chances.set(id, of);
  return { ...res, chancesId: id };
}

/**
 * "Earlier" goes on with the trips left out because they have gone: who asks for it may still want
 * to see them. A trip of this page that arrives before one of them is on both: the apps show it once.
 */
function goneAreEarlier({ gone, ...res }: Askable): Askable {
  const from = Number(/^EARLIER\|(\d+)$/.exec(res.previousPageCursor ?? "")?.[1]);
  if (gone === undefined || Number.isNaN(from)) return res;
  return { ...res, previousPageCursor: `EARLIER|${Math.max(from, gone + 60)}` };
}

async function planBetween(
  deps: PlanDeps,
  params: URLSearchParams,
  signal?: AbortSignal,
): Promise<MotisPlan> {
  const result = await planTrips(deps, params, signal);
  const done = (res: Askable) => withChancesId(deps, goneAreEarlier(res));
  // MOTIS keeps only the faster access to each departure. If the time of a
  // filled leg rules out the bike, ask again with the walks so the bus stays.
  if (!deps.rentalOpen) return done(result);
  const { rentalOpen, following } = deps;
  // the trip somebody is on stays, and stays the first (`Following.own`)
  const theirs = following?.rest;
  const open = result.itineraries.filter((it) => it === theirs || rentalOpen(it));
  if (open.length === result.itineraries.length) return done(result);
  const { rental: _rental, early: _early, ...onFoot } = deps;
  const walked = await planTrips(onFoot, params, signal).catch(() => {
    signal?.throwIfAborted();
    return undefined;
  });
  // (from here on no chances with the ways of `result`: some are on the vehicles that are closed)
  const { asking: _asking, ...found } = result;
  if (!walked) return done({ ...found, itineraries: open });
  // MOTIS sizes pages by the trips it finds. Continue from the nearer
  // cursor, or the next page could skip departures only reachable on foot.
  const rides = pageOf(result, params);
  const walks = pageOf(walked, params);
  const shorter = rides && walks && (rides.back ? walks.from > rides.from : walks.to < rides.to);
  const page = shorter ? walks : rides;
  // (on their way nobody pages, and to stay in the vehicle is a way that starts now)
  const onPage = (it: MotisItinerary) => !!following || !page || isOn(page, timeOn(page, it));
  const itineraries = open.filter(onPage);
  const key = (it: MotisItinerary) =>
    JSON.stringify(
      it.legs
        .filter((l) => l.tripId)
        .map((l) => [l.tripId, l.scheduledStartTime, l.from.stopId, l.to.stopId]),
    );
  const kept = new Map(itineraries.map((it) => [key(it), it]));
  const recommended = itineraries.some((it) => it.recommended);
  for (const it of walked.itineraries) {
    if (!onPage(it)) continue;
    const same = kept.get(key(it));
    // (the one suggested before may be on the closed vehicle)
    if (same && it.recommended && !recommended) same.recommended = true;
    if (same) continue;
    if (recommended) delete it.recommended;
    itineraries.push(it);
  }
  itineraries.sort(
    (a, b) =>
      Number(b === theirs) - Number(a === theirs) ||
      Date.parse(a.startTime) - Date.parse(b.startTime) ||
      Date.parse(a.endTime) - Date.parse(b.endTime),
  );
  const direct = [
    ...walked.direct,
    ...result.direct.filter((it) => it.legs.some((l) => l.rental)),
  ].sort((a, b) => a.duration - b.duration);
  const { asking } = walked;
  const gone = Math.max(result.gone ?? 0, walked.gone ?? 0);
  const merged = { ...(shorter ? walked : found), itineraries, direct };
  return done({ ...merged, ...(asking ? { asking } : {}), ...(gone ? { gone } : {}) });
}

async function planTrips(
  deps: PlanDeps,
  params: URLSearchParams,
  signal?: AbortSignal,
): Promise<Askable> {
  const began = Date.now();
  const from = parsePlace(params.get("fromPlace"));
  const to = parsePlace(params.get("toPlace"));
  if (!from || !to) throw new PlanError(400, "fromPlace and toPlace must be coordinates");
  const arriveBy = params.get("arriveBy") === "true";
  const timeParam = params.get("time");
  const now = (deps.now ?? (() => new Date()))();
  const time = timeParam ? new Date(timeParam) : now;
  if (Number.isNaN(time.getTime())) throw new PlanError(400, "invalid time");
  const preModes = modes(params, "preTransitModes");
  const postModes = modes(params, "postTransitModes");
  const directModes = modes(params, "directModes");
  // (the apps ask for 45 min on foot when they find nothing within 15)
  const preMax = seconds(params, "maxPreTransitTime", 900, LONG_WALK_S);
  const postMax = seconds(params, "maxPostTransitTime", 900, LONG_WALK_S);
  const directMax = seconds(params, "maxDirectTime", 1800, deps.maxDirectS);
  // MOTIS returns the direct trips on the first page only
  const firstPage = !params.get("pageCursor");
  // To be there by a time still to come, MOTIS looks back until it has enough trips, also to those
  // that have gone. In whole minutes, as it gives times, and with the delays it knows
  const since =
    firstPage && arriveBy && time > now ? Math.floor(now.getTime() / 60_000) * 60_000 : undefined;
  let gone: number | undefined;
  const canCatch = (it: MotisItinerary) => {
    if (since === undefined || Date.parse(it.startTime) >= since) return true;
    gone = Math.max(gone ?? 0, Date.parse(it.endTime) / 1000);
    return false;
  };
  // MOTIS' parameter: without its street graph MOTIS ignores it, so the walks (ours) are
  // step-free here; shared bikes and scooters are no option in a wheelchair
  const wheelchair = params.get("pedestrianProfile") === "WHEELCHAIR";
  const walking: WalkCosting = wheelchair ? "wheelchair" : "pedestrian";
  if (signal?.aborted) throw new PlanError(499, "aborted");

  // park and ride (CAR at the start): no shared vehicles at the start, both would hand MOTIS
  // CAR offsets and its CAR leg couldn't say which it is. Not in a wheelchair: the walk from
  // the car park isn't checked for steps (withoutSteps looks at the first and last leg)
  const parkRide = preModes.has("CAR") && !wheelchair && !!deps.carParks?.size;
  if (parkRide) preModes.delete("RENTAL");
  const sharing =
    !wheelchair && (preModes.has("RENTAL") || postModes.has("RENTAL") || directModes.has("RENTAL"));
  const rentalAny = sharing && !!deps.rental;
  // With shared vehicles the apps ask for 20 min, which is meant for the ride. Trips are compared
  // with the walk they ask for without, or some slower than walking would be left.
  const walkMax =
    sharing && directMax > 0
      ? Math.max(directMax, Math.min(COMPARED_WALK_S, deps.maxDirectS))
      : directMax;
  const sharedFrom =
    preModes.has("WALK") || preModes.has("RENTAL") || rentalAny
      ? cachedWalk(deps, from, preMax, false, walking)
      : undefined;
  const sharedTo =
    postModes.has("WALK") || postModes.has("RENTAL") || rentalAny
      ? cachedWalk(deps, to, postMax, true, walking)
      : undefined;
  // Bind the walks to this request only after both lookups succeed. If the second
  // throws a 503, there's no Promise.all to handle an abort of the first.
  const walkFromP =
    sharedFrom && signal ? raceAbort(sharedFrom, signal) : Promise.resolve(sharedFrom);
  const walkToP = sharedTo && signal ? raceAbort(sharedTo, signal) : Promise.resolve(sharedTo);
  const [walkFrom, walkTo, walkDirect, rent, parked] = await Promise.all([
    walkFromP,
    walkToP,
    firstPage && directModes.has("WALK")
      ? walkFromP.then((wf) =>
          directWalk(deps.valhalla, from, to, walkMax, time, arriveBy, signal, wf, walking),
        )
      : undefined,
    rentalAny && deps.rental
      ? cachedRental(
          deps.rental,
          {
            from,
            to,
            pre: preModes.has("RENTAL"),
            post: postModes.has("RENTAL"),
            direct: firstPage && directModes.has("RENTAL"),
            preMaxS: Math.min(preMax, deps.maxPrePostS),
            postMaxS: Math.min(postMax, deps.maxPrePostS),
            directMaxS: directMax,
            time,
            arriveBy,
            ...(deps.forOldApps && !namesPublishers(params) && { feeds: deps.forOldApps }),
          },
          walkFromP,
          walkToP,
          signal,
        ).catch((e) => {
          // A rental failure can fall back to walking. A busy server (detach) still returns 503.
          if (signal?.aborted || e instanceof PlanError) throw e;
          console.error(
            `${new Date().toISOString()} sharing failed, planning on foot:`,
            e instanceof Error ? e.message : e,
          );
          return undefined;
        })
      : undefined,
    parkRide && deps.carParks
      ? parkRideSide(
          {
            motis: deps.motis,
            valhalla: deps.valhalla,
            carParks: deps.carParks,
            stationExits: deps.stationExits,
          },
          from,
          deps.maxPrePostS,
          signal,
        ).catch((e) => {
          // without park and ride rather than no plan at all
          if (signal?.aborted) throw e;
          console.error(
            `${new Date().toISOString()} park and ride failed, planning on foot:`,
            e instanceof Error ? e.message : e,
          );
          return undefined;
        })
      : undefined,
  ]);
  const startSides: AccessSide[] = [];
  const destSides: AccessSide[] = [];
  if (preModes.has("WALK") || preModes.has("RENTAL")) startSides.push(walkSide(walkFrom));
  if (postModes.has("WALK") || postModes.has("RENTAL"))
    destSides.push(walkSide(walkTo, wheelchair ? undefined : deps.stationExits));
  const rides =
    rent && deps.rentalOpen ? rent.direct.filter(deps.rentalOpen) : (rent?.direct ?? []);
  if (rent?.start) startSides.push(shorterRides(rent.start, rides));
  if (parked) startSides.push(parked);
  const { following } = deps;
  if (following?.aboard) startSides.push(following.aboard.side);
  if (rent?.dest) destSides.push(shorterRides(rent.dest, rides));
  let direct = [...(walkDirect ? [walkDirect] : []), ...rides].sort(
    (a, b) => a.duration - b.duration,
  );
  // Only the first page is held to the time asked for: earlier and later pages are meant to
  // start before or after it
  const window = firstPage ? { time, arriveBy } : undefined;
  // In a wheelchair the walk the whole way is checked for steps first: one with steps must not
  // keep public transport out (it can't be taken), a step-free detour counts with its own time
  if (wheelchair) direct = await withoutSteps(deps.valhalla, direct, signal, window);
  // only a walk known to be step-free counts
  const usable = wheelchair ? direct.filter(stepFree) : direct;
  // Nothing that takes as long as walking the whole way (MOTIS' rule for all its direct trips)
  // (who is stranded sees both: a ride mustn't go when they have got off for it)
  const fast = fastestDirect(following ? [] : usable, directFactor(params));
  const fromOffsets = pruneOffsets(mergeOffsets(startSides), mergeOffsets(destSides), fast.all);
  const toOffsets = pruneOffsets(mergeOffsets(destSides), mergeOffsets(startSides), fast.all);
  const query = new URLSearchParams(params);
  for (const p of STREET_PARAMS) query.delete(p);
  query.set("directModes", "");
  // the walks between stops of the import (transfers.ts): only the first search has them
  query.set("useRoutedTransfers", "false");

  const keep = (its: MotisItinerary[]) =>
    withoutPointlessDrives(its.filter((it) => !slowerThanDirect(it, fast)));
  const fill = async (res: MotisPlan) => {
    const all = keep(res.itineraries);
    // (a ride routed only now can turn out some minutes longer, now and then longer than the walk:
    // the trip stays, as the walk to its tram isn't in MOTIS' answer)
    const legs = await Promise.all(all.map((it) => fillLegs(it, startSides, destSides)));
    // (a drive to park and ride that takes longer has to start sooner)
    const stays = legs.map(canCatch);
    const [kept, filled] = [all, legs].map((its) => its.filter((_, i) => stays[i])) as [
      MotisItinerary[],
      MotisItinerary[],
    ];
    return { res: { ...res, direct, itineraries: filled }, kept, filled };
  };
  // MOTIS doesn't look for public transport when walking takes ≤ 5 min
  if (!fromOffsets.length || !toOffsets.length || fast.all <= 300)
    // no stop in reach on one side (MOTIS would find nothing either), or right next door
    return {
      from: { name: "START", lat: from.lat, lon: from.lon, vertexType: "NORMAL" },
      to: { name: "END", lat: to.lat, lon: to.lon, vertexType: "NORMAL" },
      direct,
      itineraries: [],
    };
  /** When the searches for better trips must be done (epoch ms), if the first one was slow. */
  const slow: { until?: number } = {};
  // with the walks between stops; not in a wheelchair: they have whatever steps there are
  const routed = new URLSearchParams(query);
  routed.set("useRoutedTransfers", String(!wheelchair));
  /** The search for the ways on after missed changes, if they are asked for. */
  const waysOn = (res: MotisPlan) => {
    if (params.get("missedChanges") !== "true" || !res.itineraries.length) return undefined;
    const until = Math.min(Date.now() + MISSED_CHANGES_MS, began + MISSED_CHANGES_UNTIL_MS);
    const left = () => Math.max(0, until - Date.now());
    const ended = left() > 0 ? AbortSignal.timeout(left()) : AbortSignal.abort();
    const stop = signal ? AbortSignal.any([signal, ended]) : ended;
    const search: SearchOn = async (q, departures) => {
      const found = await deps.motis.departures(q, departures, toOffsets, left(), stop, deps.turn);
      const complete = async (itineraries: MotisItinerary[]) => {
        for (const { legs } of itineraries) nameTrains(legs);
        const filled = await Promise.all(itineraries.map((it) => fillLegs(it, [], destSides)));
        return wheelchair ? withoutSteps(deps.valhalla, filled, signal, undefined) : filled;
      };
      return Promise.all(found.map((its) => its && complete(its).catch(() => undefined)));
    };
    return { search, stop };
  };
  /** Those of MOTIS' first trips: most stay in the plan. */
  let ahead: WaysAhead | undefined;
  /** The trips with what each missed change costs, if asked for: last, over the whole plan. */
  const weighed = async (res: MotisPlan): Promise<MotisItinerary[]> => {
    const ways = waysOn(res);
    if (!ways) return res.itineraries;
    // no trip is recommended where walking is quicker than all of them
    const suggesting = firstPage && !quickestOnFoot(res);
    const { search, stop } = ways;
    const o = { query: routed, arriveBy, firstPage: suggesting, search, signal: stop, ahead };
    const itineraries = await suggest(res.itineraries, o);
    signal?.throwIfAborted();
    return itineraries;
  };
  /** The trip somebody is on first, then the other ways, among them to stay where they sit. */
  const withTheirs = async (
    found: MotisItinerary[],
    { rest, aboard, isGone }: NonNullable<PlanDeps["following"]>,
  ): Promise<MotisItinerary[]> => {
    const others = isGone ? found.filter((it) => !it.legs.some(isGone)) : found;
    const end = { name: "END", lat: to.lat, lon: to.lon };
    const staying = aboard?.staying(toOffsets, end);
    const stepFree = async (its: MotisItinerary[]) =>
      wheelchair ? withoutSteps(deps.valhalla, its, signal, undefined) : its;
    const ways = [
      ...(staying ? await stepFree([await fillLegs(staying, [], destSides)]) : []),
      // (MOTIS doesn't know that one changes from a vehicle to the first of its own)
      ...(aboard
        ? others.flatMap((it) =>
            staysOn(it, aboard.numbers) ? [] : [{ ...it, transfers: it.transfers + 1 }],
          )
        : others),
    ];
    // (in a wheelchair a way with steps is no way on)
    const open = ways.filter((it) => !it.legs.some((l) => l.steps));
    return rest ? [rest, ...open.filter((it) => !isSameTrip(it, rest))] : open;
  };
  const askable = async (found: MotisPlan): Promise<Askable> => {
    const res = following
      ? { ...found, itineraries: await withTheirs(found.itineraries, following) }
      : found;
    const answer = { ...res, ...(gone !== undefined ? { gone } : {}) };
    if (params.get("chances") !== "true") return answer;
    const asking = {
      query: routed,
      fromOffsets,
      toOffsets,
      deadline: arriveBy ? time.getTime() : following?.deadline,
      ...(following
        ? {
            following: {
              now: time.getTime(),
              aboard: !!following.aboard,
              own: !!following.rest,
              broken: !!following.broken,
              suggested: !!following.suggested,
            },
          }
        : {}),
    };
    return { ...answer, asking };
  };
  const ask = (q: URLSearchParams, stop = signal) =>
    deps.motis.plan(q, fromOffsets, toOffsets, stop, deps.turn, following?.aboard);
  /** The first trips for who waits, without those that most likely won't be in the plan. */
  const showEarly = async (res: MotisPlan) => {
    const trips = keep(res.itineraries);
    // (`withoutMuchSlowerThanWalking` may have something to say about them)
    const onFoot = distanceM(from, to) / deps.valhalla.walkSpeed;
    if (!trips.length || trips.some((it) => it.duration >= MUCH_SLOWER * onFoot)) return;
    const o = { arriveBy, firstPage: firstPage && !quickestOnFoot({ ...res, direct }) };
    const likely = params.get("missedChanges") === "true" ? suggestBy(trips, new Map(), o) : trips;
    const { res: first } = await fill({ ...res, itineraries: likely });
    if (!first.itineraries.length || signal?.aborted) return;
    // (they stay, with their "Earlier", if the connection breaks before the plan is there)
    deps.early?.(goneAreEarlier(gone === undefined ? first : { ...first, gone }));
  };
  const search = async (
    first?: (res: MotisPlan, trips: MotisItinerary[], tookMs: number) => void,
  ) => {
    const began = Date.now();
    const found = await ask(wheelchair ? query : routed);
    const res = { ...found, itineraries: found.itineraries.filter(canCatch) };
    if (wheelchair) return res;
    const tookMs = Date.now() - began;
    // (whatever is wrong with them, the plan will say)
    if (deps.early) showEarly(res).catch(() => {});
    if (tookMs > SLOW_MS) slow.until = Date.now() + Math.round(tookMs * SLOW_MORE);
    try {
      const repaired = withoutPointlessWalks(
        res.itineraries,
        query,
        window?.time,
        (q) => {
          if (!slow.until) return ask(q);
          const leftMs = Math.max(0, slow.until - Date.now());
          q.set("timeout", String(Math.max(1, Math.ceil(leftMs / 1000))));
          const deadline = AbortSignal.timeout(leftMs);
          const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
          return raceAbort(ask(q, stop), stop);
        },
        since,
      );
      repaired.catch(() => {}); // (awaited below)
      if (!slow.until) {
        // (after it: in the line for MOTIS it comes first)
        const trips = keep(res.itineraries);
        const ways = waysOn({ ...res, itineraries: trips });
        if (ways) ahead = waysAhead(trips, routed, ways.search, ways.stop);
        first?.(res, trips, tookMs);
      }
      return { ...res, itineraries: await repaired };
    } catch (e) {
      // (the trips are right, some may walk more than they need to)
      if (signal?.aborted) throw e;
      console.error(
        `${new Date().toISOString()} plan without walks between stops failed:`,
        e instanceof Error ? e.message : e,
      );
      return res;
    }
  };
  if (wheelchair) {
    const { res, filled } = await search().then(fill);
    const itineraries = await withoutSteps(
      deps.valhalla,
      filled,
      signal,
      window && { ...window, since },
    );
    return askable({ ...res, itineraries: await weighed({ ...res, itineraries }) });
  }
  const shown = async (found: MotisPlan) => {
    let res = found;
    // (a walk known already has dropped all that is slower)
    if (!following && directModes.has("WALK") && directMax > 0 && !Number.isFinite(fast.walk)) {
      const deadline = AbortSignal.timeout(COMPARE_MS);
      const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const walk = () => directWalk(deps.valhalla, from, to, deps.maxDirectS, time, arriveBy, stop);
      try {
        res = await withoutMuchSlowerThanWalking(
          found,
          distanceM(from, to) / deps.valhalla.walkSpeed,
          () => raceAbort(walk(), stop),
          firstPage,
        );
      } catch (e) {
        if (signal?.aborted) throw e;
        console.error(
          `${new Date().toISOString()} walk to compare with failed:`,
          e instanceof Error ? e.message : e,
        );
      }
    }
    const itineraries = await fillTransfers(deps.valhalla, res.itineraries, weighed(res), signal);
    return askable({ ...res, itineraries });
  };
  // not for one trip only (the duration on the app's tab, asked for with every route): they
  // take MOTIS as long again
  const quick = params.get("numItineraries") === "1";
  const onFoot = preModes.has("WALK") && postModes.has("WALK");
  if (quick || !onFoot || Math.min(preMax, postMax) >= LONG_WALK_S)
    return shown((await search().then(fill)).res);
  const input: LongWalkInput = {
    query,
    preMaxS: preMax,
    postMaxS: postMax,
    fast,
    canCatch,
    otherStart: startSides.slice(1),
    otherDest: destSides.slice(1),
    ...(deps.stationExits ? { exits: deps.stationExits } : {}),
  };
  const over = new AbortController();
  const stop = signal ? AbortSignal.any([signal, over.signal]) : over.signal;
  const longer = (trees: Promise<LongWalkTrees>) => {
    const s = trees.then((t) => {
      stop.throwIfAborted();
      return longWalkSearch(deps, t, input, stop);
    });
    s.catch(() => {}); // (whoever needs it awaits it)
    return s;
  };
  // What doesn't depend on MOTIS' first answer starts next to it: the trees take as long
  let early: ReturnType<typeof longer> | undefined;
  const inTime = plansAhead < MAX_AHEAD;
  if (inTime) plansAhead++;
  try {
    const asked = Date.now();
    const plain = search((res, trips, tookMs) => {
      // and what probably does not change any more, next to `withoutPointlessWalks`
      const page = pageOf(res, query);
      const day = page && stretches(page)[0];
      if (!early || !day || tookMs * shareOf(day, page) > LONG_WALK_EARLY_MS) return;
      const until = Date.now() + LONG_WALK_MS;
      early.then((s) => (s.any ? s.find(day, trips, until) : undefined)).catch(() => {});
    }).then(fill);
    if (inTime) early = longer(longWalkTrees(deps, from, to));
    const found = await plain;
    const page = pageOf(found.res, query);
    const day = page && stretches(page)[0];
    if (!page || !day) return await shown(found.res);
    const tookMs = Date.now() - asked;
    const leftMs = slow.until ? slow.until - Date.now() : LONG_WALK_MS;
    if (
      tookMs * shareOf(day, page) > Math.min(LONG_WALK_SEARCH_MS, leftMs) ||
      tookMs > LONG_WALK_LAST_MS
    )
      return await shown(found.res);
    const deadline = AbortSignal.timeout(leftMs);
    const until = Date.now() + leftMs;
    const res = await raceAbort(
      longWalkLimiter.run(() => {
        deadline.throwIfAborted();
        stop.throwIfAborted();
        const s = early ?? longer(longWalkTrees(deps, from, to));
        return planLongWalks(found, page, input, s, until, !!slow.until);
      }),
      signal ? AbortSignal.any([signal, deadline]) : deadline,
    ).catch((e) => {
      // the plain trips are right without them
      if (!signal?.aborted)
        console.error(
          `${new Date().toISOString()} longer walks failed:`,
          e instanceof Error ? e.message : e,
        );
      return found.res;
    });
    over.abort();
    return await shown(res);
  } finally {
    over.abort();
    // the trees go on without the plan
    const free = () => {
      plansAhead--;
    };
    if (early) early.then(free, free);
    else if (inTime) free();
  }
}

/** The part of a page that a stretch of it covers. */
const shareOf = (stretch: Page, page: Page): number =>
  (stretch.to - stretch.from) / (page.to - page.from);

/** Longer than this nobody waits for what a missed change costs: the plan goes without. */
const MISSED_CHANGES_MS = 2500;
/**
 * Nor later than this after the plan began: the apps give up after 15 s, and the walks at the
 * changes (transfers.ts) come after it. A slow first search leaves less time, or none.
 */
const MISSED_CHANGES_UNTIL_MS = 12_000;

/** Whether walking the whole way takes no longer than any trip: the apps then list the walk too. */
function quickestOnFoot({ direct = [], itineraries }: MotisPlan): boolean {
  const walks = direct.filter((it) => stepFree(it) && it.legs.every((l) => l.mode === "WALK"));
  const walk = Math.min(...walks.map((it) => it.duration));
  return itineraries.every((it) => it.duration >= walk);
}

/** The longest walk every trip is compared with: the apps' limit for one without sharing. */
const COMPARED_WALK_S = 3600;

/** After this a plan goes out without comparing it with a long walk. */
const COMPARE_MS = 2_000;

/** A trip that takes this many times as long as walking the whole way is none. */
const MUCH_SLOWER = 3;

/**
 * Every trip is compared with a walk of up to an hour (COMPARED_WALK_S). Beyond that nobody
 * compared: from the Gare du Nord to the Gare de Lyon, 67 min on foot, came trains by way of
 * Strasbourg. Such trips are dropped, and the walk is shown if no trip that is left is faster.
 * One that is only slower than a long walk stays: many would rather sit in a bus.
 * (docs/data-sources/transit.md#much-slower-than-walking)
 */
export async function withoutMuchSlowerThanWalking(
  res: MotisPlan,
  /** no walk is faster (seconds): most plans need no route */
  atLeastS: number,
  walk: () => Promise<MotisItinerary | undefined>,
  /** the direct ways are on the first page only */
  firstPage: boolean,
): Promise<MotisPlan> {
  if (!res.itineraries.some((it) => it.duration >= MUCH_SLOWER * atLeastS)) return res;
  const onFoot = await walk();
  if (!onFoot) return res;
  const itineraries = res.itineraries.filter((it) => it.duration < MUCH_SLOWER * onFoot.duration);
  if (itineraries.length === res.itineraries.length) return res;
  const faster = itineraries.some((it) => it.duration < onFoot.duration);
  return {
    ...res,
    itineraries,
    direct: firstPage && !faster ? [onFoot, ...(res.direct ?? [])] : res.direct,
  };
}

/**
 * A drive to park and ride must save time: MOTIS keeps one for its fewer changes even when a
 * trip without it leaves no earlier and arrives no later (from the middle of Köln: 81 min by
 * car and S-Bahn next to 43 min by tram and train). Such drives are dropped.
 */
export function withoutPointlessDrives(itineraries: MotisItinerary[]): MotisItinerary[] {
  const drives = (it: MotisItinerary) => it.legs[0]?.mode === "CAR";
  const others = itineraries.filter((it) => !drives(it));
  return itineraries.filter(
    (it) =>
      !drives(it) ||
      !others.some(
        (o) =>
          Date.parse(o.startTime) >= Date.parse(it.startTime) &&
          Date.parse(o.endTime) <= Date.parse(it.endTime),
      ),
  );
}

/** At most this many spots are routed around in a walk (Valhalla's limit is 50). */
const MAX_AVOIDED = 10;

type StepFreeWalk =
  | {
      ok: true;
      replacement?: {
        timeS: number;
        distM: number;
        shape: Array<[number, number]>;
        nearby?: boolean;
      };
    }
  /** The walk couldn't be checked (no map match, an error): not known either way. */
  | { ok: true; unchecked: true }
  | { ok: false };

/**
 * The walks to the first and from the last stop (or the whole way) without steps or
 * escalators. Valhalla's wheelchair costing still takes escalators and sometimes steps (the
 * walking trees reach Bonn Hbf's platforms by escalator): such a walk is routed again around
 * them, up to three times. The trip then starts that much earlier (first walk) or arrives
 * later (last walk); a walk with no step-free way stays, marked `steps: true` for the app.
 * Each walk is checked once (the same walk is in several trips); one that can't be checked
 * is kept as it is, marked `stepsUnchecked` (it doesn't count as step-free for the cutoff).
 */
export async function withoutSteps(
  valhalla: Pick<Valhalla, "stepsOn" | "routeAvoiding">,
  itineraries: MotisItinerary[],
  signal?: AbortSignal,
  /**
   * The trip asked for: a longer step-free walk must not make a trip start before `time`
   * (or, arriving by `time`, end after it or start before `since`). Then the walk stays as it
   * was, marked.
   */
  window?: { time: Date; arriveBy: boolean; since?: number | undefined },
): Promise<MotisItinerary[]> {
  // in whole minutes, as MOTIS and the legs give times: "leave now" at 14:54:30 means 14:54
  const minute = (ms: number) => Math.floor(ms / 60_000);
  const fits = (startMs: number, endMs: number) =>
    !window ||
    (window.arriveBy
      ? minute(endMs) <= minute(window.time.getTime()) &&
        minute(startMs) >= minute(window.since ?? 0)
      : minute(startMs) >= minute(window.time.getTime()));
  const checks = new Map<string, Promise<StepFreeWalk>>();
  const pin = (p: MotisPlace) => p.vertexType === "NORMAL" && !p.stopId;
  const endpoint = (p: MotisPlace) => `${p.lat},${p.lon},${pin(p)}`;
  const check = (leg: MotisLeg): Promise<StepFreeWalk> => {
    const key = `${endpoint(leg.from)}|${endpoint(leg.to)}|${leg.legGeometry.points}`;
    let v = checks.get(key);
    if (!v) {
      // known to have steps: an error on the way round must not clear that
      let stairs = false;
      v = (async (): Promise<StepFreeWalk> => {
        let spots = await valhalla.stepsOn(leg.legGeometry.points, signal);
        if (!spots) return { ok: true, unchecked: true };
        if (!spots.length) return { ok: true };
        stairs = true;
        // Only try adjacent paths at user pins on the original walk, never at a platform.
        const pins = {
          start: pin(leg.from) ? spots[0]?.start : undefined,
          end: pin(leg.to) ? spots.at(-1)?.end : undefined,
          direct: pin(leg.from) && pin(leg.to) ? leg.legGeometry.points : undefined,
        };
        const avoided: LatLon[] = [];
        for (let round = 0; round < 3 && spots.length; round++) {
          avoided.push(...spots);
          if (avoided.length > MAX_AVOIDED) break;
          const alt = await valhalla.routeAvoiding(
            leg.from,
            leg.to,
            avoided,
            signal,
            round === 0 ? pins : undefined,
          );
          if (!alt) break;
          const found = await valhalla.stepsOn(alt.shape, signal);
          // a way round that can't be checked isn't known to be step-free
          if (!found || (alt.nearby && found.length)) break;
          spots = found;
          if (!spots.length)
            return {
              ok: true,
              replacement: {
                timeS: alt.timeS,
                distM: alt.distM,
                nearby: alt.nearby,
                shape: [
                  [leg.from.lat, leg.from.lon],
                  ...decodePolyline(alt.shape, 6).map(swapLatLon),
                  [leg.to.lat, leg.to.lon],
                ],
              },
            };
        }
        return { ok: false };
      })().catch((): StepFreeWalk => (stairs ? { ok: false } : { ok: true, unchecked: true }));
      checks.set(key, v);
    }
    return v;
  };
  const isWalk = (l: MotisLeg | undefined): l is MotisLeg =>
    !!l && l.mode === "WALK" && !!l.legGeometry.points;
  return Promise.all(
    itineraries.map(async (it) => {
      const legs = [...it.legs];
      const firstIndex = 0;
      const lastIndex = legs.length - 1;
      // The walks can be checked together, but apply the first detour before testing
      // the last against the trip's time window. A direct walk has just one check.
      const walks = [...new Set([firstIndex, lastIndex])].flatMap((i) => {
        const leg = legs[i];
        return isWalk(leg) ? [{ i, leg, result: check(leg) }] : [];
      });
      for (const { i, leg, result } of walks) {
        const r = await result;
        if (!r.ok) {
          legs[i] = { ...leg, steps: true };
          continue;
        }
        if ("unchecked" in r) {
          legs[i] = { ...leg, stepsUnchecked: true };
          continue;
        }
        if (!r.replacement) continue;
        // the first walk ends when the ride starts, any other walk starts when it ends; a
        // walk the whole way keeps the end when arriving by a time
        const keepEnd = i === firstIndex && (legs.length > 1 || window?.arriveBy === true);
        const startMs = keepEnd
          ? Date.parse(leg.endTime) - r.replacement.timeS * 1000
          : Date.parse(leg.startTime);
        const endMs = startMs + r.replacement.timeS * 1000;
        const tripStart = i === firstIndex ? startMs : Date.parse(legs[0]?.startTime ?? "");
        const tripEnd = i === lastIndex ? endMs : Date.parse(legs[lastIndex]?.endTime ?? "");
        if (!fits(tripStart, tripEnd)) {
          // the step-free way is too long for this trip
          legs[i] = { ...leg, steps: true };
          continue;
        }
        const replacement = streetLeg(
          "WALK",
          leg.from,
          leg.to,
          startMs,
          r.replacement.timeS,
          r.replacement.distM,
          r.replacement.shape,
        );
        // The short link from the pin to the nearby path may be on another floor.
        // Keep a warning and don't let this walk rule out public transport.
        if (r.replacement.nearby) replacement.stepsUnchecked = true;
        legs[i] = replacement;
      }
      const s0 = legs[0]?.startTime ?? it.startTime;
      const e0 = legs[legs.length - 1]?.endTime ?? it.endTime;
      return {
        ...it,
        legs,
        startTime: s0,
        endTime: e0,
        duration: Math.round((Date.parse(e0) - Date.parse(s0)) / 1000),
      };
    }),
  );
}

const minutes = (s: number) => Math.round(s / 60) * 60;

/**
 * The fastest direct walk (seconds, whole minutes), and `all`: what every trip has to beat. MOTIS
 * counts a direct ride too, but then a bike of 14 min hides every tram of 15, for people who'd
 * rather not ride as well.
 */
export function fastestDirect(direct: MotisItinerary[], factor = 1): { all: number; walk: number } {
  let walk = Number.POSITIVE_INFINITY;
  for (const d of direct)
    if (!d.legs.some((l) => l.mode === "RENTAL")) walk = Math.min(walk, minutes(d.duration));
  return { all: minutes(walk * factor), walk };
}

/**
 * Without the rides to (from) a stop that take as long as riding the whole way. They have to go
 * before MOTIS plans: of the trips with the same tram it answers only the one that gets to it
 * sooner, so if a trip with a ride were left out of its answer, the tram would be gone, though
 * one can walk to it.
 */
function shorterRides(side: AccessSide, direct: MotisItinerary[]): AccessSide {
  const ride = Math.min(...direct.map((d) => minutes(d.duration)));
  return { ...side, offsets: side.offsets.filter((o) => o.duration < ride) };
}

/**
 * MOTIS' remove_slower_than_fastest_direct: an offset that, with the shortest one on the
 * other side, takes as long as walking the whole way can't be part of a faster trip.
 */
export function pruneOffsets(
  side: PlanOffset[],
  other: PlanOffset[],
  fastestS: number,
): PlanOffset[] {
  if (!Number.isFinite(fastestS) || !other.length) return side;
  const minOther = Math.min(...other.map((o) => o.duration));
  return side.filter((o) => o.duration + minOther < fastestS);
}

/**
 * MOTIS' direct_filter and nigiri's bound: an itinerary is dropped when it takes as long as
 * walking the whole way, or walks as long as that at its start, its end or both together.
 */
export function slowerThanDirect(it: MotisItinerary, fast: { all: number; walk: number }): boolean {
  if (minutes(it.duration) >= fast.all) return true;
  const first = it.legs[0];
  const last = it.legs[it.legs.length - 1];
  const offsetLeg = (l: MotisLeg | undefined, end: "START" | "END") =>
    l &&
    (end === "START"
      ? l.from.name === "START" && !l.from.stopId
      : l.to.name === "END" && !l.to.stopId)
      ? l
      : undefined;
  const a = offsetLeg(first, "START");
  const b = it.legs.length > 1 ? offsetLeg(last, "END") : undefined;
  const walked = (l: MotisLeg | undefined) => (l?.mode === "WALK" ? l.duration : 0);
  return walked(a) + walked(b) >= fast.walk;
}

/** One offset per stop and mode: the fastest. */
function mergeOffsets(sides: AccessSide[]): PlanOffset[] {
  const best = new Map<string, PlanOffset>();
  for (const s of sides)
    for (const o of s.offsets) {
      const key = `${o.stopId}\u0000${o.mode}`;
      const prev = best.get(key);
      if (!prev || o.duration < prev.duration) best.set(key, o);
    }
  return [...best.values()];
}

export { ceilMinutes };
