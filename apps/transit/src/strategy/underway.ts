import type {
  ChangeFirst,
  MotisItinerary,
  MotisLeg,
  MotisPlace,
  MotisVehicle,
  PlanOffset,
} from "../motis.ts";
import type { AccessSide } from "../plan.ts";

/**
 * A trip while it runs: how it does by the live times, where somebody on it is, and what they need
 * for a plan from there. By the clock, not by a position: nobody has to tell us one.
 * docs/data-sources/transit.md, "Following a trip".
 */

/** A ride of the trip as the plan had it, by the timetable. */
export interface FollowedRide {
  tripId: string;
  fromStopId: string;
  departure: string;
  toStopId: string;
  arrival: string;
  /** Seconds on foot after it: to the next ride, or to the destination. */
  walk: number;
  /** One stays in the vehicle of the ride before: it goes on under another number. */
  stay?: boolean;
  /** The stations of the two stops: live, a train may stop at another platform of them. */
  fromParentId?: string;
  toParentId?: string;
}

/** What was live about a ride, and when: `time` is a departure or an arrival. */
interface Heard {
  time: string;
  at: string;
}

/**
 * What the last answers knew about a ride. The app keeps it with the trip and sends it back: live data
 * can be gone for a while (a publisher that is down), and its train is not in time again because of that.
 */
export interface LastKnown {
  departure?: Heard;
  arrival?: Heard;
  /** When it was said that it doesn't run, or not to where they get off. */
  cancelled?: string;
  skipped?: string;
}

/** A ride with the times of now, and where it is on its vehicle's whole way. */
export interface Riding {
  leg: MotisLeg;
  vehicle: MotisVehicle;
  /** Where one gets on and off, among the vehicle's stops. */
  on: number;
  off: number;
}

/** What is known besides the times. */
export interface Known {
  /** What they say themselves about a ride: the clock can't know who missed a train that was in time. */
  said?: { ride: number; aboard: boolean } | undefined;
  /** They were told that they will miss this ride. */
  warned?: number | undefined;
}

/** Where somebody is on their trip. */
export type Whereabouts =
  /** In the vehicle of this ride. */
  | { ride: number; aboard: true }
  /** Not yet: on the way to it, or waiting. From `since` on at its stop, or at the last one. */
  | { ride: number; aboard: false; since: number };

/** Why the trip doesn't work any more. */
export interface Broken {
  /** The ride that one can't take. */
  ride: number;
  /** `skipped`: it runs, but not to the stop where they get off. */
  why: "cancelled" | "skipped" | "missed";
}

const MIN = 60_000;
const ms = (iso: string) => Date.parse(iso);
const iso = (at: number) => new Date(at).toISOString();

/** Seconds to get from one vehicle to another one at the same station, at least. */
const CHANGE_S = 120;

/** Who was told that they will miss a train isn't told otherwise for a minute more or less. */
const STEADY_MS = 2 * MIN;

const stopsOf = (leg: MotisLeg): MotisPlace[] => [
  leg.from,
  ...(leg.intermediateStops ?? []),
  leg.to,
];

const stationOf = ({ parentId: id }: MotisPlace) =>
  typeof id === "string" && id.trim() ? id : undefined;

/** From getting on to getting off: a vehicle that goes on under another number is one ride. */
export interface Seat {
  /** Of its first part, among the trip's rides. */
  first: number;
  parts: FollowedRide[];
  /** Seconds on foot after it. */
  walk: number;
}

export function seatsOf(rides: FollowedRide[]): Seat[] {
  const seats: Seat[] = [];
  for (const [i, ride] of rides.entries()) {
    const last = seats.at(-1);
    if (last && ride.stay) {
      last.parts.push(ride);
      last.walk = ride.walk;
    } else seats.push({ first: i, parts: [ride], walk: ride.walk });
  }
  return seats;
}

/** A seat's ride, from the `vehicles` of its parts. */
export function rideIn({ parts }: Seat, vehicles: MotisVehicle[]): Riding | undefined {
  const [first, last] = [parts[0] as FollowedRide, parts.at(-1) as FollowedRide];
  const { toStopId, toParentId, arrival } = last;
  const whole = { ...first, toStopId, toParentId, arrival };
  // (one that is split goes on under two numbers: its last part's vehicle is the one)
  for (const vehicle of vehicles) {
    const found = rideOf({ ...vehicle, ...nameOf(vehicles[0] ?? vehicle) }, whole);
    if (found) return found;
  }
  return undefined;
}

