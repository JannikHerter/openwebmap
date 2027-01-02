/*
 * An Outing (GLOSSARY.md): the Approach from home to the start of a Tour, the Tour itself on
 * foot or by bike, and the Return from its end, with one overall time. Put together here from
 * the existing APIs, not by a server endpoint (ADR 0019): the transit service for public
 * transport, Valhalla for the car and the walks. Kotlin port: core/outing/Outing.kt.
 */
import {
  DEFAULT_ROUTE_OPTIONS,
  fetchLiveRoute,
  type Route,
  type RouteOptions,
  routeSpeed,
  type StreetMode,
} from "../directions/valhalla.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { loadZones } from "../lib/zone.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";
import type { TransitTime } from "../state.tsx";
import {
  hikersCarParks,
  optionsQuery,
  planTransit,
  type TransitItinerary,
  type TransitQuery,
} from "../transit/motis.ts";
import { fromLocalInput, toLocalInput } from "../transit/time.ts";

/**
 * How the Approach and the Return go: public transport (and walking), by car, or by car to a
 * park-and-ride car park and on by public transport (and back to it).
 */
export type ApproachMode = "transit" | "car" | "parkride";

/** What the user chose for an Outing (the Tour is the trip in the directions panel). */
export interface OutingSettings {
  approach: ApproachMode;
  /** Where the Approach starts and the Return ends; unset: Home, else the current location. */
  from?: Place;
}

/** One way between home and the Tour: a public transport itinerary, or a drive and a walk. */
export interface OutingLeg {
  /** Epoch ms. */
  start: number;
  end: number;
  itinerary?: TransitItinerary;
  drive?: Route;
  /** The way on foot between the car and the Tour (ridden, on a bike Tour: its `costing` says). */
  walk?: Route;
}

export interface OutingPlan {
  approach: OutingLeg;
  tourStart: number;
  tourEnd: number;
  tourS: number;
  /** The Tour's time is DIN 33466 hiking time (else the router's). */
  tourDin: boolean;
  /** The Return from the Tour's estimated end; missing when none was found that day. */
  ret?: OutingLeg;
  /** By public transport: the last Return that still gets home that day. */
  lastReturn?: OutingLeg;
  /** The Tour ends after the last Return leaves (or none goes at all). */
  late: boolean;
  /**
   * By car: the car park the app suggests near the Tour's start (none named nearby: unset).
   * Park and ride: the car park the Approach drives to, where the Return goes back to.
   */
  parking?: Place;
}

/**
 * Walking time by DIN 33466, the German standard for hiking signs: 4 km/h on the flat, 300 m
 * up or 500 m down an hour; the longer of the two plus half the shorter.
 */
export function din33466S(distanceM: number, ascentM: number, descentM: number): number {
  const flat = distanceM / 4000;
  const vertical = ascentM / 300 + descentM / 500;
  return Math.round((Math.max(flat, vertical) + Math.min(flat, vertical) / 2) * 3600);
}

/**
 * Use DIN 33466 for walks with heights. A personal walking speed can lengthen the
 * Tour, but must never cut the time allowed for climbs and descents.
 */
export function tourDuration(
  route: Route,
  mode: StreetMode,
  options: RouteOptions = DEFAULT_ROUTE_OPTIONS,
): { seconds: number; din: boolean } {
  if (mode === "pedestrian" && !options.wheelchair && route.elevation) {
    const seconds = din33466S(route.lengthM, route.elevation.ascentM, route.elevation.descentM);
    if (routeSpeed(mode, options) === undefined || seconds >= route.timeS)
      return { seconds, din: true };
  }
  return { seconds: route.timeS, din: false };
}

/** A Tour's end this close to the car is walked back to without asking public transport. */
const BACK_TO_CAR_WALK_M = 300;
/** Car parks this far from the Tour's start are offered (straight line). */
const PARKING_RADIUS_KM = 1;
/** A car route ending this close to the Tour's start needs no walk from the car. */
const NO_WALK_M = 50;
/** Walking back to the car this much longer than the last bus would have taken is worth a warning. */
const LATE_WALK_EXTRA_S = 30 * 60;
/** Give fast answers (including no nearby stop) time to rule out a needless plan home. */
const LAST_RETURN_DELAY_MS = 400;
/** Only look ahead when the Tour and up to three hours each way still fit today. */
const TRAVEL_BOTH_WAYS_MS = 6 * 3_600_000;

const leg = (it: TransitItinerary): OutingLeg => ({ start: it.start, end: it.end, itinerary: it });

