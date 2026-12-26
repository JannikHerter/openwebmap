import type { TransitItinerary, TransitLeg } from "./motis.ts";

/**
 * A trip while it runs: where somebody on it is by the clock, and what to do next. Works without a
 * connection too (a tunnel), with the times that were known last. The service does the same for its plan
 * (apps/transit/src/strategy/underway.ts). docs/data-sources/transit.md, "Following a trip".
 */

/** A ride as the service wants it: by the timetable. */
export type FollowedRide = NonNullable<TransitLeg["ride"]> & {
  /** Seconds on foot after it. */
  walk: number;
  /** One stays in the vehicle of the ride before. */
  stay?: true;
};

/** What somebody says about a ride themselves: the clock can't know who missed a train. */
export interface Said {
  ride: number;
  aboard: boolean;
}

/** From getting on to getting off: a vehicle that goes on under another number is one ride. */
export interface Ride {
  /** Of its first part, among the trip's rides. */
  index: number;
  on: TransitLeg;
  off: TransitLeg;
  /** Seconds on foot after it. */
  walk: number;
}

export type Step =
  | { kind: "board"; ride: Ride }
  | { kind: "alight"; ride: Ride; next?: Ride }
  /** Out of the last vehicle. */
  | { kind: "walk" };

/** A ride that one can't take any more, as foreseen. */
export interface Broken {
  ride: Ride;
  why: "cancelled" | "missed";
}

/** The trip's rides for the service. None: the timetable doesn't say which vehicles they are. */
export function followedRides({ legs }: TransitItinerary): FollowedRide[] | undefined {
  const rides: FollowedRide[] = [];
  for (const leg of legs) {
    const last = rides.at(-1);
    if (leg.kind !== "transit") {
      if (last) last.walk += Math.round(leg.durationS);
    } else if (!leg.ride) return undefined;
    else rides.push({ ...leg.ride, walk: 0, ...(leg.stayOn ? { stay: true as const } : {}) });
  }
  return rides.length ? rides : undefined;
}

/** The trip with the times of now: `live` has its rides, without their way on the map. */
export function withLive(trip: TransitItinerary, live: TransitLeg[]): TransitItinerary {
  let ride = 0;
  /** When one is out of the vehicle before. */
  let out: number | undefined;
  const legs = trip.legs.map((leg): TransitLeg => {
    if (leg.kind !== "transit") {
      if (out === undefined) return leg;
      const start = out;
      out += leg.durationS * 1000;
      return { ...leg, start, end: out };
    }
    const now = live[ride++];
    if (!now) return leg;
    out = now.end;
    const { departureDelayMin: _departure, arrivalDelayMin: _arrival, ...planned } = leg;
    const { from, to, start, end, durationS, realTime, cancelled, intermediateStops } = now;
    return {
      ...planned,
      ...{ start, end, durationS, realTime, cancelled, intermediateStops },
      from: { ...leg.from, ...from },
      to: { ...leg.to, ...to },
      ...(now.departureDelayMin === undefined ? {} : { departureDelayMin: now.departureDelayMin }),
      ...(now.arrivalDelayMin === undefined ? {} : { arrivalDelayMin: now.arrivalDelayMin }),
    };
  });
  const end = legs.at(-1)?.end ?? trip.end;
  return {
    ...trip,
    legs,
    end,
    durationS: (end - trip.start) / 1000,
    realTime: legs.some((l) => l.realTime),
    cancelled: legs.some((l) => l.cancelled),
  };
}

export function ridesOf({ legs }: TransitItinerary): Ride[] {
  const rides: Ride[] = [];
  let index = 0;
  for (const leg of legs) {
    const last = rides.at(-1);
    if (leg.kind !== "transit") {
      if (last) last.walk += leg.durationS;
      continue;
    }
    if (last && leg.stayOn) last.off = leg;
    else rides.push({ index, on: leg, off: leg, walk: 0 });
    index++;
  }
  return rides;
}

export function brokenAt(rides: Ride[]): Broken | undefined {
  for (const [i, ride] of rides.entries()) {
    if (ride.on.cancelled || ride.off.cancelled) return { ride, why: "cancelled" };
    const before = rides[i - 1];
    if (before && before.off.end + before.walk * 1000 > ride.on.start)
      return { ride, why: "missed" };
  }
  return undefined;
}

export function stepAt(rides: Ride[], now: number, said?: Said): Step {
  const heard = said && rides.find((r) => r.index === said.ride);
  if (heard && !said.aboard) return { kind: "board", ride: heard };
  // (what was cancelled or gone before one got there didn't take anybody)
  const gone = brokenAt(rides)?.ride;
  const open = gone ? rides.slice(0, rides.indexOf(gone)) : rides;
  const last = open.findLastIndex((r) => r.on.start <= now);
  const ride = rides[last];
  const next = rides[last + 1];
  if (ride && ride.off.end > now) return { kind: "alight", ride, ...(next ? { next } : {}) };
  return next ? { kind: "board", ride: next } : { kind: "walk" };
}