/** For who sits in a vehicle that is reported as cancelled: it runs, so nothing of that report is true. */
export function believed({ vehicle, on, off }: Riding): Riding {
  const stops = stopsOf(vehicle).map((stop) => ({ ...stop, cancelled: false }));
  const runs = {
    ...vehicle,
    ...{ cancelled: false, from: stops[0] as MotisPlace, to: stops.at(-1) as MotisPlace },
    intermediateStops: stops.slice(1, -1),
  };
  return { vehicle: runs, on, off, leg: part(runs, stops, on, off) };
}

/** Under which number and name one gets on, and whether it runs under that (its other part may not). */
const nameOf = (leg: MotisLeg) => {
  const { tripId, displayName, headsign, tripShortName, routeId, cancelled } = leg;
  return {
    ...(tripId === undefined ? {} : { tripId }),
    ...{ displayName, headsign, tripShortName, routeId, cancelled: cancelled === true },
  };
};

/** The part of a vehicle's whole way that somebody rides; undefined: it doesn't stop there (any more). */
export function rideOf(vehicle: MotisVehicle, ride: FollowedRide): Riding | undefined {
  const stops = stopsOf(vehicle);
  // (a bus is at two stops in the same minute; with live data the stop can be another platform's,
  // with an id of its own)
  const find = (is: (s: MotisPlace, i: number) => boolean, id: string, parent?: string) => {
    const found = stops.flatMap((s, i) => (is(s, i) ? [i] : []));
    const same = (of: (s: MotisPlace) => boolean) =>
      found.filter((i) => of(stops[i] as MotisPlace));
    return [
      same((s) => s.stopId === id),
      same((s) => parent !== undefined && stationOf(s) === parent),
      found,
    ].find((some) => some.length);
  };
  const at = (time: string | undefined, by: string) => !!time && ms(time) === ms(by);
  const { fromStopId, fromParentId, toStopId, toParentId } = ride;
  const on = find((s) => at(s.scheduledDeparture, ride.departure), fromStopId, fromParentId)?.[0];
  if (on === undefined) return undefined;
  const off = find((s, i) => i > on && at(s.scheduledArrival, ride.arrival), toStopId, toParentId);
  const last = off?.at(-1);
  if (last === undefined) return undefined;
  const leg = part(vehicle, stops, on, last);
  return {
    // (who sits in it doesn't need the stop where its number changes)
    leg: ride.stay
      ? { ...leg, interlineWithPreviousLeg: true, cancelled: vehicle.cancelled === true }
      : leg,
    ...{ vehicle, on, off: last },
  };
}

/** Whether a time is live, not the timetable's: a vehicle has live times only from some stop on. */
const isLive = (why: unknown, realTime: boolean) =>
  why === undefined ? realTime : why !== "NO_RT_DATA";

const isLiveAt = ({ from, to, realTime }: Pick<MotisLeg, "from" | "to" | "realTime">) => ({
  departure: isLive(from.departureTimestampReason, realTime),
  arrival: isLive(to.arrivalTimestampReason, realTime),
});

/**
 * The vehicle as late as it was known to be, from where `ride` starts, at each stop without live data:
 * in between by and by.
 */