/** The itinerary that arrives first (leaving at a time) or leaves last (arriving by one). */
export function bestItinerary(
  itineraries: TransitItinerary[],
  arriveBy: boolean,
): TransitItinerary | undefined {
  const usable = itineraries.filter((it) => !it.cancelled);
  if (!usable.length) return undefined;
  return usable.reduce((best, it) =>
    arriveBy ? (it.start > best.start ? it : best) : it.end < best.end ? it : best,
  );
}

/** The end of the day `ms` falls on in a zone (23:59): "the last connection home that day". */
export function endOfDay(ms: number, timeZone: string): number {
  return fromLocalInput(`${toLocalInput(ms, timeZone).slice(0, 10)}T23:59`, timeZone) as number;
}

export interface OutingDeps {
  plan(
    q: TransitQuery,
    signal?: AbortSignal,
    beforeLongWalk?: () => Promise<void> | void,
  ): Promise<{ itineraries: TransitItinerary[]; walk?: TransitItinerary }>;
  route(
    waypoints: LngLat[],
    mode: StreetMode,
    options: RouteOptions,
    signal?: AbortSignal,
    when?: TransitTime,
  ): Promise<Route[]>;
  parkings(near: LngLat, signal?: AbortSignal): Promise<Place[]>;
}

const realDeps: OutingDeps = {
  plan: planTransit,
  // one route, no alternatives or labels: only the first is used
  route: (waypoints, mode, options, signal, when) =>
    fetchLiveRoute(waypoints, mode, options, signal, when).then((r) => [r]),
  // named car parks from search, and those OSM marks for hikers (hiking=yes) from the transit
  // service, which search doesn't know
  parkings: (near, signal) =>
    Promise.all([
      nearbyPlaces(near, ["amenity:parking"], { radiusKm: PARKING_RADIUS_KM, limit: 20, signal }),
      hikersCarParks(near, PARKING_RADIUS_KM * 1000, signal).catch(() => []),
    ]).then(([named, hikers]) => [...hikers, ...named]),
};

/** Car parks for hikers: tagged so in OSM, or named so ("Wanderparkplatz", "hikers' car park"). */
const HIKING_NAME = /wander|hiking|hiker|randonn|wandel/i;

/**
 * The car park for a Tour: the nearest one for hikers (`hiking`, or by its name), else the
 * nearest. Hikers' car parks are where paths start and where parking is meant for the day.
 */
export function chooseParking(places: Place[], tourFrom: LngLat): Place | undefined {
  const near = (a: Place, b: Place) =>
    distanceM(tourFrom, a.lngLat) - distanceM(tourFrom, b.lngLat);
  const hikers = places.filter((p) => p.hiking || HIKING_NAME.test(p.name));
  return [...hikers].sort(near)[0] ?? [...places].sort(near)[0];
}

async function transitLeg(
  deps: OutingDeps,
  from: LngLat,
  to: LngLat,
  time: number,
  arriveBy: boolean,
  options: RouteOptions,
  signal?: AbortSignal,
  {
    latestStart = Number.POSITIVE_INFINITY,
    beforeLongWalk,
  }: {
    /** Epoch ms: leaving later is no way back that day. */
    latestStart?: number;
    beforeLongWalk?: () => Promise<void> | void;
  } = {},
): Promise<OutingLeg | undefined> {
  const plan = await deps.plan(
    {
      from,
      to,
      time,
      arriveBy,
      ...optionsQuery({ ...options, sharing: false }),
    },
    signal,
    beforeLongWalk,
  );
  const it =
    bestItinerary(
      plan.itineraries.filter((i) => i.start <= latestStart),
      arriveBy,
    ) ?? plan.walk;
  return it ? leg(it) : undefined;
}

async function firstRoute(
  deps: OutingDeps,
  waypoints: LngLat[],
  mode: StreetMode,
  options: RouteOptions,
  signal?: AbortSignal,
  when?: TransitTime,
): Promise<Route> {
  const route = (await deps.route(waypoints, mode, options, signal, when))[0];
  if (!route) throw new Error("no route");
  return route;
}

export interface OutingInput {
  home: LngLat;
  /** The Tour's route (the selected route of the trip) and how it is travelled. */
  tour: Route;
  tourMode: StreetMode;
  approach: ApproachMode;
  /** When the Approach leaves (`arriveBy`: when it reaches the Tour's start); unset: now. */
  time: TransitTime;
  options: RouteOptions;
}

/**
 * Plans an Outing: the Approach for the chosen time, the Tour's estimated duration, the Return
 * from its end and, by public transport, the last Return that still gets home that day. By
 * car the Return goes back to the parked car first (walking, or by public transport when that
 * is faster), then drives home.
 */
