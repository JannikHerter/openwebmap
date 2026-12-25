import { afterEach, describe, expect, test, vi } from "vitest";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import { changesSince, failureOf, refreshMs, refreshTrip, runsToAsk, withRuns } from "./live.ts";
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

/*
 * After an import of new timetables: the ids are other ones. `rows` is the board of the ride's stop,
 * `trips` the runs the service knows, by id.
 */
type Row = {
  id: string;
  line?: string;
  at: string;
  number?: string;
  headsign?: string;
  /** How late it leaves, in minutes: that is when the board has it. */
  late?: number;
};

/**
 * What was asked for, in order. `rows` undefined: the board doesn't answer. `atMostMin`: it refuses
 * to list more time than that, as a big station's does.
 */
function service(rows: Row[] | undefined, trips: Map<string, MotisItinerary>, atMostMin = 60) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname, searchParams } = new URL(url, "https://owm.test");
    asked.push(pathname.split("/").at(-1) ?? "");
    if (pathname.endsWith("/stoptimes")) {
      if (!rows) return new Response("", { status: 503 });
      const from = Date.parse(searchParams.get("time") ?? "");
      const windowMs = Number(searchParams.get("window")) * 1000;
      if (windowMs > atMostMin * 60_000) return new Response("{}", { status: 422 });
      const leaves = (row: Row) => at(row.at) + (row.late ?? 0) * 60_000;
      const listed = rows.filter((row) => leaves(row) >= from && leaves(row) <= from + windowMs);
      const stopTimes = listed.map(({ id, line, at: time, number, headsign, late }) => ({
        tripId: id,
        mode: ICE.mode,
        realTime: late !== undefined,
        headsign: headsign ?? ICE.headsign,
        displayName: line ?? ICE.displayName,
        tripShortName: number ?? ICE.tripShortName,
        cancelled: false,
        tripCancelled: false,
        place: {
          ...ICE.from,
          scheduledDeparture: `2026-11-20T${time}:00Z`,
          departure: later(`2026-11-20T${time}:00Z`, late ?? 0),
        },
      }));
      return Response.json({ stopTimes });
    }
    const trip = trips.get(searchParams.get("tripId") ?? "");
    return trip ? Response.json(trip) : new Response("{}", { status: 404 });
  });
  return asked;
}
/** The ICE's run, moved in the timetable by so many minutes. */
const planned = (departs = 0, arrives = departs): MotisItinerary =>
  run(
    ICE,
    { departs, arrives },
    {
      from: { scheduledDeparture: later(ICE.scheduledStartTime, departs) as string },
      to: { scheduledArrival: later(ICE.scheduledEndTime, arrives) as string },
    },
  )[1];
const refreshed = () => refreshTrip(found, at("17:45"), at("17:40"), new AbortController().signal);
const REGIO = run(RB);

