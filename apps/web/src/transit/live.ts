import { distanceM } from "../lib/geo.ts";
import {
  fetchRun,
  type MotisItinerary,
  type MotisPlace,
  parseLeg,
  type TransitItinerary,
  type TransitLeg,
  type TransitStop,
} from "./motis.ts";

/**
 * How an open connection goes now: its runs are asked for again (`/v6/trip`, one small answer
 * each) and their times, platforms and cancellations put into the trip that was found. The rides
 * stay the ones of the search. Kotlin port: core/api/LiveTrip.kt.
 */

const MIN = 60_000;

/** Runs as they go now, by trip id. */
export type Runs = Map<string, MotisItinerary>;

const isRide = (leg: TransitLeg) => leg.kind === "transit";

/** A changed platform is another stop of the station: near is enough, the planned time is equal. */
const isAt = (p: MotisPlace, stop: TransitStop) =>
  p.stopId === stop.stopId || distanceM([p.lon, p.lat], stop.lngLat) < 500;

/** The ride as its run goes now; undefined if the run doesn't have it (its id is another's now). */
function rideNow(leg: TransitLeg, { legs: [run] }: MotisItinerary): TransitLeg | undefined {
  if (!run || !leg.run) return undefined;
  const { start, end } = leg.run;
  const places = [run.from, ...(run.intermediateStops ?? []), run.to];
  const on = places.findIndex(
    (p) => Date.parse(p.scheduledDeparture ?? "") === start && isAt(p, leg.from),
  );
  const off = places.findIndex(
    (p, i) => i > on && Date.parse(p.scheduledArrival ?? "") === end && isAt(p, leg.to),
  );
  const [from, to] = [places[on], places[off]];
  if (!from?.scheduledDeparture || !to?.scheduledArrival) return undefined;
  const now = parseLeg({
    ...run,
    from,
    to,
    startTime: from.departure ?? from.scheduledDeparture,
    endTime: to.arrival ?? to.scheduledArrival,
    scheduledStartTime: from.scheduledDeparture,
    scheduledEndTime: to.scheduledArrival,
    intermediateStops: places.slice(on + 1, off),
  });
  const { departureDelayMin: _dep, arrivalDelayMin: _arr, ...found } = leg;
  if (now.cancelled || now.from.cancelled) delete found.secondClassDepartureForecast;
  return {
    ...found,
    from: stopNow(leg.from, now.from),
    to: stopNow(leg.to, now.to),
    intermediateStops: now.intermediateStops,
    start: now.start,
    end: now.end,
    durationS: (now.end - now.start) / 1000,
    realTime: now.realTime,
    cancelled: now.cancelled,
    ...(now.departureDelayMin !== undefined ? { departureDelayMin: now.departureDelayMin } : {}),
    ...(now.arrivalDelayMin !== undefined ? { arrivalDelayMin: now.arrivalDelayMin } : {}),
  };
}

/** Its place on the map stays: the walks still lead there. */
function stopNow({ track: _, ...found }: TransitStop, now: TransitStop): TransitStop {
  return {
    ...found,
    trackChanged: now.trackChanged,
    cancelled: now.cancelled,
    ...(now.track ? { track: now.track } : {}),
    ...(now.time !== undefined ? { time: now.time } : {}),
  };
}

/** The trip with its rides, and the ways on after a missed change, as those runs go now. */
export function withRuns(trip: TransitItinerary, runs: Runs): TransitItinerary {
  const rides = trip.legs.map((leg) => {
    const run = leg.run && runs.get(leg.run.id);
    return (run && rideNow(leg, run)) || leg;
  });
  const legs = rides.map((leg, i) => {
    if (isRide(leg)) {
      const way = leg.ifMissed?.trip;
      return way ? { ...leg, ifMissed: { ...leg.ifMissed, trip: withRuns(way, runs) } } : leg;
    }
    // As in a new search: one walks to the first stop when its train comes, and on from every
    // other when one gets there
    const before = trip.legs.findLastIndex((l, at) => at < i && isRide(l));
    const next = trip.legs.findIndex(isRide);
    const later =
      before >= 0
        ? (rides[before]?.end ?? 0) - (trip.legs[before]?.end ?? 0)
        : (rides[next]?.start ?? 0) - (trip.legs[next]?.start ?? 0);
    return later ? { ...leg, start: leg.start + later, end: leg.end + later } : leg;
  }) as TransitLeg[];
  const start = trip.start + ((legs[0]?.start ?? 0) - (trip.legs[0]?.start ?? 0));
  const end = trip.end + ((legs.at(-1)?.end ?? 0) - (trip.legs.at(-1)?.end ?? 0));
  return {
    ...trip,
    start,
    end,
    durationS: (end - start) / 1000,
    legs,
    realTime: legs.some((l) => l.realTime),
    cancelled: legs.some((l) => l.cancelled),
  };
}

// ---- Whether it still works --------------------------------------------------------------

export interface Failure {
  /** Of the ride one can't take, in the trip's legs. */
  index: number;
  leg: TransitLeg;
  /** Its stop is left out, or the ride before gets there too late. */
  why: "cancelled" | "skipped" | "missed";
  /** When one can be at its stop, epoch ms; none for the first ride. */
  ready?: number;
  /** The way on that was found with the trip (`ifMissed`), if one can still take that. */
  wayOn?: TransitItinerary;
}

