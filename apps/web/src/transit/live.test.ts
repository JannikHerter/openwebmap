import { expect, test } from "vitest";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import { changesSince, failureOf, refreshMs, runsToAsk, withRuns } from "./live.ts";
import {
  type MotisItinerary,
  type MotisLeg,
  type MotisPlace,
  parseItinerary,
  type TransitItinerary,
} from "./motis.ts";

/*
 * RB 48 Köln Hbf 17:52 – Köln Messe/Deutz 17:54, a walk of 2 minutes, ICE 17:58 – Düsseldorf 18:24
 * and 2 more minutes on foot. If the ICE is missed: another one, 18:11 – 18:32.
 * The same tests as core/api/LiveTripTest.kt.
 */
const plan = plans.itineraries as unknown as MotisItinerary[];
const at = (time: string) => Date.parse(`2026-11-20T${time}:00Z`);
const later = (iso: string | undefined, min: number) =>
  iso && new Date(Date.parse(iso) + min * 60_000).toISOString();

function legOf(trip: number, i: number): MotisLeg {
  const leg = plan[trip]?.legs[i];
  if (!leg) throw new Error("not in the Köln fixture");
  return leg;
}
const RB = legOf(0, 1);
const ICE = legOf(0, 3);
const NEXT = legOf(1, 1);

const found: TransitItinerary = parseItinerary({
  ...(plan[0] as MotisItinerary),
  legs: [legOf(0, 0), RB, legOf(0, 2), { ...ICE, ifMissed: wayOn() }, legOf(0, 4)],
});

function wayOn() {
  const way = plan[1] as MotisItinerary;
  return {
    itinerary: { ...way, startTime: NEXT.startTime, duration: 1380, legs: way.legs.slice(1) },
  };
}

/** How `/v6/trip` answers: the whole run, here with a stop before and one after the ride. */
function run(
  leg: MotisLeg,
  { departs = 0, arrives = departs }: { departs?: number; arrives?: number } = {},
  change: { from?: Partial<MotisPlace>; to?: Partial<MotisPlace>; cancelled?: boolean } = {},
): [string, MotisItinerary] {
  const from: MotisPlace = {
    ...leg.from,
    scheduledDeparture: leg.scheduledStartTime,
    departure: later(leg.startTime, departs) as string,
    ...change.from,
  };
  const to: MotisPlace = {
    ...leg.to,
    scheduledArrival: leg.scheduledEndTime,
    arrival: later(leg.endTime, arrives) as string,
    ...change.to,
  };
  const start = { name: "Start", lat: 50, lon: 7, scheduledDeparture: "2026-11-20T16:00:00Z" };
  const end = { name: "End", lat: 52, lon: 7, scheduledArrival: "2026-11-20T20:00:00Z" };
  const whole = {
    ...leg,
    from: start,
    to: end,
    intermediateStops: [from, ...(leg.intermediateStops ?? []), to],
    startTime: start.scheduledDeparture,
    endTime: end.scheduledArrival,
    realTime: true,
    cancelled: change.cancelled === true,
    legGeometry: { points: "", precision: 6, length: 0 },
  };
  return [
    leg.tripId ?? "",
    { duration: 0, startTime: "", endTime: "", transfers: 0, legs: [whole] },
  ];
}

const clock = (ms: number | undefined) => ms && new Date(ms).toISOString().slice(11, 16);

test("the rides get the times of now, and the walks go with them", () => {
  const trip = withRuns(found, new Map([run(RB, { departs: 3, arrives: 1 }), run(ICE)]));
  // the walk to the station: no need to stand there 3 minutes
  expect(trip.legs.map((l) => `${clock(l.start)}-${clock(l.end)}`)).toEqual([
    "17:53-17:55",
    "17:55-17:55",
    "17:55-17:57",
    "17:58-18:24",
    "18:24-18:26",
  ]);
  expect([clock(trip.start), clock(trip.end), trip.durationS]).toEqual(["17:53", "18:26", 1980]);
  expect(trip.legs[1]).toMatchObject({
    departureDelayMin: 3,
    arrivalDelayMin: 1,
    realTime: true,
    line: "RB 48",
  });
  expect(trip.legs[1]?.shape).toEqual(found.legs[1]?.shape);
  expect([trip.realTime, failureOf(trip)]).toEqual([true, undefined]);
});

test("without an answer, or with one of another run, a ride stays as it was", () => {
  expect(withRuns(found, new Map())).toEqual(found);
  // after an import of new timetables an id can be another run's
  const other = run(ICE, {}, { from: { scheduledDeparture: "2026-11-20T17:59:00Z" } });
  expect(withRuns(found, new Map([other]))).toEqual(found);
  const elsewhere = run(ICE, {}, { from: { stopId: "x", lat: 51.5 } });
  expect(withRuns(found, new Map([elsewhere]))).toEqual(found);
});

test("a change fails when the train before leaves no time for the walk", () => {
  // there at 17:56, 2 minutes on foot: just enough
  expect(failureOf(withRuns(found, new Map([run(RB, { departs: 2 })])))).toBeUndefined();
  const late = withRuns(found, new Map([run(RB, { departs: 3 })]));
  const failure = failureOf(late);
  expect(failure).toMatchObject({ index: 3, why: "missed" });
  expect(clock(failure?.ready)).toBe("17:59");
  expect(failure?.wayOn?.legs.find((l) => l.kind === "transit")?.start).toBe(at("18:11"));
  // the next train waits long enough
  const both = new Map([run(RB, { departs: 3 }), run(ICE, { departs: 5 })]);
  expect(failureOf(withRuns(found, both))).toBeUndefined();
});

