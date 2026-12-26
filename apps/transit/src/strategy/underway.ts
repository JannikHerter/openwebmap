import type { MotisItinerary, MotisLeg, MotisPlace, PlanOffset } from "../motis.ts";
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
  why: "cancelled" | "missed";
}

const MIN = 60_000;
const ms = (iso: string) => Date.parse(iso);
const iso = (at: number) => new Date(at).toISOString();

/** Seconds to get from one vehicle to another one at the same stop, at least. */
const CHANGE_S = 120;

const stopsOf = (leg: MotisLeg): MotisPlace[] => [
  leg.from,
  ...(leg.intermediateStops ?? []),
  leg.to,
];

/** The part of a vehicle's whole way that somebody rides; undefined: it doesn't stop there (any more). */
export function rideOf(vehicle: MotisLeg, ride: FollowedRide): MotisLeg | undefined {
  const stops = stopsOf(vehicle);
  const at = (time: string | undefined, by: string) => !!time && ms(time) === ms(by);
  // (by the time alone: with live data a stop can be another platform's, with an id of its own)
  const on = stops.findIndex((s) => at(s.scheduledDeparture, ride.departure));
  const off = stops.findLastIndex((s) => at(s.scheduledArrival, ride.arrival));
  if (on < 0 || off <= on) return undefined;
  const found = part(vehicle, stops, on, off);
  return ride.stay ? { ...found, interlineWithPreviousLeg: true } : found;
}

function part(vehicle: MotisLeg, stops: MotisPlace[], on: number, off: number): MotisLeg {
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
    realTime: [from.departureTimestampReason, to.arrivalTimestampReason].some((why) =>
      why === undefined ? vehicle.realTime : why !== "NO_RT_DATA",
    ),
    cancelled: vehicle.cancelled === true || from.cancelled === true || to.cancelled === true,
    legGeometry: { points: "", precision: 6, length: 0 },
  };
}

/** Where one is at `now` when all went as it should; undefined: there. */
export function whereabouts(
  rides: MotisLeg[],
  walks: number[],
  now: number,
): Whereabouts | undefined {
  // (the last one that has left; what was cancelled or gone before one got there didn't take anybody)
  const gone = brokenAt(rides, walks)?.ride ?? rides.length;
  const last = rides.findLastIndex((r, i) => i < gone && ms(r.startTime) <= now);
  const leg = rides[last];
  if (leg && ms(leg.endTime) > now) return { ride: last, aboard: true };
  if (last === rides.length - 1) return undefined;
  return { ride: last + 1, aboard: false, since: leg ? ms(leg.endTime) : now };
}

/** The first ride that one can't take any more, as foreseen. */
export function brokenAt(rides: MotisLeg[], walks: number[]): Broken | undefined {
  for (const [i, ride] of rides.entries()) {
    if (ride.cancelled === true) return { ride: i, why: "cancelled" };
    const before = rides[i - 1];
    // (a change of a minute that the timetable promises isn't missed because of ours)
    if (before && ms(before.endTime) + (walks[i - 1] ?? 0) * 1000 > ms(ride.startTime))
      return { ride: i, why: "missed" };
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
export interface Aboard {
  /** Where it stops next. */
  next?: MotisPlace;
  /** The stops it still gets to instead of ways to the stops. */
  side: AccessSide;
  /** Staying in it to the stop from which one is there first; `toOffsets`: the ways from the stops. */
  staying(toOffsets: PlanOffset[], to: MotisPlace): MotisItinerary | undefined;
}

/** `ride`: where they got on is where it starts; `vehicle`: its whole way. */
export function aboard(vehicle: MotisLeg, ride: MotisLeg, now: number): Aboard {
  const stops = stopsOf(vehicle);
  const on = stops.findIndex((s) => s.scheduledDeparture === ride.from.scheduledDeparture);
  const coming = stops.flatMap((stop, i) => {
    const open = i > on && stop.stopId && stop.arrival && ms(stop.arrival) > now;
    return open && !stop.cancelled && stop.dropoffType !== "NOT_ALLOWED" ? [{ stop, i }] : [];
  });
  const legTo = (i: number) => part(vehicle, stops, on, i);
  return {
    ...(coming[0] ? { next: coming[0].stop } : {}),
    side: {
      offsets: coming.map(({ stop }) => ({
        stopId: stop.stopId as string,
        duration: Math.ceil((ms(stop.arrival as string) - now) / MIN) * 60 + CHANGE_S,
        mode: "WALK" as const,
      })),
      legsFor(leg) {
        const found = coming.find(({ stop }) => stop.stopId === leg.to.stopId);
        return found ? [legTo(found.i)] : undefined;
      },
    },
    staying(toOffsets, to) {
      const walks = new Map(toOffsets.map((o) => [o.stopId, o.duration]));
      const best = coming
        .flatMap(({ stop, i }) => {
          const walk = walks.get(stop.stopId as string);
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
  const key = (it: MotisItinerary) =>
    it.legs
      .flatMap((l) =>
        l.tripId ? [`${l.tripId} ${l.scheduledStartTime} ${l.scheduledEndTime}`] : [],
      )
      .join("|");
  return key(a) === key(b);
}

/** Whether it gets off the first vehicle and on again. */
export function staysOn(it: MotisItinerary): boolean {
  const [first, second] = it.legs.filter((l) => l.tripId);
  return !!first && first.tripId === second?.tripId;
}
