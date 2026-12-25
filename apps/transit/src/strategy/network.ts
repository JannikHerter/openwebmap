import { countryAt } from "@openwebmap/shared/countries";
import { modeOf } from "../changes.ts";
import type { MotisItinerary, MotisLeg, MotisPlace } from "../motis.ts";
import type { Kind } from "./delays.ts";

/**
 * All vehicles of the connections that MOTIS found, with the walks between them: the small
 * network in which strategy/weigh.ts looks for what to do when something goes wrong. One can get
 * on and off at every stop between where some connection got on and off. Times are seconds.
 */

export interface Call {
  stop: string;
  /** By the timetable. */
  planned: { arr?: number; dep?: number };
  /** As foreseen now. */
  arr?: number;
  dep?: number;
  getsOn: boolean;
  getsOff: boolean;
}

export interface Vehicle {
  id: string;
  kind: Kind;
  country?: string | undefined;
  /** When it starts by the timetable. */
  starts: number;
  /** Whether MOTIS knows how late it is. */
  live: boolean;
  calls: Call[];
}

export interface Network {
  vehicles: Map<string, Vehicle>;
  /** Seconds from getting off at one stop to getting on at another, or at the same. */
  walks: Map<string, Map<string, number>>;
  /** Seconds from a stop to the destination. */
  egress: Map<string, number>;
}

/** To another vehicle at the same platform, and to another platform of the station. */
export const SAME_PLATFORM_S = 60;
const OTHER_PLATFORM_S = 120;

const KIND: Record<string, Kind> = {
  HIGHSPEED_RAIL: "long",
  LONG_DISTANCE: "long",
  NIGHT_RAIL: "long",
  COACH: "long",
  AIRPLANE: "long",
  REGIONAL_FAST_RAIL: "fast",
  REGIONAL_RAIL: "regional",
  RAIL: "regional",
  SUBURBAN: "suburban",
  TRAM: "tram",
  SUBWAY: "subway",
};
const seconds = (iso: string | undefined) => (iso ? Date.parse(iso) / 1000 : undefined);
export const isRide = (l: MotisLeg) => !!l.tripId;

const emptyNetwork = (): Network => ({ vehicles: new Map(), walks: new Map(), egress: new Map() });

function linked(net: Network, from: string, to: string, s: number): void {
  let there = net.walks.get(from);
  if (!there) {
    there = new Map();
    net.walks.set(from, there);
  }
  there.set(to, Math.min(s, there.get(to) ?? Number.POSITIVE_INFINITY));
}

function callOf(p: MotisPlace, getsOn: boolean, getsOff: boolean): Call | undefined {
  if (!p.stopId) return undefined;
  const planned = { arr: seconds(p.scheduledArrival), dep: seconds(p.scheduledDeparture) };
  const [arr, dep] = [seconds(p.arrival) ?? planned.arr, seconds(p.departure) ?? planned.dep];
  const cancelled = p.cancelled === true;
  return {
    stop: p.stopId,
    planned: defined(planned),
    ...defined({ arr, dep }),
    getsOn: getsOn && !cancelled && p.pickupType !== "NOT_ALLOWED",
    getsOff: getsOff && !cancelled && p.dropoffType !== "NOT_ALLOWED",
  };
}

type Defined<T> = { [K in keyof T]?: Exclude<T[K], undefined> };
const defined = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Defined<T>;

const when = (c: Call) => c.planned.dep ?? c.planned.arr ?? 0;

const equal = (a: number | undefined, b: number | undefined) => a !== undefined && a === b;

/** The same stop of a vehicle, in two connections. Where one gets off there and the other one on, each knows one time only. */
function isSame(a: Call, b: Call): boolean {
  if (a.stop !== b.stop) return false;
  if (equal(a.planned.dep, b.planned.dep) || equal(a.planned.arr, b.planned.arr)) return true;
  const half = [a, b].some((c) => c.planned.dep === undefined || c.planned.arr === undefined);
  return half && Math.abs(when(a) - when(b)) < 1800;
}

