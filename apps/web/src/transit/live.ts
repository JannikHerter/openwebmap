import { distanceM } from "../lib/geo.ts";
import {
  type Departure,
  fetchBoard,
  fetchRun,
  lineLabel,
  type MotisItinerary,
  type MotisLeg,
  type MotisPlace,
  parseLeg,
  TransitError,
  type TransitItinerary,
  type TransitLeg,
  type TransitStop,
} from "./motis.ts";

/**
 * How an open connection goes now: its runs are asked for again (`/v6/trip`, one small answer
 * each) and their times, platforms and cancellations put into the trip that was found. The rides
 * stay the ones of the search. The ids change with every import of new timetables: a ride whose id
 * is no longer its own is looked for on the board of its stop. Kotlin port: core/api/LiveTrip.kt.
 */

const MIN = 60_000;

/** Runs as they go now, by trip id. */
export type Runs = Map<string, MotisItinerary>;

const isRide = (leg: TransitLeg) => leg.kind === "transit";
const lineOf = (leg: TransitLeg) => leg.line ?? "";
const placesOf = (run: MotisLeg) => [run.from, ...(run.intermediateStops ?? []), run.to];

/** A changed platform is another stop of the station: near is enough, the planned time is equal. */
const isAt = (p: MotisPlace, stop: TransitStop) =>
  p.stopId === stop.stopId || distanceM([p.lon, p.lat], stop.lngLat) < 500;