export function withKnown(
  vehicle: MotisVehicle,
  ride: FollowedRide,
  { departure, arrival, cancelled, skipped }: LastKnown,
): MotisVehicle {
  const found = rideOf(vehicle, ride);
  if (!found) return vehicle;
  const { on, off, leg } = found;
  const live = isLiveAt({ ...leg, realTime: vehicle.realTime });
  const [start, end] = [ms(ride.departure), ms(ride.arrival)];
  const late = (heard: string | undefined, planned: number) =>
    heard === undefined ? undefined : ms(heard) - planned;
  const left = late(live.departure ? leg.startTime : departure?.time, start);
  const last = late(live.arrival ? leg.endTime : arrival?.time, end) ?? left;
  // (nobody may miss it because only its arrival is known to be late, nor can it leave after it arrives)
  const first = start + (left ?? 0) > end + (last ?? 0) ? (last ?? 0) : (left ?? 0);
  const heldAt = (planned: string, last: number) => {
    const share = end > start ? Math.min(1, Math.max(0, (ms(planned) - start) / (end - start))) : 1;
    return iso(ms(planned) + Math.round(first * (1 - share) + last * share));
  };
  const silent = !live.departure && !live.arrival;
  // (when it isn't to go on under another number, it still gets to where that would have changed)
  const ends = silent && !!cancelled && ride.stay === true;
  const isGone = (i: number) => (ends ? i > on : i === on && cancelled) || (i === off && skipped);
  const stops = stopsOf(vehicle).map((stop, i): MotisPlace => {
    if (i < on) return stop;
    const { scheduledArrival, scheduledDeparture } = stop;
    const holds = (why: unknown) => !isLive(why, vehicle.realTime);
    return {
      ...stop,
      ...(last !== undefined && i > on && scheduledArrival && holds(stop.arrivalTimestampReason)
        ? { arrival: heldAt(scheduledArrival, last) }
        : {}),
      ...(last !== undefined && scheduledDeparture && holds(stop.departureTimestampReason)
        ? { departure: heldAt(scheduledDeparture, last) }
        : {}),
      ...(silent && isGone(i) ? { cancelled: true } : {}),
    };
  });
  const [from, to] = [stops[0] as MotisPlace, stops.at(-1) as MotisPlace];
  const gone = ends && vehicle.tripId === ride.tripId ? { cancelled: true } : {};
  return { ...vehicle, ...gone, from, to, intermediateStops: stops.slice(1, -1) };
}

/** Whether `leg` counts on what is known not to be: MOTIS forgets it when the live data is gone. */
export const isKnownGone = (leg: MotisLeg, rides: FollowedRide[], known: LastKnown[]) =>
  rides.some(
    (ride, i) =>
      ride.tripId === leg.tripId &&
      (!!known[i]?.cancelled ||
        (!!known[i]?.skipped && ms(leg.scheduledEndTime) === ms(ride.arrival))),
  );

/**
 * What is known of a ride for the next time, from the `leg` as the timetable has it now, and since when,
 * where that isn't from now and matters: for what is still to come.
 */
export function remember(
  leg: MotisLeg,
  before: LastKnown,
  now: number,
): { known: LastKnown; since: string[] } {
  const live = isLiveAt(leg);
  const at = iso(now);
  const departure = live.departure ? { time: leg.startTime, at } : before.departure;
  const arrival = live.arrival ? { time: leg.endTime, at } : before.arrival;
  // (what is live about either end also says that it runs)
  const silent = !live.departure && !live.arrival;
  const said = (is: boolean, old: string | undefined) => (is ? at : silent ? old : undefined);
  const cancelled = said(leg.cancelled === true, before.cancelled);
  const skipped = said(leg.to.cancelled === true, before.skipped);
  const known = {
    ...(departure ? { departure } : {}),
    ...(arrival ? { arrival } : {}),
    ...(cancelled ? { cancelled } : {}),
    ...(skipped ? { skipped } : {}),
  };
  if (leg.cancelled) return { known, since: [] };
  const open = [
    ...(ms(departure?.time ?? leg.startTime) > now ? [departure?.at, cancelled] : []),
    ...(ms(arrival?.time ?? leg.endTime) > now ? [arrival?.at, skipped] : []),
  ];
  return { known, since: open.filter((t): t is string => !!t && t !== at) };
}

function part(
  { numbers: _, ...vehicle }: MotisVehicle,
  stops: MotisPlace[],
  on: number,
  off: number,
): MotisLeg {
  const [from, to] = [stops[on] as MotisPlace, stops[off] as MotisPlace];
  const startTime = from.departure ?? vehicle.startTime;
  const endTime = to.arrival ?? vehicle.endTime;
  return {
    ...vehicle,
    from,
    to,
    intermediateStops: stops.slice(on + 1, off),
    startTime,
    endTime,
    scheduledStartTime: from.scheduledDeparture ?? startTime,
    scheduledEndTime: to.scheduledArrival ?? endTime,
    duration: (ms(endTime) - ms(startTime)) / 1000,
    // (the vehicle's own is about its first and last stop, which may be in another country)
    realTime: Object.values(isLiveAt({ from, to, realTime: vehicle.realTime })).some(Boolean),
    // (the vehicle may have had another number before they got on)
    interlineWithPreviousLeg: false,
    // (when only the stop to get off is left out, it still takes them)
    cancelled: vehicle.cancelled === true || from.cancelled === true,
    legGeometry: { points: "", precision: 6, length: 0 },
  };
}