describe("when a ride's id is no longer its own", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("it is found again on the board of its stop, with the delay it has now", async () => {
    const late = run(ICE, { departs: 4 })[1];
    const asked = service([{ id: "new", at: "17:58" }], new Map([REGIO, ["new", late]]));
    const { trip, failed } = await refreshed();
    expect(failed).toBe(false);
    expect(trip.legs[3]?.run).toEqual({
      ...{ id: "new", number: "118", start: at("17:58"), end: at("18:24") },
    });
    expect(clock(trip.legs[3]?.start)).toBe("18:02");
    // the two ids, the board, the train on it
    expect(asked).toEqual(["trip", "trip", "stoptimes", "trip"]);
  });

  test("its id may also be another train's: that one isn't taken for it", async () => {
    const other = planned(1);
    const known = new Map([REGIO, [ICE.tripId ?? "", other], ["new", planned()]] as const);
    service(
      [
        { id: ICE.tripId ?? "", at: "17:59", number: "7", line: "ICE" },
        { id: "new", at: "17:58" },
      ],
      known,
    );
    expect((await refreshed()).trip.legs[3]?.run?.id).toBe("new");
  });

  test("a train with a number may leave up to an hour earlier or later in the new timetable", async () => {
    service([{ id: "new", at: "18:28" }], new Map([REGIO, ["new", planned(30, 35)]]));
    const { trip } = await refreshed();
    expect(changesSince(found, trip, at("17:45")).map((c) => c.kind)).toEqual([
      "departure",
      "arrival",
    ]);
    expect([clock(trip.legs[3]?.start), clock(trip.end)]).toEqual(["18:28", "19:01"]);
    expect(failureOf(trip)).toBeUndefined();
    // so early that the train before gets there too late
    service([{ id: "new", at: "17:50" }], new Map([REGIO, ["new", planned(-8)]]));
    expect(failureOf((await refreshed()).trip)).toMatchObject({ index: 3, why: "missed" });
  });

  test("the number tells it, whatever a file calls the line", async () => {
    const rows = [
      { id: "a", at: "17:58", line: "ICE 7", number: "7" },
      { id: "new", at: "17:58", line: "ICE" },
    ];
    const moved = [
      { id: "a", at: "17:59", number: "7" },
      { id: "new", at: "18:20" },
    ];
    service(rows, new Map([REGIO, ["a", planned()], ["new", planned()]]));
    expect((await refreshed()).trip.legs[3]?.run?.id).toBe("new");
    service(moved, new Map([REGIO, ["a", planned(1)], ["new", planned(22)]]));
    expect((await refreshed()).trip.legs[3]?.run?.id).toBe("new");
  });

  test("it is gone when there is no such train, or one that goes elsewhere", async () => {
    const gone = { index: 3, why: "gone" };
    service([], new Map([REGIO]));
    expect(failureOf((await refreshed()).trip)).toMatchObject(gone);
    service([{ id: "new", at: "17:58", number: "9" }], new Map([REGIO, ["new", planned()]]));
    expect(failureOf((await refreshed()).trip)).toMatchObject(gone);
    const elsewhere = run(ICE, {}, { to: { stopId: "x", lat: 48.1 } })[1];
    service([{ id: "new", at: "17:58" }], new Map([REGIO, ["new", elsewhere]]));
    const { trip, failed } = await refreshed();
    expect([failureOf(trip)?.why, failed]).toEqual(["gone", false]);
    // the trains before it are as they were
    expect(trip.legs[1]?.gone).toBeUndefined();
  });

  test("nobody guesses between two trains", async () => {
    // (their numbers aren't known)
    const row = (id: string, time: string, headsign?: string): Row => ({
      ...{ id, at: time, number: "x", line: "ICE 118" },
      ...(headsign ? { headsign } : {}),
    });
    const two = (a?: string, b?: string) => [row("a", "17:58", a), row("b", "17:58", b)];
    const both = new Map([REGIO, ["a", planned()], ["b", planned()]] as const);
    service(two("Emden", "Kiel"), both);
    expect(failureOf((await refreshed()).trip)).toMatchObject({ index: 3, why: "gone" });
    // one goes where ours goes, or gets there when ours does
    service(two("Emden"), both);
    expect((await refreshed()).trip.legs[3]?.run?.id).toBe("b");
    service(two(), new Map([REGIO, ["a", planned(0, 9)], ["b", planned()]]));
    expect((await refreshed()).trip.legs[3]?.run?.id).toBe("b");
    // and at other times there must be only one
    const moved = [row("a", "17:50"), row("b", "18:06")];
    service(moved, new Map([REGIO, ["a", planned(-8, 0)], ["b", planned(8)]]));
    expect(failureOf((await refreshed()).trip)?.why).toBe("gone");
  });

  test("one train listed twice is one train: the one with live times", async () => {
    const twice = [
      { id: "a", at: "17:58" },
      { id: "b", at: "17:58", late: 3 },
    ];
    service(twice, new Map([REGIO, ["a", planned()], ["b", run(ICE, { departs: 3 })[1]]]));
    const { trip } = await refreshed();
    expect([trip.legs[3]?.run?.id, clock(trip.legs[3]?.start)]).toEqual(["b", "18:01"]);
  });

  test("a train with another number is another one, unless it has the very same times", async () => {
    const next = [{ id: "a", at: "18:06", number: "120", line: "ICE 118" }];
    service(next, new Map([REGIO, ["a", planned(8)]]));
    expect(failureOf((await refreshed()).trip)?.why).toBe("gone");
    const same = [{ id: "a", at: "17:58", number: "120", line: "ICE 118" }];
    service(same, new Map([REGIO, ["a", planned(0, 5)]]));
    expect(failureOf((await refreshed()).trip)?.why).toBe("gone");
    service(same, new Map([REGIO, ["a", planned()]]));
    expect((await refreshed()).trip.legs[3]?.run?.id).toBe("a");
  });

  test("a late train is found at the time it leaves now, not taken for the next one", async () => {
    const rows = [
      { id: "new", at: "17:58", late: 95 },
      { id: "next", at: "18:06", number: "x", line: "ICE 118" },
    ];
    const known = new Map([REGIO, ["new", run(ICE, { departs: 95 })[1]], ["next", planned(8)]]);
    service(rows, known as Map<string, MotisItinerary>);
    const { trip } = await refreshed();
    expect([trip.legs[3]?.run?.id, clock(trip.legs[3]?.start)]).toEqual(["new", "19:33"]);
  });

  test("a late bus has no number: the one the other way is on time, and isn't it", async () => {
    const bus = found.legs.map((l, i) => (i === 3 && l.run ? { ...l, run: { ...l.run } } : l));
    delete bus[3]?.run?.number;
    const back = run(ICE, {}, { to: RB.from })[1];
    const rows = [
      { id: "new", at: "17:58", late: 15 },
      { id: "back", at: "17:58", headsign: "Elsewhere" },
    ];
    service(rows, new Map([REGIO, ["new", run(ICE, { departs: 15 })[1]], ["back", back]]));
    const signal = new AbortController().signal;
    const { trip } = await refreshTrip({ ...found, legs: bus }, at("17:45"), at("17:40"), signal);
    expect([trip.legs[3]?.run?.id, clock(trip.legs[3]?.start)]).toEqual(["new", "18:13"]);
  });

  test("a big station's board is asked for in smaller parts", async () => {
    const rows = [{ id: "new", at: "18:28" }];
    const known = new Map([REGIO, ["new", planned(30)]] as const);
    service(rows, known, 20);
    expect((await refreshed()).trip.legs[3]?.run?.id).toBe("new");
    // it never answers: not known, and not gone
    const asked = service(rows, known, 1);
    const { trip, failed } = await refreshed();
    expect([failed, failureOf(trip)]).toEqual([true, undefined]);
    expect(asked.length).toBeLessThan(8);
  });

  test("without an answer nothing is said to be gone", async () => {
    service(undefined, new Map([REGIO]));
    const { trip, failed } = await refreshed();
    expect([failed, failureOf(trip)]).toEqual([true, undefined]);
    // the train is on the board, but can't be asked for
    service([{ id: "new", at: "17:58" }], new Map([REGIO]));
    expect((await refreshed()).failed).toBe(true);
  });
});
