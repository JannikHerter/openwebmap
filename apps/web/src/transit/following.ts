import type { TransitItinerary, TransitLeg, TripChances } from "./motis.ts";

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

/** What is known besides the times. */
export interface Known {
  said?: Said | undefined;
  /** They were told that they will miss this ride. */
  warned?: number | undefined;
}

/** A trip that somebody is on, as the app keeps it. */
export interface FollowedTrip {
  trip: TransitItinerary;
  /** The plan's it is from, for what else one can do on the way. */
  query: string;
  said?: Said | undefined;
  /** When all of it is over by the times known last, epoch ms. */
  end?: number;
  live?: LiveRides | undefined;
}

/** The trip's rides as they were known last: also for a page that is opened again in a tunnel. */
export interface LiveRides {
  rides: TransitLeg[];
  /** What the service said of each: it holds that while there is no live data, so it is sent back. */
  heard?: unknown[] | undefined;
  /** When, epoch ms. */
  at: number;
  /** Some of it is what was known then. */
  since?: number | undefined;
}

/** Who was told that they will miss a train isn't told otherwise for a minute more or less. */
const STEADY_MS = 2 * 60_000;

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
  /** `skipped`: it runs, but not to the stop where they get off. */
  why: "cancelled" | "skipped" | "missed";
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

/** (That the arrival is live says nothing about the platform.) */
const isDepartureLive = (leg: TransitLeg) => leg.departureLive ?? leg.realTime;

/** Which departure of the timetable it is, whatever has changed since. */
const departureOf = ({ ride }: TransitLeg) => (ride ? `${ride.tripId} ${ride.departure}` : "");

/**
 * Live data can be missing for a while, and then the timetable's platform is only what was planned:
 * who was sent to another one (by the trip as `shown`, or another way) stays there, on each way
 * with that train, until something else is said.
 */
export function holdPlatforms<
  T extends {
    rides?: TransitLeg[] | undefined;
    plan?: { itineraries: TransitItinerary[] } | undefined;
  },
>(answer: T, shown: TransitItinerary, ways: TransitItinerary[] = []): T {
  const now = shown.legs.filter((leg) => leg.kind === "transit");
  const moved = new Map<string, string>();
  for (const leg of [...ways.flatMap((way) => way.legs), ...now]) {
    if (leg.from.trackChanged && leg.from.track) moved.set(departureOf(leg), leg.from.track);
    // (what is known of their own train, the last here, goes before what an older plan said)
    else if (isDepartureLive(leg)) moved.delete(departureOf(leg));
  }
  const held = (leg: TransitLeg, departure = departureOf(leg)): TransitLeg => {
    const track = departure && moved.get(departure);
    if (!track || isDepartureLive(leg) || leg.from.trackChanged) return leg;
    return { ...leg, from: { ...leg.from, track, trackChanged: true } };
  };
  const { rides, plan } = answer;
  return {
    ...answer,
    ...(rides && { rides: rides.map((leg, i) => held(leg, now[i] && departureOf(now[i]))) }),
    ...(plan && {
      plan: {
        ...plan,
        itineraries: plan.itineraries.map((it) => ({
          ...it,
          legs: it.legs.map((leg) => held(leg)),
        })),
      },
    }),
  };
}

/** What a plan of `at` knew of its rides. */
export function liveOf({ legs }: TransitItinerary, at: number): LiveRides {
  const iso = (ms: number) => new Date(ms).toISOString();
  const rides = legs.filter((leg) => leg.kind === "transit");
  const late = (time: number, planned = "") =>
    time === Date.parse(planned) ? undefined : { time: iso(time), at: iso(at) };
  const heard = rides.map(({ ride, start, end }) => ({
    departure: late(start, ride?.departure),
    arrival: late(end, ride?.arrival),
  }));
  return { rides, heard, at };
}