/** Whether they say that this ride took them, by what they say of one. */
const boarded = (i: number, { said }: Known) =>
  !!said && (said.aboard ? i <= said.ride : i < said.ride);

/** Where one is at `now` when all went as it should; undefined: there. */
export function whereabouts(
  rides: MotisLeg[],
  walks: number[],
  now: number,
  known: Known = {},
): Whereabouts | undefined {
  const { said } = known;
  if (said && !said.aboard) return { ride: said.ride, aboard: false, since: now };
  // (the last one that has left; what was cancelled or gone before one got there didn't take anybody)
  const broken = brokenAt(rides, walks, known);
  const skipped = broken?.why === "skipped" ? broken.ride : undefined;
  const open = skipped === undefined ? (broken?.ride ?? rides.length) : skipped + 1;
  const last = rides.findLastIndex(
    (r, i) => boarded(i, known) || (i < open && ms(r.startTime) <= now),
  );
  const leg = rides[last];
  // (they can't have got off where it doesn't stop)
  if (leg && (ms(leg.endTime) > now || skipped === last)) return { ride: last, aboard: true };
  if (last === rides.length - 1) return undefined;
  return { ride: last + 1, aboard: false, since: leg ? ms(leg.endTime) : now };
}

/** The first ride that doesn't work any more, as foreseen. */
export function brokenAt(
  rides: MotisLeg[],
  walks: number[],
  known: Known = {},
): Broken | undefined {
  const { said, warned } = known;
  for (const [i, ride] of rides.entries()) {
    const took = boarded(i, known);
    if (!took && ride.cancelled === true) return { ride: i, why: "cancelled" };
    const before = rides[i - 1];
    // (who says that they aren't in it is where it leaves, and a change of a minute that the
    // timetable promises isn't missed because of ours)
    if (before && !took && i !== said?.ride) {
      const there = ms(before.endTime) + (walks[i - 1] ?? 0) * 1000;
      if (there + (warned === i ? STEADY_MS : 0) > ms(ride.startTime))
        return { ride: i, why: "missed" };
    }
    if (ride.to.cancelled === true && !(said && i < said.ride)) return { ride: i, why: "skipped" };
  }
  return undefined;
}

const walkLeg = (from: MotisPlace, to: MotisPlace, start: number, seconds: number): MotisLeg => ({
  mode: "WALK",
  from,
  to,
  duration: seconds,
  startTime: iso(start),
  endTime: iso(start + seconds * 1000),
  scheduledStartTime: iso(start),
  scheduledEndTime: iso(start + seconds * 1000),
  realTime: false,
  legGeometry: { points: "", precision: 6, length: 0 },
});

/** What is left of the trip from ride `first` on. */
export function restOf(
  rides: MotisLeg[],
  walks: number[],
  first: number,
  to: MotisPlace,
): MotisItinerary {
  const legs = rides.flatMap((ride, i): MotisLeg[] => {
    if (i < first) return [];
    const walk = walks[i] ?? 0;
    const next = rides[i + 1]?.from ?? to;
    return walk > 0 ? [ride, walkLeg(ride.to, next, ms(ride.endTime), walk)] : [ride];
  });
  const [startTime, endTime] = [legs[0]?.startTime ?? "", legs.at(-1)?.endTime ?? ""];
  return {
    duration: (ms(endTime) - ms(startTime)) / 1000,
    startTime,
    endTime,
    transfers: rides.length - first - 1,
    legs,
  };
}