export async function planOuting(
  input: OutingInput,
  signal?: AbortSignal,
  deps: OutingDeps = realDeps,
  now = Date.now(),
): Promise<OutingPlan> {
  const tourFrom = input.tour.shape[0];
  const tourTo = input.tour.shape.at(-1);
  if (!tourFrom || !tourTo) throw new Error("empty tour");
  const { seconds: tourS, din: tourDin } = tourDuration(input.tour, input.tourMode, input.options);
  const time = input.time.time ?? now;
  const homeZone = (await loadZones([input.home]))(input.home);
  const arriveBy = input.time.arriveBy && input.time.time !== undefined;
  const walking: RouteOptions = { ...DEFAULT_ROUTE_OPTIONS, wheelchair: input.options.wheelchair };
  // a bike Tour: the bike goes along on public transport, and back to the car it is ridden
  const bike = input.tourMode === "bicycle";
  // the Tour decides, not the bike option the planner last left on (it is stored)
  const riding: RouteOptions = { ...input.options, bikeOnBoard: bike };
  const backMode: StreetMode = bike ? "bicycle" : "pedestrian";
  const backOptions = bike ? input.options : walking;

  if (input.approach !== "car") {
    const there: RouteOptions = { ...riding, parkRide: input.approach === "parkride" };
    const ridingBack: RouteOptions = { ...riding, parkRide: false };
    const expectedEnd = endOfDay(time, homeZone);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopTimer = () => clearTimeout(timer);
    // On a slow first search the last train can take just as long. Only start its
    // first request early. The two Returns can share the expensive longer walks
    // on the server only if they retry together.
    const early = new AbortController();
    let pending: Promise<OutingLeg | undefined> | undefined;
    let allowRetry: (() => void) | undefined;
    const discard = () => {
      early.abort();
      allowRetry?.();
      pending = undefined;
    };
    if (!there.parkRide && !arriveBy && expectedEnd - time >= tourS * 1000 + TRAVEL_BOTH_WAYS_MS) {
      timer = setTimeout(() => {
        if (signal?.aborted) return;
        const cancel = signal ? AbortSignal.any([signal, early.signal]) : early.signal;
        const firstReturn = new Promise<void>((resolve) => {
          allowRetry = resolve;
        });
        pending = transitLeg(deps, tourTo, input.home, expectedEnd, true, ridingBack, cancel, {
          beforeLongWalk: () => firstReturn,
        });
        // If this already failed when the Approach arrives, do the ordinary lookup.
        // Once Promise.all has taken it, errors propagate as usual.
        void pending.catch(discard);
      }, LAST_RETURN_DELAY_MS);
    }
    let approach: OutingLeg | undefined;
    try {
      approach = await transitLeg(deps, input.home, tourFrom, time, arriveBy, there, signal, {
        beforeLongWalk: stopTimer,
      });
      signal?.throwIfAborted();
      if (!approach) throw new OutingError("approach");
    } finally {
      stopTimer();
      if (!approach || signal?.aborted) discard();
    }
    const tourStart = approach.end;
    const tourEnd = tourStart + tourS * 1000;
    // park and ride: back to the car park (when the Approach did drive to one), then home
    const carLeg = approach.itinerary?.legs.find((l) => l.kind === "car");
    const parking: Place | undefined = carLeg
      ? { id: `pr:${carLeg.to.lngLat.join(",")}`, name: carLeg.to.name, lngLat: carLeg.to.lngLat }
      : undefined;
    const backTo = parking?.lngLat ?? input.home;
    // the day of the Outing is the day it starts: a connection the next morning is no way back
    const dayEnd = endOfDay(approach.start, homeZone);
    if (parking || dayEnd !== expectedEnd) discard();
    const timed = transitLeg(deps, tourTo, backTo, tourEnd, false, ridingBack, signal, {
      latestStart: dayEnd,
      beforeLongWalk: allowRetry,
    });
    // If the timed Return needs no retry, its first answer is already the final one.
    if (pending) void timed.then(allowRetry, discard);
    const [back, lastReturn] = await Promise.all([
      timed,
      pending ?? transitLeg(deps, tourTo, backTo, dayEnd, true, ridingBack, signal),
    ]);
    signal?.throwIfAborted();
    let ret = back;
    if (back && parking) {
      const home = await firstRoute(
        deps,
        [parking.lngLat, input.home],
        "auto",
        input.options,
        signal,
        {
          arriveBy: false,
          time: back.end,
        },
      );
      ret = { ...back, end: back.end + home.timeS * 1000, drive: home };
    }
    // the last one that day: a walk home (no connection at all) is no "last connection"
    const last = lastReturn?.itinerary?.legs.some((l) => l.kind === "transit")
      ? lastReturn
      : undefined;
    return {
      approach,
      tourStart,
      tourEnd,
      tourS,
      tourDin,
      ...(ret ? { ret } : {}),
      ...(last ? { lastReturn: last } : {}),
      late: !ret || (last !== undefined && last.start < tourEnd),
      ...(parking ? { parking } : {}),
    };
  }

  // by car: to a named car park near the start, else as close as the roads go
  const parking = await deps
    .parkings(tourFrom, signal)
    .then((places) => chooseParking(places, tourFrom))
    .catch(() => undefined);
  const driveTo = parking?.lngLat ?? tourFrom;
  const when: TransitTime = { arriveBy: false, time };
  let drive = await firstRoute(deps, [input.home, driveTo], "auto", input.options, signal, when);
  const car = drive.shape.at(-1) ?? driveTo;
  const walkIn =
    distanceM(car, tourFrom) > NO_WALK_M
      ? await firstRoute(deps, [car, tourFrom], backMode, backOptions, signal)
      : undefined;
  let start = time;
  if (arriveBy) {
    // arriving by a time: leave as much earlier as the drive and the walk take
    start = time - (drive.timeS + (walkIn?.timeS ?? 0)) * 1000;
    drive = await firstRoute(deps, [input.home, driveTo], "auto", input.options, signal, {
      arriveBy: false,
      time: start,
    });
    // the drive at that time may take longer or less long: still there by the time asked for
    start = time - (drive.timeS + (walkIn?.timeS ?? 0)) * 1000;
  }
  const tourStart = start + (drive.timeS + (walkIn?.timeS ?? 0)) * 1000;
  const approach: OutingLeg = { start, end: tourStart, drive, ...(walkIn ? { walk: walkIn } : {}) };
  const tourEnd = tourStart + tourS * 1000;

  // back to the car: walk when it is close or quicker, else public transport
  const dayEnd = endOfDay(start, homeZone);
  let back: OutingLeg | undefined;
  let lastBack: OutingLeg | undefined;
  if (distanceM(tourTo, car) > BACK_TO_CAR_WALK_M) {
    const [walkBack, transit, last] = await Promise.all([
      firstRoute(deps, [tourTo, car], backMode, backOptions, signal).catch(() => undefined),
      transitLeg(deps, tourTo, car, tourEnd, false, riding, signal, { latestStart: dayEnd }).catch(
        () => undefined,
      ),
      transitLeg(deps, tourTo, car, dayEnd, true, riding, signal).catch(() => undefined),
    ]);
    const walked = walkBack
      ? { start: tourEnd, end: tourEnd + walkBack.timeS * 1000, walk: walkBack }
      : undefined;
    back = walked && (!transit || walked.end <= transit.end) ? walked : (transit ?? walked);
    // also when the walk was chosen: after the last bus it may be a long one
    if (last?.itinerary?.legs.some((l) => l.kind === "transit")) lastBack = last;
  } else if (distanceM(tourTo, car) > NO_WALK_M) {
    const walkBack = await firstRoute(deps, [tourTo, car], backMode, backOptions, signal);
    back = { start: tourEnd, end: tourEnd + walkBack.timeS * 1000, walk: walkBack };
  } else {
    back = { start: tourEnd, end: tourEnd };
  }
  if (!back) throw new OutingError("return");
  const home = await firstRoute(deps, [car, input.home], "auto", input.options, signal, {
    arriveBy: false,
    time: back.end,
  });
  const ret: OutingLeg = {
    start: back.start,
    end: back.end + home.timeS * 1000,
    drive: home,
    ...(back.walk ? { walk: back.walk } : {}),
    ...(back.itinerary ? { itinerary: back.itinerary } : {}),
  };
  return {
    approach,
    tourStart,
    tourEnd,
    tourS,
    tourDin,
    ret,
    ...(lastBack ? { lastReturn: lastBack } : {}),
    // late only when missing the last bus costs a long walk, not one a little slower than the bus
    late:
      lastBack !== undefined &&
      lastBack.start < tourEnd &&
      back.walk !== undefined &&
      back.walk.timeS > (lastBack.end - lastBack.start) / 1000 + LATE_WALK_EXTRA_S,
    ...(parking ? { parking } : {}),
  };
}

/** No Approach (or Return) was found: `part` says which. */
export class OutingError extends Error {
  readonly part: "approach" | "return";
  constructor(part: "approach" | "return") {
    super(`no ${part}`);
    this.name = "OutingError";
    this.part = part;
  }
}