/** When all of it is over: the train that they sit in may be there after one that they miss was to be. */
export const overAt = ({ legs, end }: TransitItinerary) =>
  legs.reduce((over, leg) => Math.max(over, leg.end), end);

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
    const { departureDelayMin: _d, arrivalDelayMin: _a, ...timed } = leg;
    const { departureLive: _from, arrivalLive: _to, ...planned } = timed;
    const { from, to, start, end, durationS, realTime, cancelled, intermediateStops } = now;
    return {
      ...planned,
      ...{ start, end, durationS, realTime, cancelled, intermediateStops },
      from: { ...leg.from, ...from },
      to: { ...leg.to, ...to },
      ...(now.departureDelayMin === undefined ? {} : { departureDelayMin: now.departureDelayMin }),
      ...(now.arrivalDelayMin === undefined ? {} : { arrivalDelayMin: now.arrivalDelayMin }),
      ...(now.departureLive === undefined ? {} : { departureLive: now.departureLive }),
      ...(now.arrivalLive === undefined ? {} : { arrivalLive: now.arrivalLive }),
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

/** Whether they say that this ride took them, by what they say of one. */
const boarded = ({ index }: Ride, { said }: Known) =>
  !!said && (said.aboard ? index <= said.ride : index < said.ride);

export function brokenAt(rides: Ride[], known: Known = {}): Broken | undefined {
  const { said, warned } = known;
  for (const [i, ride] of rides.entries()) {
    const took = boarded(ride, known);
    if (!took && ride.on.cancelled) return { ride, why: "cancelled" };
    const before = rides[i - 1];
    // (who says that they aren't in it is where it leaves)
    if (before && !took && ride.index !== said?.ride) {
      const there = before.off.end + before.walk * 1000;
      if (there + (warned === ride.index ? STEADY_MS : 0) > ride.on.start)
        return { ride, why: "missed" };
    }
    // (or it doesn't go on under its other number; and of one that runs all the same, against the
    // reports, they aren't true for its stops either)
    const skips = ride.off.cancelled || ride.off.to.cancelled;
    if (skips && !ride.on.cancelled && !(said && ride.index < said.ride))
      return { ride, why: "skipped" };
  }
  return undefined;
}

export function stepAt(rides: Ride[], now: number, known: Known = {}): Step {
  const { said } = known;
  const heard = said && rides.find((r) => r.index === said.ride);
  if (heard && !said.aboard) return { kind: "board", ride: heard };
  // (what was cancelled or gone before one got there didn't take anybody; what only leaves out their
  // stop did, and they can't have got off there)
  const broken = brokenAt(rides, known);
  const skipped = broken?.why === "skipped" ? broken.ride : undefined;
  const open = broken ? rides.indexOf(broken.ride) + (skipped ? 1 : 0) : rides.length;
  const last = rides.findLastIndex((r, i) => boarded(r, known) || (i < open && r.on.start <= now));
  const ride = rides[last];
  const next = rides[last + 1];
  if (ride && (ride.off.end > now || ride === skipped))
    return { kind: "alight", ride, ...(next ? { next } : {}) };
  return next ? { kind: "board", ride: next } : { kind: "walk" };
}

/** A way without the times it is at now: its vehicles, and where one gets off them. */
const vehiclesOf = ({ legs }: TransitItinerary) =>
  legs.flatMap(({ ride }) => (ride ? [`${ride.tripId} ${ride.toParentId ?? ride.toStopId}`] : []));

/** The times at which one changes on it. */
export const timesOf = ({ legs }: TransitItinerary) =>
  legs.flatMap(({ ride, start, end }) => (ride ? [`${start} ${end}`] : []));

/** What is known of a way, and when it and their trip were to end when that was worked out. */
export interface KnownWay extends TripChances {
  rated?: { end: number; own: number | undefined };
}

/** An answer's ways. `own`: the first of them is what is left of their trip. */
interface Ways {
  ways: TransitItinerary[];
  own: boolean;
}

/**
 * What was known of the ways before, for the same ones as they are now. `gotOff`: those of before began
 * in a vehicle that they have left since. How sure an arrival is goes with its times. A suggestion stays
 * until its way loses against their trip, since it was made: it must not come and go with each minute.
 */
export function knownStill(
  before: Ways,
  known: Map<string, KnownWay>,
  { ways, own }: Ways,
  gotOff: boolean,
): Map<string, KnownWay> {
  const from = gotOff ? 1 : 0;
  const key = (way: TransitItinerary, of: typeof timesOf, skip = 0) =>
    of(way).slice(skip).join("|");
  const rated = before.ways.filter((way) => known.has(way.id));
  const old = new Map(rated.map((way) => [key(way, vehiclesOf, from), way]));
  const endOf = (all: Ways) => (all.own ? all.ways[0]?.end : undefined);
  const trip = endOf({ ways, own });
  return new Map(
    ways.flatMap((way) => {
      const was = old.get(key(way, vehiclesOf));
      const its = was && known.get(was.id);
      if (!its) return [];
      const { chances, recommended = false } = its;
      const { rated = { end: was.end, own: endOf(before) } } = its;
      const same = was.end === way.end && key(was, timesOf, from) === key(way, timesOf);
      // (how much their trip lost meanwhile, if it is still one)
      const lost = trip === undefined || rated.own === undefined ? 0 : trip - rated.own;
      const holds = way.end - rated.end - lost <= STEADY_MS;
      return [
        [
          way.id,
          { ...(same && chances ? { chances } : {}), recommended: recommended && holds, rated },
        ],
      ];
    }),
  );
}

/** With ids that tell apart to get off a train and to stay in it for longer. */
export function apart(ways: TransitItinerary[]): TransitItinerary[] {
  return ways.map((way) => ({ ...way, id: [way.id, ...vehiclesOf(way)].join("|") }));
}

/**
 * Whether one can still go this way. `aboard`: it starts in the vehicle they sit in; `stranded`: they
 * got off that for it, as their own trip doesn't work.
 */
export function isOpen(
  way: TransitItinerary,
  { aboard, stranded, now }: { aboard: boolean; stranded: boolean; now: number },
): boolean {
  const [first, second] = ridesOf(way);
  // (without a connection the last answer may be from before they got off)
  const off = stranded ? (second?.on.start ?? way.end) : first?.off.end;
  // (the walk to its first vehicle takes its time: one has to set off)
  const until = aboard ? off : first && way.start;
  // (a minute for the clocks)
  return until === undefined || until > now - 60_000;
}