/** Somebody who sits in a vehicle, for a plan from there (plan.ts). */
export interface Aboard extends ChangeFirst {
  /** Where it stops next, or where it ends. */
  next: MotisPlace;
  /** Where it ends: the last stop that it isn't said to leave out. */
  last: MotisPlace;
  /** The trip ids under which the vehicle runs, one after the other. */
  numbers: string[];
  /** The stops it still gets to instead of ways to the stops. */
  side: AccessSide;
  /** Staying in it to the stop from which one is there first; `toOffsets`: the ways from the stops. */
  staying(toOffsets: PlanOffset[], to: MotisPlace): MotisItinerary | undefined;
}

export function aboard({ vehicle, on }: Riding, now: number): Aboard {
  const stops = stopsOf(vehicle);
  const coming = stops.flatMap((stop, i) => {
    const open = i > on && stop.stopId && stop.arrival && ms(stop.arrival) > now;
    return open && !stop.cancelled && stop.dropoffType !== "NOT_ALLOWED" ? [{ stop, i }] : [];
  });
  const legTo = (i: number) => part(vehicle, stops, on, i);
  /** Their ride to a stop, and the change there. */
  const legsTo = (to: MotisPlace) => {
    const station = stationOf(to) ?? to.stopId;
    const found =
      coming.find(({ stop }) => stop.stopId === to.stopId) ??
      coming.find(({ stop }) => station && (stationOf(stop) ?? stop.stopId) === station);
    if (!found) return undefined;
    const off = legTo(found.i);
    return [off, walkLeg(off.to, to, ms(off.endTime), CHANGE_S)];
  };
  return {
    next: (coming[0]?.stop ?? stops.at(-1)) as MotisPlace,
    last: stops.findLast((stop, i) => i >= on && !stop.cancelled) ?? (stops[on] as MotisPlace),
    numbers: vehicle.numbers,
    side: {
      // (MOTIS starts at a platform, and at all of them with their station's id)
      offsets: coming.flatMap(({ stop }) => {
        const duration = Math.ceil((ms(stop.arrival as string) - now) / MIN) * 60 + CHANGE_S;
        const ids = new Set([stop.stopId, stationOf(stop)]);
        return [...ids].flatMap((stopId) =>
          stopId ? [{ stopId, duration, mode: "WALK" as const }] : [],
        );
      }),
      legsFor: ({ to }) => legsTo(to),
    },
    changeS: CHANGE_S,
    withRide(it) {
      const [first, ...rest] = it.legs;
      const ride = first && legsTo(first.to);
      const whole = ride ? { ...it, legs: [...ride, ...rest] } : it;
      // (to get off and on again is no change, and is left out later)
      return staysOn(whole, vehicle.numbers) ? it : whole;
    },
    staying(toOffsets, to) {
      // (on foot: a shared bike would be another leg)
      const walks = new Map(
        toOffsets.flatMap((o) => (o.mode === "WALK" ? [[o.stopId, o.duration]] : [])),
      );
      const best = coming
        .flatMap(({ stop, i }) => {
          const walk = walks.get(stop.stopId as string) ?? walks.get(stationOf(stop) ?? "");
          return walk === undefined
            ? []
            : [{ i, walk, there: ms(stop.arrival as string) + walk * 1000 }];
        })
        .sort((a, b) => a.there - b.there)[0];
      return best && restOf([legTo(best.i)], [best.walk], 0, to);
    },
  };
}

/** Whether two trips use the same vehicles between the same stops. */
export function isSameTrip(a: MotisItinerary, b: MotisItinerary): boolean {
  const key = ({ legs }: MotisItinerary) => {
    const rides = legs.filter((l) => l.tripId);
    // (one that goes on under another number is one ride here and may be two there)
    return rides
      .flatMap((l, i) => {
        if (l.interlineWithPreviousLeg) return [];
        const next = rides.findIndex((r, j) => j > i && !r.interlineWithPreviousLeg);
        const last = rides.at(next < 0 ? -1 : next - 1) as MotisLeg;
        return [`${l.tripId} ${l.scheduledStartTime} ${last.scheduledEndTime}`];
      })
      .join("|");
  };
  return key(a) === key(b);
}

/** Whether it gets off the vehicle that runs under these `numbers` and on again. */
export function staysOn(it: MotisItinerary, numbers: string[]): boolean {
  const second = it.legs.filter((l) => l.tripId)[1];
  return !!second && numbers.includes(second.tripId as string);
}