/** One vehicle's stops from two connections. */
function merged(a: Call[], b: Call[]): Call[] {
  const out = [...a];
  for (const c of b) {
    const i = out.findIndex((o) => isSame(o, c));
    const o = out[i];
    if (!o) out.push(c);
    else
      out[i] = {
        ...o,
        ...c,
        planned: { ...o.planned, ...c.planned },
        getsOn: o.getsOn || c.getsOn,
        getsOff: o.getsOff || c.getsOff,
      };
  }
  return out.sort((x, y) => when(x) - when(y));
}

/** The vehicles one sits in without getting off: a ride goes on under another number. */
export function ridesOf(it: MotisItinerary): MotisLeg[][] {
  const out: MotisLeg[][] = [];
  for (const leg of it.legs.filter(isRide)) {
    const last = out.at(-1);
    if (last && leg.interlineWithPreviousLeg === true) last.push(leg);
    else out.push([leg]);
  }
  return out;
}

export const vehicleId = (ride: MotisLeg[]) => ride.map((l) => l.tripId).join("\u0000");

function vehicleOf(ride: MotisLeg[]): Vehicle | undefined {
  const [first] = ride;
  if (!first || ride.some((l) => l.cancelled === true)) return undefined;
  const calls: Call[] = [];
  for (const [i, leg] of ride.entries()) {
    const add = (p: MotisPlace, on: boolean, off: boolean) => {
      const c = callOf(p, on, off);
      if (c) calls.push(c);
    };
    add(leg.from, true, i > 0);
    for (const p of leg.intermediateStops ?? []) add(p, true, true);
    add(leg.to, i + 1 < ride.length, true);
  }
  const start = (first.tripFrom as MotisPlace | undefined)?.scheduledDeparture;
  const { lat, lon } = first.from;
  return {
    id: vehicleId(ride),
    kind: KIND[modeOf(first)] ?? "bus",
    country: countryAt([lon, lat]),
    starts: seconds(start) ?? seconds(first.scheduledStartTime) ?? 0,
    live: first.realTime,
    calls: merged([], calls),
  };
}

/** Adds what MOTIS found to the network. */
export function addTrips(trips: MotisItinerary[], net: Network = emptyNetwork()): Network {
  for (const it of trips) {
    let at: string | undefined;
    let on = 0;
    for (const r of ridesOf(it)) {
      const v = vehicleOf(r);
      if (!v) continue;
      const known = net.vehicles.get(v.id);
      net.vehicles.set(v.id, known ? { ...known, calls: merged(known.calls, v.calls) } : v);
    }
    for (const leg of it.legs) {
      if (!isRide(leg)) {
        on += leg.duration;
        continue;
      }
      if (leg.interlineWithPreviousLeg !== true) {
        if (at !== undefined && leg.from.stopId)
          linked(net, at, leg.from.stopId, Math.max(on, SAME_PLATFORM_S));
      }
      at = leg.to.stopId;
      on = 0;
    }
    if (at !== undefined)
      net.egress.set(at, Math.min(on, net.egress.get(at) ?? Number.POSITIVE_INFINITY));
    for (const leg of it.legs.filter(isRide)) {
      for (const p of [leg.from, leg.to]) {
        if (!p.stopId) continue;
        linked(net, p.stopId, p.stopId, SAME_PLATFORM_S);
        stations(net, p);
      }
    }
  }
  return net;
}

/** The platforms of a station seen so far, by its id. */
const platforms = new WeakMap<Network, Map<string, Set<string>>>();

function stations(net: Network, p: MotisPlace): void {
  if (typeof p.parentId !== "string" || !p.parentId || !p.stopId) return;
  let all = platforms.get(net);
  if (!all) {
    all = new Map();
    platforms.set(net, all);
  }
  const here = all.get(p.parentId) ?? new Set();
  all.set(p.parentId, here);
  if (here.has(p.stopId)) return;
  for (const o of here) {
    // (a walk that MOTIS names is the better number)
    if (!net.walks.get(o)?.has(p.stopId)) linked(net, o, p.stopId, OTHER_PLATFORM_S);
    if (!net.walks.get(p.stopId)?.has(o)) linked(net, p.stopId, o, OTHER_PLATFORM_S);
  }
  here.add(p.stopId);
}