test("the way on is only one that can still be taken", () => {
  const wayOnAfter = (...runs: [string, MotisItinerary][]) =>
    failureOf(withRuns(found, new Map(runs)))?.wayOn;
  expect(wayOnAfter(run(RB, { departs: 14 }))).toBeDefined();
  expect(wayOnAfter(run(RB, { departs: 16 }))).toBeUndefined();
  expect(wayOnAfter(run(RB, { departs: 16 }), run(NEXT, { departs: 5 }))).toBeDefined();
  expect(wayOnAfter(run(RB, { departs: 3 }), run(NEXT, {}, { cancelled: true }))).toBeUndefined();
});

test("a cancelled ride, and a stop that is left out", () => {
  const cancelled = withRuns(found, new Map([run(ICE, {}, { cancelled: true })]));
  expect(cancelled.cancelled).toBe(true);
  expect(failureOf(cancelled)).toMatchObject({ index: 3, why: "cancelled" });
  expect(failureOf(cancelled)?.wayOn).toBeDefined();
  const first = failureOf(withRuns(found, new Map([run(RB, {}, { cancelled: true })])));
  expect(first).toMatchObject({ index: 1, why: "cancelled" });
  expect(first?.wayOn).toBeUndefined();
  const skipped = withRuns(found, new Map([run(ICE, {}, { to: { cancelled: true } })]));
  expect(failureOf(skipped)).toMatchObject({ index: 3, why: "skipped" });
});

test("what changed is said for the rides still to come, and nothing after a change that fails", () => {
  const said = (now: string, ...runs: [string, MotisItinerary][]) =>
    changesSince(found, withRuns(found, new Map(runs)), at(now)).map((c) =>
      c.kind === "platform"
        ? `${c.leg.line} ${c.was} → ${c.track}`
        : `${c.kind} ${clock(c.was)} → ${clock(c.at)}`,
    );
  const moved = { from: { track: "12", scheduledTrack: "94" } };
  expect(
    said("17:45", run(RB, { departs: 1 }), run(ICE, { departs: 4, arrives: 6 }, moved)),
  ).toEqual(["departure 17:58 → 18:02", "ICE 118 1 → 12", "arrival 18:26 → 18:32"]);
  // on board of the ICE only the arrival counts
  expect(said("18:05", run(ICE, { departs: 4, arrives: 6 }, moved))).toEqual([
    "arrival 18:26 → 18:32",
  ]);
  expect(said("17:45", run(RB, { departs: 4 }), run(ICE, {}, moved))).toEqual([
    "departure 17:52 → 17:56",
  ]);
});

test("asks about the rides not over, and about the way on only when it is needed", () => {
  const ask = (trip: typeof found, now: string, known = now) => runsToAsk(trip, at(now), at(known));
  expect(ask(found, "17:45")).toEqual([RB.tripId, ICE.tripId]);
  expect(ask(found, "18:00")).toEqual([ICE.tripId]);
  expect(ask(found, "18:30")).toEqual([]);
  // last known on the train, looked at again later: it may have got late since
  expect(ask(found, "18:01", "17:55")).toEqual([RB.tripId, ICE.tripId]);
  expect(ask(found, "21:00", "17:55")).toEqual([ICE.tripId]);
  const late = withRuns(found, new Map([run(RB, { departs: 5 })]));
  expect(ask(late, "17:45")).toEqual([RB.tripId, ICE.tripId, NEXT.tripId]);
  // seldom for a trip of tomorrow
  expect([refreshMs(found, at("17:00")), refreshMs(found, at("10:00"))]).toEqual([60_000, 600_000]);
});

/** RB 48 to a stop, 5 min there, then the ICE and its walks: what is between them was a change. */
function withStop(stayMin: number, last?: "missing"): TransitItinerary {
  const [walk, , change, , out] = [0, 1, 2, 3, 4].map((i) => legOf(0, i));
  const second = last ? [] : [change, { ...ICE, ifMissed: wayOn() }, out];
  return parseItinerary({
    ...(plan[0] as MotisItinerary),
    legs: [walk, RB, ...second] as MotisLeg[],
    sections: [
      { legs: 2, startTime: "2026-11-20T17:50:00Z", endTime: "2026-11-20T17:54:00Z", stayMin },
      last
        ? { ...{ legs: 0, missing: true }, startTime: RB.endTime, endTime: "2026-11-20T19:00:00Z" }
        : { legs: 3, startTime: RB.endTime, endTime: "2026-11-20T18:26:00Z" },
    ],
  });
}

test("with a stop on the way a delay moves only its own section, if the stay takes it in", () => {
  const trip = withRuns(withStop(0), new Map([run(RB, { departs: 0, arrives: 1 }), run(ICE)]));
  // one leaves the stop a minute later, and its train goes as planned
  expect(trip.legs.map((l) => clock(l.start))).toEqual([
    "17:50",
    "17:52",
    "17:55",
    "17:58",
    "18:24",
  ]);
  expect(trip.sections?.map((s) => `${clock(s.start)}-${clock(s.end)}`)).toEqual([
    "17:50-17:55",
    "17:55-18:26",
  ]);
  expect(failureOf(trip)).toBeUndefined();
});

test("the stay belongs to the time one needs to catch the ride after it", () => {
  expect(failureOf(withRuns(withStop(2), new Map([run(RB)])))).toBeUndefined();
  const late = failureOf(withRuns(withStop(2), new Map([run(RB, { arrives: 1 })])));
  expect(late).toMatchObject({ index: 3, why: "missed" });
  expect(clock(late?.ready)).toBe("17:59");
  // a way that is missing at the end has no ride to miss
  expect(failureOf(withStop(2, "missing"))).toBeUndefined();
});