/** The ride as its run goes now; undefined if the run doesn't have it (its id is another's now). */
function rideNow(leg: TransitLeg, { legs: [run] }: MotisItinerary): TransitLeg | undefined {
  if (!run || !leg.run) return undefined;
  const { old, ...planned } = leg.run;
  const { start, end } = planned;
  // (a train that changes its line on the way has the first one's name here: the board knows)
  if (old && lineLabel(run) !== lineOf(leg)) return undefined;
  const places = placesOf(run);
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
  const { departureDelayMin: _dep, arrivalDelayMin: _arr, gone: _gone, ...found } = leg;
  if (now.cancelled || now.from.cancelled) delete found.secondClassDepartureForecast;
  return {
    ...found,
    run: planned,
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
  /** Not in the timetable any more; its stop is left out; the ride before gets there too late. */
  why: "gone" | "cancelled" | "skipped" | "missed";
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
    const why = leg.gone
      ? "gone"
      : leg.cancelled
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
  /** No answer about these: nothing is known, not even that the id is gone. */
  const unknown = new Set<string>();
  let failed = false;
  let known = trip;
  let latest = trip;
  // (a second round only when the first shows that a change fails: the trains of the way on)
  for (;;) {
    const ids = runsToAsk(latest, now, at).filter((id) => !asked.has(id));
    if (!ids.length) break;
    await Promise.all(
      ids.map(async (id) => {
        asked.add(id);
        const run = await answer(fetchRun(id, signal));
        if (run) runs.set(id, run);
        else if (run === undefined) unknown.add(id);
      }),
    );
    const legs = await Promise.all(
      known.legs.map(async (leg) => {
        const id = leg.run?.id;
        if (!id || !ids.includes(id) || unknown.has(id)) return leg;
        const run = runs.get(id);
        if (run && rideNow(leg, run)) return leg;
        const again = await findAgain(leg, runs, signal);
        if (!again) failed = true;
        return again ?? leg;
      }),
    );
    for (const leg of legs) if (leg.run) asked.add(leg.run.id);
    known = { ...known, legs };
    latest = withRuns(known, runs);
  }
  return { trip: latest, failed: failed || unknown.size > 0 };
}

/** null: the service doesn't know that (any more); undefined: no answer. */
const answer = <T>(request: Promise<T>): Promise<T | null | undefined> =>
  request.catch((err: unknown) => (err instanceof TransitError && err.noRoute ? null : undefined));

// ---- Finding a ride again ----------------------------------------------------------------

/** How far a new timetable may move a train that has a number … */
const SAME_NUMBER_MS = 60 * MIN;
/** … and the only one of a line around then. Any further, and it is another one. */
const SAME_LINE_MS = 10 * MIN;
/** With more trains of the line than this around then, nobody can say which one it is. */
const MAX_ALIKE = 6;
/** One request for a board is about so much time. */
const BOARD_MS = 60 * MIN;

/** All that leaves the ride's stop between two times. Undefined: the service didn't say. */
async function boardRows(
  leg: TransitLeg,
  from: number,
  to: number,
  signal: AbortSignal,
): Promise<Departure[] | undefined> {
  const { vehicle } = leg;
  const rows = await answer(
    fetchBoard(
      leg.from.lngLat,
      {
        ...{ arrivals: false, time: from, windowS: (to - from) / 1000, n: 1 },
        ...(vehicle ? { kind: vehicle } : {}),
      },
      signal,
    ),
  );
  if (rows) return rows;
  // refused: a big station has more than the 200 rows of an answer
  const half = (to - from) / 2;
  if (rows === undefined || half < 10 * MIN) return undefined;
  const [first, second] = await Promise.all([
    boardRows(leg, from, from + half, signal),
    boardRows(leg, from + half, to, signal),
  ]);
  return first && second && [...first, ...second];
}

type Found = NonNullable<TransitLeg["run"]> &
  Pick<Departure, "headsign" | "realTime" | "cancelled">;

/**
 * The only train of these. One can be listed twice, from two files: then the one that is known to
 * run, else the one that is known to be cancelled.
 */
function onlyOne(rides: Found[]): Found | undefined {
  const [first] = rides;
  const same = (r: Found) =>
    r.start === first?.start &&
    r.end === first.end &&
    r.number === first.number &&
    (r.number !== undefined || r.headsign === first.headsign);
  if (!rides.every(same)) return undefined;
  return rides.find((r) => r.realTime && !r.cancelled) ?? rides.find((r) => r.cancelled) ?? first;
}

/**
 * The ride under the id it has now: the train with its number, or else the one of its line that
 * leaves its stop at the planned minute and goes to where one gets off, or else the only one that
 * does at about that time (then with the new times). Two countries' files can call one train "ICE"
 * and "ICE 121", hence the number; under another number it is only taken for the same if it both
 * leaves and arrives as planned. `gone` when there is none, or several: rather none than a wrong
 * one. Undefined: the service didn't say. What it asks for is kept in `runs`.
 */
async function findAgain(
  leg: TransitLeg,
  runs: Runs,
  signal: AbortSignal,
): Promise<TransitLeg | undefined> {
  const { run, from } = leg;
  if (!run) return leg;
  const off = (d: Departure) => Math.abs(d.scheduled - run.start);
  const exact = (d: Departure) => off(d) === 0;
  const numbered = (d: Departure) => !!run.number && d.number === run.number;
  const another = (number?: string) => !!run.number && !!number && number !== run.number;
  const ofLine = (d: Departure) =>
    d.line === lineOf(leg) && (d.line || d.headsign === leg.headsign) && off(d) <= SAME_LINE_MS;
  const near = await boardRows(leg, run.start - SAME_LINE_MS, run.start + SAME_LINE_MS, signal);
  if (!near) return undefined;
  let rows = near;
  // (without a number it may be the bus the other way, from across the street)
  const sameWay = (d: Departure) => ofLine(d) && d.headsign === (leg.headsign ?? "");
  if (!near.some((d) => exact(d) && (run.number ? numbered(d) : sameWay(d)))) {
    // Moved by the new timetable, or late: the board has a train at the time it really leaves
    const begin = run.start - (run.number ? SAME_NUMBER_MS : SAME_LINE_MS);
    const hours = Math.ceil((run.start + GIVE_UP_MS - begin) / BOARD_MS);
    const parts = await Promise.all(
      Array.from({ length: hours }, (_, i) =>
        boardRows(leg, begin + i * BOARD_MS, begin + (i + 1) * BOARD_MS, signal),
      ),
    );
    if (parts.includes(undefined)) return undefined;
    rows = [...near, ...parts.flatMap((part) => part ?? [])];
  }
  const alike = rows.filter(
    (d, i) =>
      ((numbered(d) && off(d) <= SAME_NUMBER_MS) ||
        (ofLine(d) && (exact(d) || !another(d.number)))) &&
      rows.findIndex((o) => o.tripId === d.tripId && o.scheduled === d.scheduled) === i,
  );
  const own = alike.filter(numbered);
  const choices =
    [own.filter(exact), own, alike.filter(exact)].find((some) => some.length > 0) ?? alike;
  const gone: TransitLeg = { ...leg, gone: true, realTime: false };
  if (choices.length > MAX_ALIKE) return gone;
  const rides: Found[] = [];
  for (const d of choices) {
    const whole = runs.get(d.tripId) ?? (await answer(fetchRun(d.tripId, signal)));
    const [first] = whole?.legs ?? [];
    // (it is on the board: that it can't be asked for says nothing about it)
    if (!whole || !first) return undefined;
    runs.set(d.tripId, whole);
    const places = placesOf(first);
    const on = places.findIndex(
      (p) => Date.parse(p.scheduledDeparture ?? "") === d.scheduled && isAt(p, from),
    );
    const planned = run.end - run.start;
    // (a line that comes by twice: where one got off at the time it took)
    const [end] = places
      .filter((p, i) => on >= 0 && i > on && p.scheduledArrival && isAt(p, leg.to))
      .map((p) => Date.parse(p.scheduledArrival ?? ""))
      .sort((a, b) => Math.abs(a - d.scheduled - planned) - Math.abs(b - d.scheduled - planned));
    if (end === undefined || (another(d.number) && end !== run.end)) continue;
    const { tripId: id, scheduled: start, number, headsign, realTime, cancelled } = d;
    rides.push({ id, start, end, headsign, realTime, cancelled, ...(number ? { number } : {}) });
  }
  // two at the planned time: the one that gets there as planned, or goes where it says
  const there = rides.filter((r) => r.start === run.start && r.end === run.end);
  const only =
    onlyOne(rides) ?? onlyOne(there) ?? onlyOne(there.filter((r) => r.headsign === leg.headsign));
  if (!only) return gone;
  const { id, start, end, number = run.number } = only;
  return { ...leg, run: { id, start, end, ...(number ? { number } : {}) } };
}