/** The first thing that goes wrong. What comes after it doesn't matter any more. */
export function failureOf({ legs }: TransitItinerary): Failure | undefined {
  let ready: number | undefined;
  for (const [index, leg] of legs.entries()) {
    if (!isRide(leg)) {
      if (ready !== undefined) ready += leg.durationS * 1000;
      continue;
    }
    const late = ready !== undefined && !leg.stayOn && leg.start < ready;
    const why = leg.cancelled
      ? "cancelled"
      : leg.from.cancelled || leg.to.cancelled
        ? "skipped"
        : late
          ? "missed"
          : undefined;
    if (why) {
      const way = leg.ifMissed?.trip;
      const first = way?.legs.find(isRide);
      const works = way && first && first.start >= (ready ?? 0) && !failureOf(way);
      return {
        index,
        leg,
        why,
        ...(ready !== undefined ? { ready } : {}),
        ...(works ? { wayOn: way } : {}),
      };
    }
    ready = leg.end;
  }
  return undefined;
}

// ---- What changed ------------------------------------------------------------------------

/** Smaller ones come and go with every update. */
const WORTH_SAYING = 2 * MIN;

export const isOtherTime = (now: number, found: number) => Math.abs(now - found) >= WORTH_SAYING;

/** `was`: as it was found. The arrival is the trip's, at the destination. */
export type Change =
  | { kind: "departure" | "arrival"; leg: TransitLeg; at: number; was: number }
  | { kind: "platform"; leg: TransitLeg; track: string; was?: string };

/**
 * What is different from the trip as it was found, for the rides still to come. That a ride can't
 * be taken is a `Failure`, and nothing after it is said.
 */
export function changesSince(
  found: TransitItinerary,
  trip: TransitItinerary,
  now: number,
): Change[] {
  const failure = failureOf(trip);
  const changes: Change[] = [];
  for (const [i, leg] of trip.legs.slice(0, failure?.index).entries()) {
    const old = found.legs[i];
    if (!old || !isRide(leg) || leg.start < now) continue;
    if (isOtherTime(leg.start, old.start))
      changes.push({ kind: "departure", leg, at: leg.start, was: old.start });
    const { track } = leg.from;
    const was = old.from.track;
    if (track && track !== was)
      changes.push({ kind: "platform", leg, track, ...(was ? { was } : {}) });
  }
  const last = trip.legs.findLast(isRide);
  if (last && !failure && trip.end >= now && isOtherTime(trip.end, found.end))
    changes.push({ kind: "arrival", leg: last, at: trip.end, was: found.end });
  return changes;
}

// ---- Asking ------------------------------------------------------------------------------

/** The live data are up to two minutes old themselves: more often shows nothing new. */
const REFRESH_MS = MIN;
/** Long before it starts there is little live about a trip. */
const REFRESH_EARLY_MS = 10 * MIN;
const SOON_MS = 3 * 60 * MIN;
/** A ride that should be over may still be late. */
const OVER_MS = 5 * MIN;
/** … but not about a run that never answers, all day long. */
const GIVE_UP_MS = 3 * 60 * MIN;

export const refreshMs = (trip: TransitItinerary, now: number) =>
  trip.start - now > SOON_MS ? REFRESH_EARLY_MS : REFRESH_MS;

/**
 * The runs worth asking about: those not over when the times were last known (`at`), and of the
 * way on if a change fails. Not those over by now: after an hour in the pocket a train that got
 * late since then would keep its old times.
 */
export function runsToAsk(trip: TransitItinerary, now: number, at: number): string[] {
  const legs = [...trip.legs, ...(failureOf(trip)?.leg.ifMissed?.trip?.legs ?? [])];
  const open = legs.filter((l) => at < l.end + OVER_MS && now < l.end + GIVE_UP_MS);
  return [...new Set(open.flatMap((l) => l.run?.id ?? []))];
}

/** The trip as it goes now, last known `at`. `failed`: not all of it is known, the rest is as it was. */
export async function refreshTrip(
  trip: TransitItinerary,
  now: number,
  at: number,
  signal: AbortSignal,
): Promise<{ trip: TransitItinerary; failed: boolean }> {
  const runs: Runs = new Map();
  const asked = new Set<string>();
  let latest = trip;
  // (a second round only when the first shows that a change fails: the trains of the way on)
  for (;;) {
    const ids = runsToAsk(latest, now, at).filter((id) => !asked.has(id));
    if (!ids.length) break;
    await Promise.all(
      ids.map(async (id) => {
        asked.add(id);
        const run = await fetchRun(id, signal).catch(() => undefined);
        if (run) runs.set(id, run);
      }),
    );
    latest = withRuns(trip, runs);
  }
  const unknown = (leg: TransitLeg) => {
    const run = leg.run && runs.get(leg.run.id);
    return run !== undefined && !rideNow(leg, run);
  };
  return { trip: latest, failed: asked.size > runs.size || trip.legs.some(unknown) };
}
