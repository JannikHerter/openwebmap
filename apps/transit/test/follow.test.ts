import { describe, expect, it } from "vitest";
import {
  joined,
  Motis,
  type MotisItinerary,
  type MotisLeg,
  type MotisPlace,
  type PlanOffset,
} from "../src/motis.ts";
import type { PlanDeps } from "../src/plan.ts";
import type { ShortTransfers } from "../src/short-transfers.ts";
import { askForChances, type ChancesOf } from "../src/strategy/chances.ts";
import { follow, parseFollowed } from "../src/strategy/follow.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const T0 = Date.parse("2026-12-28T08:00:00Z");
/** Minutes after 8:00. */
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace(".000Z", "Z");

const A = { lat: 50.1, lon: 8.6 };
/** The stations, 20 km from one to the next; the destination is 360 m from the last one. */
const places = Object.fromEntries(
  ["A", "B", "C", "D", "Z"].map((name, i) => [name, offset(A, i * 20_000, 0)]),
);
/** Ten minutes from the first station. */
const origin = offset(A, 0, 600);
const home = offset(places.D as typeof A, 0, 360);
/** Another platform at C. */
const platform = offset(places.C as typeof A, 0, 72);

/** A vehicle: "stop minutes of arrival and departure", `late` minutes from the stop `from` on. */
function vehicle(tripId: string, stops: Array<[string, number]>, late = 0, from = 0): MotisLeg {
  const calls = stops.map(([name, min], i): MotisPlace => {
    const real = at(min + (i >= from ? late : 0));
    return {
      name,
      stopId: name,
      ...(places[name] as typeof A),
      ...(i ? { arrival: real, scheduledArrival: at(min) } : {}),
      ...(i < stops.length - 1 ? { departure: real, scheduledDeparture: at(min) } : {}),
    };
  });
  const [first, last] = [calls[0] as MotisPlace, calls.at(-1) as MotisPlace];
  return {
    mode: "HIGHSPEED_RAIL",
    tripId,
    from: first,
    to: last,
    intermediateStops: calls.slice(1, -1),
    duration: 0,
    startTime: first.departure as string,
    endTime: last.arrival as string,
    scheduledStartTime: first.scheduledDeparture as string,
    scheduledEndTime: last.scheduledArrival as string,
    realTime: late > 0,
    legGeometry: { points: "xx", precision: 6, length: 1 },
  };
}

/** From A with the 1 to C, 4 minutes there, with the 2 to D, 5 minutes on foot. */
const one = (late = 0) =>
  vehicle("1", [["A", 0], ["B", 30], ["C", 60], ["Z", 90]], late, 2); // biome-ignore format: a row
const two = (late = 0) => vehicle("2", [["C", 70], ["D", 100]], late); // biome-ignore format: a row
const rides = [
  { tripId: "1", fromStopId: "A", departure: at(0), toStopId: "C", arrival: at(60), walk: 240 },
  { tripId: "2", fromStopId: "C", departure: at(70), toStopId: "D", arrival: at(100), walk: 300 },
];
const query = new URLSearchParams({
  fromPlace: `${origin.lat},${origin.lon}`,
  toPlace: `${home.lat},${home.lon}`,
  time: at(-10),
  preTransitModes: "WALK,RENTAL",
  postTransitModes: "WALK",
  directModes: "WALK",
  chances: "true",
});

async function on(
  now: number,
  /** (some of them go on under another number) */
  vehicles: Array<MotisLeg | MotisLeg[]>,
  o: {
    said?: object;
    found?: MotisItinerary[];
    /** Changes that take longer than MOTIS knows, and what it finds when it is told. */
    short?: { check: ShortTransfers; found: MotisItinerary[] };
    query?: Record<string, string>;
    rides?: object[];
    told?: object;
    known?: object[] | undefined;
    steps?: boolean;
    rental?: PlanDeps["rental"];
    rentalOpen?: PlanDeps["rentalOpen"];
    /** A stop besides the stations: "N". */
    stop?: typeof A;
    maxDirectS?: number;
  } = {},
) {
  const motis = new FakeMotis(
    [
      ...Object.entries(places),
      ["C2", platform] as const,
      ...(o.stop ? [["N", o.stop] as const] : []),
    ].map(([name, p]) => ({
      stopId: name,
      name,
      ...p,
      modes: ["RAIL"],
    })),
    () => ({ direct: [], itineraries: o.found ?? [] }),
  );
  const fake = Object.assign(motis, {
    vehicle: async (id: string) => {
      const parts = vehicles.map((v) => (Array.isArray(v) ? v : [v]));
      const vehicle = parts.find((of) => of.some((v) => v.tripId === id));
      return vehicle && joined(vehicle, id);
    },
  });
  if (o.short) {
    const { check, found } = o.short;
    const real = new Motis(
      "http://motis",
      async (url, init) => {
        const query = new URL(String(url)).searchParams;
        const { fromOffsets, toOffsets } = JSON.parse(String(init?.body));
        const plan = await FakeMotis.prototype.plan.call(motis, query, fromOffsets, toOffsets);
        return Response.json(query.has("minTransferTime") ? { ...plan, itineraries: found } : plan);
      },
      undefined,
      check,
    );
    fake.plan = (...args) => real.plan(...args);
  }
  const valhalla = new FakeValhalla([
    ...[...Object.values(places), platform, home, origin],
    ...(o.stop ? [o.stop] : []),
  ]);
  if (o.steps) valhalla.stepsEverywhere = true;
  const kept: ChancesOf[] = [];
  const deps: PlanDeps = {
    motis: fake.asMotis(),
    valhalla,
    ...(o.rental ? { rental: o.rental } : {}),
    ...(o.rentalOpen ? { rentalOpen: o.rentalOpen } : {}),
    maxPrePostS: 900,
    maxDirectS: o.maxDirectS ?? 1800,
    now: () => new Date(T0 + now * 60_000),
    chances: { set: (_, of) => kept.push(of) },
  };
  const params = new URLSearchParams({ ...Object.fromEntries(query), ...o.query });
  const body = {
    query: params.toString(),
    rides: o.rides ?? rides,
    start: at(-10),
    said: o.said,
    told: o.told,
    known: o.known,
  };
  const trip = parseFollowed(JSON.stringify(body));
  if (!trip) throw new Error("not a trip");
  return { ...(await follow(deps, trip)), asked: motis.lastPlan, of: kept[0] };
}

const names = (it: MotisItinerary | undefined) =>
  it?.legs.map((l) => `${l.tripId ?? "walk"} ${l.from.name}-${l.to.name}`).join(", ");
const minutes = (offsets: PlanOffset[] | undefined) =>
  Object.fromEntries((offsets ?? []).map((o) => [o.stopId, o.duration / 60]));

describe("following a trip", () => {
  it("knows by the clock where one is", async () => {
    const where = async (now: number, ...vehicles: MotisLeg[]) => (await on(now, vehicles)).at;
    expect(await where(-5, one(), two())).toEqual({ ride: 0, aboard: false, since: T0 - 300_000 });
    expect(await where(40, one(), two())).toEqual({ ride: 0, aboard: true });
    expect(await where(65, one(), two())).toMatchObject({ ride: 1, aboard: false });
    // (late: still in it)
    expect(await where(65, one(8), two())).toEqual({ ride: 0, aboard: true });
    expect(await where(80, one(), two())).toEqual({ ride: 1, aboard: true });
    // (it left without them)
    expect(await where(80, one(12), two())).toMatchObject({ ride: 1, aboard: false });
    expect(await where(101, one(), two())).toBeUndefined();
  });

  it("says what doesn't work any more", async () => {
    expect((await on(40, [one(5), two()])).broken).toBeUndefined();
    expect((await on(40, [one(7), two()])).broken).toEqual({ ride: 1, why: "missed" });
    expect((await on(40, [one(7), two(3)])).broken).toBeUndefined();
    const cancelled = { ...two(), cancelled: true };
    expect((await on(40, [one(), cancelled])).broken).toEqual({ ride: 1, why: "cancelled" });
  });

  it("a time is live when that stop's is, not the train's first one", async () => {
    const late = one(5);
    const stops = [late.from, ...(late.intermediateStops ?? []), late.to];
    for (const stop of stops) stop.departureTimestampReason = stop.arrivalTimestampReason = "NO_RT_DATA"; // biome-ignore format: a row
    const live = async () => (await on(40, [late, two()])).rides?.map((r) => r.realTime);
    expect(await live()).toEqual([false, two().realTime]);
    (stops.find((s) => s.name === "C") as MotisPlace).arrivalTimestampReason = "PROPAGATED";
    expect(await live()).toEqual([true, two().realTime]);
  });

  it("a train stays as late as it was while there is no live data", async () => {
    const heard = await on(40, [one(7), two()]);
    expect([heard.since, heard.plan?.chancesId]).toEqual([undefined, expect.any(String)]);
    // (the publisher is down: the timetable's times)
    const gap = await on(45, [one(), two()], { known: heard.known });
    expect(gap.rides?.[0]).toMatchObject({
      endTime: at(67).replace("Z", ".000Z"),
      realTime: false,
    });
    expect(gap).toMatchObject({ broken: { ride: 1, why: "missed" }, since: at(40).replace("Z", ".000Z") }); // biome-ignore format: a row
    // (from where it is by then; and nobody can say how sure that is)
    expect(minutes(gap.asked?.from)).toEqual({ C: 24, Z: 54 });
    expect(gap.plan?.chancesId).toBeUndefined();
    // also for as long as that lasts, and they are in it until it is there
    const longer = await on(65, [one(), two()], { known: gap.known });
    expect(longer).toMatchObject({ at: { ride: 0, aboard: true }, since: gap.since });
    // what is live again counts
    const back = await on(50, [one(3), two()], { known: gap.known });
    expect([back.broken, back.since, back.rides?.[0]?.endTime]).toEqual([undefined, undefined, at(63)]); // biome-ignore format: a row
    // (and nothing of a train that nobody has said anything about)
    expect((await on(45, [one(), two()], { known: [{}, {}] })).since).toBeUndefined();
  });

  it("a train that was cancelled doesn't run again because the live data is gone", async () => {
    const known = (await on(40, [one(), { ...two(), cancelled: true }])).known;
    const gap = await on(45, [one(), two()], { known });
    expect(gap).toMatchObject({
      broken: { ride: 1, why: "cancelled" },
      since: at(40).replace("Z", ".000Z"),
    });
    expect((await on(46, [one(), two(2)], { known: gap.known })).broken).toBeUndefined();
    // nor does it stop again where it was said not to
    const past = one();
    (past.intermediateStops?.[1] as MotisPlace).cancelled = true;
    const skips = (await on(40, [past, two()])).known;
    expect((await on(45, [one(), two()], { known: skips })).broken).toEqual({ ride: 0, why: "skipped" }); // biome-ignore format: a row
  });

  it("doesn't offer the train that was cancelled as another way", async () => {
    const walk = (min: number) => ({ ...two(), tripId: undefined, mode: "WALK", startTime: at(min), endTime: at(min + 5) }) as unknown as MotisLeg; // biome-ignore format: a row
    const way = (ride: MotisLeg): MotisItinerary => ({
      ...{ startTime: ride.startTime, endTime: ride.endTime, duration: 0, transfers: 0 },
      legs: [ride, walk(130)],
    });
    const later = vehicle("5", [["C", 90], ["D", 120]]); // biome-ignore format: a row
    const found = [way(two()), way(later)];
    const ids = async (known: object[] | undefined) =>
      (await on(66, [one(), two()], { known, found })).plan?.itineraries.map((it) => it.legs[0]?.tripId); // biome-ignore format: a row
    const known = (await on(50, [one(), { ...two(), cancelled: true }])).known;
    expect(await ids(known)).toEqual(["5"]);
    expect(await ids(undefined)).toContain("2");
  });

  it("their trip stays the first where shared bikes of another way are closed", async () => {
    const walk = (min: number) => ({ ...two(), tripId: undefined, mode: "WALK", startTime: at(min), endTime: at(min + 5) }) as unknown as MotisLeg; // biome-ignore format: a row
    const way = (id: string, from: number, to: number): MotisItinerary => {
      const ride = vehicle(id, [["C", from], ["D", to]]); // biome-ignore format: a row
      const legs = [ride, walk(to)];
      return { startTime: at(from), endTime: at(to + 5), duration: (to + 5 - from) * 60, transfers: 0, legs }; // biome-ignore format: a row
    };
    // one leaves before theirs, one after the page of an hour that MOTIS has looked at
    const found = [way("closed", 72, 95), way("earlier", 67, 104), way("later", 140, 160)];
    const isOpen = (it: MotisItinerary) => it.legs[0]?.tripId !== "closed";
    const said = { ride: 1, aboard: false };
    const { own, plan, of } = await on(66, [one(), two()], { found, rentalOpen: isOpen, said });
    const ids = plan?.itineraries.map((it) => it.legs.find((l) => l.tripId)?.tripId);
    expect([own, ids?.[0]]).toEqual([true, "2"]);
    expect(ids).toEqual(expect.arrayContaining(["earlier", "later"]));
    // and what is asked about them is in their order
    expect(of?.own).toBe(true);
    expect(of?.trips.map((t) => t.leaves)).toEqual(
      plan?.itineraries.map((it) => Date.parse(it.startTime)),
    );
  });

  it("nobody misses a train because only its arrival is known to be late", async () => {
    const heard = (min: number) => ({ time: at(min), at: at(-10) });
    const times = async (known: object, train = one()) => {
      const leg = (await on(-5, [train, two()], { known: [known, {}] })).rides?.[0];
      return [leg?.startTime, leg?.endTime].map((t) => (Date.parse(t as string) - T0) / 60_000);
    };
    expect(await times({ arrival: heard(80) })).toEqual([0, 80]);
    expect(await times({ departure: heard(20), arrival: heard(80) })).toEqual([20, 80]);
    // (it makes up time, but can't be there before it has left)
    const live = one(12);
    for (const stop of [live.from, ...(live.intermediateStops ?? [])])
      stop.departureTimestampReason = stop.arrivalTimestampReason = "NO_RT_DATA";
    (live.intermediateStops?.[1] as MotisPlace).arrivalTimestampReason = "PROPAGATED";
    expect(await times({ departure: heard(20) }, live)).toEqual([20, 72]);
    expect(await times({ departure: heard(90) }, live)).toEqual([12, 72]);
  });

  it("plans from the stops the train still gets to", async () => {
    const start = { name: "START", lat: 0, lon: 0 };
    const three = vehicle("3", [["Z", 95], ["D", 110]]); // biome-ignore format: a row
    const toZ = { ...three, mode: "WALK", tripId: undefined, from: start, to: three.from };
    const toEnd = { ...toZ, from: three.to, to: { ...start, name: "END" } };
    const legs = [toZ, three, toEnd] as MotisLeg[];
    const found = { legs, startTime: at(40), endTime: at(115), duration: 75 * 60, transfers: 0 };
    const { asked, plan, of } = await on(40, [one(5), two()], { found: [found] });
    // (two minutes to change)
    expect(minutes(asked?.from)).toEqual({ C: 27, Z: 57 });
    expect(asked?.query.get("time")).toBe("2026-12-28T08:40:00.000Z");
    expect(plan?.itineraries.map(names)).toEqual([
      "1 A-C, walk C-C, 2 C-D, walk D-END",
      "1 A-Z, walk Z-Z, 3 Z-D, walk D-END",
    ]);
    expect(plan?.itineraries.map((it) => it.transfers)).toEqual([1, 1]);
    // the chances: they sit in the first one, and nothing starts where they got on
    expect(of?.time).toBe(T0 + 40 * 60_000);
    expect(of?.trips.map((t) => t.ask?.aboard)).toEqual([true, true]);
    expect(of?.trips.map((t) => t.ask?.rides.map((r) => r.tripId))).toEqual([
      ["1", "2"],
      ["1", "3"],
    ]);
    expect(minutes(of?.fromOffsets)).toEqual({ C: 27, Z: 57 });
  });

  it("leaves the time to change out of their train that it takes there", async () => {
    const start = { name: "START", lat: 0, lon: 0 };
    const way = (ride: MotisLeg): MotisItinerary => {
      const walk = { ...ride, mode: "WALK", tripId: undefined } as unknown as MotisLeg;
      const legs = [{ ...walk, from: start, to: ride.from }, ride, { ...walk, from: ride.to, to: { ...start, name: "END" } }]; // biome-ignore format: a row
      return { legs, startTime: at(40), endTime: ride.endTime, duration: 0, transfers: 0 };
    };
    const soon = way(vehicle("4", [["C", 68], ["D", 90]])); // biome-ignore format: a row
    const later = way(vehicle("5", [["C", 73], ["D", 95]])); // biome-ignore format: a row
    /** From the 1 to the 4 one needs 8 minutes. */
    const pairs: string[] = [];
    const check: ShortTransfers = (it) => {
      const [first, second] = it.legs.filter((l) => l.tripId);
      pairs.push(`${first?.tripId}-${second?.tripId}`);
      return second?.tripId === "4" ? 8 : 0;
    };
    const { asked, plan } = await on(40, [one(5), two()], {
      found: [soon],
      short: { check, found: [soon, later] },
    });
    expect(new Set(pairs)).toEqual(new Set(["1-4", "1-5"]));
    // (a later one may be hidden behind it: asked again, with that time at each stop)
    expect(minutes(asked?.from)).toEqual({ C: 33, Z: 63 });
    expect(plan?.itineraries.map(names)).toEqual([
      "1 A-C, walk C-C, 2 C-D, walk D-END",
      "1 A-C, walk C-C, 5 C-D, walk D-END",
    ]);
  });

  it("may be to stay in the train and walk", async () => {
    const far = vehicle("1", [["A", 0], ["C", 60], ["D", 85]]); // biome-ignore format: a row
    const { plan } = await on(40, [far, two()]);
    expect(plan?.itineraries.map(names)).toEqual([
      "1 A-C, walk C-C, 2 C-D, walk D-END",
      "1 A-D, walk D-END",
    ]);
    expect(plan?.itineraries[1]?.endTime).toBe("2026-12-28T09:31:00.000Z");
  });

  it("plans from the stop when one waits there, or has missed it", async () => {
    const waiting = await on(65, [one(), two()]);
    // (without the bike that one could have had at the start)
    expect(waiting.asked?.query.get("time")).toBe("2026-12-28T09:05:00.000Z");
    expect(minutes(waiting.asked?.from)).toEqual({ C: 0, C2: 1 });
    expect(names(waiting.plan?.itineraries[0])).toBe("2 C-D, walk D-END");
    const missed = await on(80, [one(), two()], { said: { ride: 1, aboard: false } });
    expect(missed.at).toMatchObject({ ride: 1, aboard: false });
    expect(missed.broken).toEqual({ ride: 1, why: "missed" });
    expect(minutes(missed.asked?.from)).toEqual({ C: 0, C2: 1 });
    // (what is left of the trip has gone without them)
    expect([waiting.own, missed.own]).toEqual([true, false]);
    expect(missed.plan?.itineraries).toEqual([]);
  });

  it("has nothing to say when the timetable is another one now", async () => {
    expect(await on(40, [one()])).toEqual({ asked: undefined, of: undefined });
  });

  it("a train that had another number before they got on is one of their trains", async () => {
    // (MOTIS marks each part of a vehicle's way that goes on from another one)
    const before = vehicle("0", [["Z", 10], ["C", 65]]); // biome-ignore format: a row
    const flagged = [before, { ...two(), interlineWithPreviousLeg: true }];
    const { of, own, plan } = await on(40, [one(), flagged]);
    expect([own, plan?.itineraries[0]?.transfers]).toEqual([true, 1]);
    expect(of?.trips[0]?.ask?.rides.map((r) => r.tripId)).toEqual(["1", "2"]);
  });

  describe("a train that goes on under another number", () => {
    const first = () => vehicle("1", [["A", 0], ["C", 60]]); // biome-ignore format: a row
    const second = (late = 0, from = 0) => vehicle("2", [["C", 63], ["D", 100], ["Z", 130]], late, from); // biome-ignore format: a row
    const stay = [{ ...rides[0], walk: 0 }, { ...rides[1], departure: at(63), stay: true }]; // biome-ignore format: a row
    const o = { rides: stay };

    it("is one ride: nobody changes, and staying in it is their trip", async () => {
      // (with the first number later there than the second one leaves, by the reports)
      const late = vehicle("1", [["A", 0], ["C", 60]], 5, 1); // biome-ignore format: a row
      const { of, broken, plan, own, ...found } = await on(40, [[late, second()]], o);
      expect([broken, own]).toEqual([undefined, true]);
      expect(found.rides?.map((r) => r.tripId)).toEqual(["1", "2"]);
      expect(plan?.itineraries.map(names)).toEqual(["1 A-D, walk D-END"]);
      expect(plan?.itineraries[0]?.transfers).toBe(0);
      expect(of?.trips.map((t) => t.ask?.rides)).toEqual([
        [{ tripId: "1", fromStopId: "A", departure: at(0), toStopId: "D", arrival: at(100) }],
      ]);
    });

    it("they sit in it while it stands where the number changes, and after", async () => {
      expect((await on(61, [[first(), second()]], o)).at).toEqual({ ride: 0, aboard: true });
      expect((await on(80, [[first(), second()]], o)).at).toEqual({ ride: 0, aboard: true });
    });

    it("still gets to where the number changes when it isn't to go on, also without live data", async () => {
      const ends = { ...second(), cancelled: true };
      const live = await on(40, [[first(), ends]], o);
      const gap = await on(45, [[first(), second()]], { ...o, known: live.known });
      expect(live.broken).toEqual({ ride: 0, why: "skipped" });
      expect(gap.broken).toEqual(live.broken);
      expect(minutes(live.asked?.from)).toEqual({ C: 22 });
      expect(minutes(gap.asked?.from)).toEqual({ C: 17 });
    });

    it("a change after it counts from the ride they get on", async () => {
      const on4 = { ...rides[1], tripId: "4", fromStopId: "D", departure: at(110), toStopId: "Z", arrival: at(140) }; // biome-ignore format: a row
      const next = vehicle("4", [["D", 110], ["Z", 140]]); // biome-ignore format: a row
      const three = { rides: [...stay, on4] };
      const { at: where } = await on(108, [[first(), second()], next], three);
      expect(where).toMatchObject({ ride: 2, aboard: false });
      const late = await on(61, [[first(), second(8)], next], three);
      expect(late.broken).toEqual({ ride: 2, why: "missed" });
      const told = await on(61, [[first(), second(6)], next], { ...three, told: { missed: 2 } });
      expect(told.broken).toEqual({ ride: 2, why: "missed" });
    });

    it("that runs only under the first number: they have to get off", async () => {
      const half = [first(), { ...second(), cancelled: true }];
      const { broken, own, rides: live, asked } = await on(40, [half], o);
      expect([broken, own]).toEqual([{ ride: 0, why: "skipped" }, false]);
      expect(live?.map((r) => r.cancelled)).toEqual([false, true]);
      expect(minutes(asked?.from)).toEqual({ C: 22 });
    });

    it("that is split there: the part with their stop", async () => {
      const other = vehicle("5", [["C", 63], ["Z", 90]]); // biome-ignore format: a row
      // (asked for the first number, MOTIS answers with one of the two)
      const { rides: live, plan } = await on(40, [[first(), other], [first(), second()]], o); // biome-ignore format: a row
      expect(live?.map((r) => r.tripId)).toEqual(["1", "2"]);
      // (and only once)
      expect(plan?.itineraries.map(names)).toEqual(["1 A-D, walk D-END"]);
      // the part with their stop doesn't run: they sit in the other one, and get off there
      const half = [first(), { ...second(), cancelled: true }];
      const { at: where, broken, asked } = await on(40, [[first(), other], half], o);
      expect({ where, broken }).toEqual({
        where: { ride: 0, aboard: true },
        broken: { ride: 0, why: "skipped" },
      });
      expect(minutes(asked?.from)).toEqual({ C: 22 });
    });
  });

  it("who sits in the train that they should have missed is at its stop only then", async () => {
    // the 1 is there at 71, and the 2 waits: by the clock they walk from the one to the other
    const { asked, at: where } = await on(72, [one(11), two(10)], { said: { ride: 0, aboard: true } }); // biome-ignore format: a row
    expect(where).toMatchObject({ ride: 1, aboard: false });
    expect(minutes(asked?.from)).toEqual({ C: 0, C2: 1 });
    const third = { ...rides[1], tripId: "3", fromStopId: "A", departure: at(110), arrival: at(130) }; // biome-ignore format: a row
    const three = vehicle("3", [["A", 110], ["D", 130]]); // biome-ignore format: a row
    const o = { rides: [...rides, third], said: { ride: 1, aboard: true } };
    // out of the 2 since 100, 5 minutes on foot to the 3
    expect(minutes((await on(103, [one(), two(), three], o)).asked?.from)).toEqual({ D: 0 });
    expect(minutes((await on(106, [one(), two(), three], o)).asked?.from)).toEqual({ A: 0 });
  });

  it("a train that is reported as cancelled runs for who says that they sit in it", async () => {
    const stopsNot = (p: MotisPlace) => ({ ...p, cancelled: true });
    const { from, to, intermediateStops = [], ...rest } = one();
    const gone = {
      ...{ ...rest, cancelled: true, from: stopsNot(from), to: stopsNot(to) },
      intermediateStops: intermediateStops.map(stopsNot),
    };
    expect((await on(10, [gone, two()])).broken).toEqual({ ride: 0, why: "cancelled" });
    const said = { ride: 0, aboard: true };
    const { at: where, broken, own, asked } = await on(10, [gone, two()], { said });
    expect({ where, broken, own }).toEqual({ where: { ride: 0, aboard: true }, own: true });
    expect(minutes(asked?.from)).toEqual({ B: 22, C: 52, Z: 82 });
  });

  it("suggests another way only when it is clearly better", async () => {
    const top = async (own: number | undefined, other: number, deadline?: number, late = 0) => {
      const o = deadline === undefined ? {} : { query: { arriveBy: "true", time: at(deadline) } };
      const { of } = await on(40, [vehicle("1", [["A", 0], ["C", 60], ["D", 85]], late), two()], o); // biome-ignore format: a row
      const trips = await askForChances(of as ChancesOf, T0, async () =>
        [own, other].map((min) => ({
          arrivals: min === undefined ? [] : [{ time: at(min), chance: 1 }],
          never: 0,
          guessed: false,
        })),
      );
      return trips?.findIndex((t) => t.recommended);
    };
    // (the other one has a change less, which counts too)
    expect(await top(105, 108)).toBe(0);
    expect(await top(105, 85)).toBe(1);
    // nobody knows whether it is better than theirs
    expect(await top(undefined, 200)).toBe(0);
    // to be there by a time: as long as it is sure enough
    expect(await top(105, 85, 110)).toBe(0);
    expect(await top(115, 85, 110)).toBe(1);
    // the change to their next train won't work: another way, though that train may be late as well
    expect(await top(105, 108, undefined, 30)).toBe(1);
    expect(await top(105, 108, 110, 30)).toBe(1);
  });

  it("names their stop, also when a bus is at two in the same minute", async () => {
    const bus = vehicle("1", [["A", 0], ["B", 0], ["C", 10], ["Z", 10], ["D", 20]]); // biome-ignore format: a row
    const ask = { ...rides[0], fromStopId: "B", toStopId: "C", arrival: at(10), walk: 0 };
    const leg = async (o = {}) => (await on(5, [bus], { rides: [{ ...ask, ...o }] })).rides?.[0];
    expect(names({ legs: [await leg()] } as MotisItinerary)).toBe("1 B-C");
    // (at another platform of their station now)
    (bus.intermediateStops?.[1] as MotisPlace).parentId = "station C";
    const moved = { toStopId: "C9", toParentId: "station C" };
    expect((await leg(moved))?.to.name).toBe("C");
  });

  it("who sits in a train that leaves out their stop goes on from there", async () => {
    const past = one();
    (past.intermediateStops?.[1] as MotisPlace).cancelled = true;
    const skipped = { ride: 0, why: "skipped" };
    // (they stay in it, also when it should have been there)
    for (const now of [40, 65]) {
      const { at: where, broken, own, asked } = await on(now, [past, two()]);
      expect({ where, broken, own }).toEqual({
        ...{ where: { ride: 0, aboard: true }, broken: skipped, own: false },
      });
      expect(minutes(asked?.from)).toEqual(now === 40 ? { Z: 52 } : { Z: 27 });
    }
    // still at home: from there
    const before = await on(-5, [past, two()]);
    expect(before).toMatchObject({ at: { ride: 0, aboard: false }, broken: skipped, own: false });
    expect(minutes(before.asked?.from).A).toBeGreaterThan(5);
  });

  it("who got off where a train ends before their stop goes on from there", async () => {
    const past = vehicle("1", [["A", 0], ["B", 30], ["C", 60], ["D", 100]]); // biome-ignore format: a row
    past.to.cancelled = true;
    const toD = [{ ...rides[0], toStopId: "D", arrival: at(100), walk: 300 }];
    const skipped = { ride: 0, why: "skipped" };
    const of = async (now: number) => await on(now, [past], { rides: toD });
    expect(await of(58)).toMatchObject({ at: { ride: 0, aboard: true }, broken: skipped });
    for (const now of [60, 61, 70]) {
      const { at: where, broken, own, asked } = await of(now);
      expect({ where, broken, own }).toEqual({
        ...{ where: { ride: 0, aboard: false, since: T0 + 60 * 60_000 }, broken: skipped },
        own: false,
      });
      expect(minutes(asked?.from)).toMatchObject({ C: 0 });
      expect(asked?.query.get("time")).toBe(at(now).replace("Z", ".000Z"));
    }
  });

  it("who is stranded near the destination can also walk", async () => {
    // (20 minutes on foot from C, where the train ends before their stop)
    let near = offset(places.C as typeof A, 0, 1440);
    let stop = offset(places.C as typeof A, 0, 1320);
    const past = vehicle("1", [["A", 0], ["C", 60], ["D", 100]]); // biome-ignore format: a row
    past.to.cancelled = true;
    const toD = [{ ...rides[0], toStopId: "D", arrival: at(100), walk: 300 }];
    const bus = (min: number): MotisItinerary => {
      const leg = vehicle("bus", [["C", 62], ["N", min]]); // biome-ignore format: a row
      Object.assign(leg.to, stop);
      const { startTime, endTime } = leg;
      return { ...{ startTime, endTime, legs: [leg] }, duration: (min - 62) * 60, transfers: 0 };
    };
    const plan = async (now: number, sooner?: number, maxDirectTime = "1200") => {
      const query = { toPlace: `${near.lat},${near.lon}`, maxDirectTime };
      const found = sooner === undefined ? [] : [bus(sooner)];
      const { plan } = await on(now, [past], { rides: toD, query, found, stop, maxDirectS: 7200 });
      return [plan?.itineraries.map(names), plan?.direct.map(names), !!plan?.chancesId];
    };
    const onFoot = ["walk START-END"];
    expect(await plan(60)).toEqual([[], onFoot, false]);
    // (both, and the same ones a few minutes later: which is sooner changes while they walk)
    for (const now of [60, 61])
      for (const bus of [70, 76, 110])
        expect(await plan(now, bus)).toEqual([["bus C-N"], onFoot, true]);
    // up to half an hour, whatever the plan was asked with (20 minutes with shared bikes)
    expect(await plan(60, undefined, "600")).toEqual([[], onFoot, false]);
    // (production walks for up to two hours, as a plan's walk to compare with)
    near = offset(places.C as typeof A, 0, 2880);
    stop = offset(near, 0, -120);
    expect(await plan(60, 190)).toEqual([["bus C-N"], [], true]);
    // (who still sits in it gets off first)
    expect((await plan(50))[1]).toEqual([]);
  });

  it("before it starts, no way that leaves earlier than they wanted to", async () => {
    expect((await on(-120, [one(), two()])).asked?.query.get("time")).toBe(at(-10).replace("Z", ".000Z")); // biome-ignore format: a row
    expect((await on(-5, [one(), two()])).asked?.query.get("time")).toBe(at(-5).replace("Z", ".000Z")); // biome-ignore format: a row
  });

  it("believes who says that they are in a train they should have missed", async () => {
    const late = [one(7), two()];
    expect(await on(80, late)).toMatchObject({ at: { ride: 1, aboard: false }, own: false });
    const caught = await on(80, late, { said: { ride: 1, aboard: true } });
    expect(caught.broken).toBeUndefined();
    expect(caught).toMatchObject({ at: { ride: 1, aboard: true }, own: true });
    // and once they are out of it, the clock knows again
    const out = await on(65, [one(), two()], { said: { ride: 0, aboard: true } });
    expect(out.at).toMatchObject({ ride: 1, aboard: false });
  });

  it("who missed the first one is at its stop, on foot", async () => {
    const said = { ride: 0, aboard: false };
    const { asked, broken } = await on(3, [one(), two()], { said });
    expect(broken).toEqual({ ride: 0, why: "missed" });
    expect(minutes(asked?.from)).toEqual({ A: 0 });
    // one that is only late isn't missed
    const waiting = await on(
      3,
      [
        vehicle(
          "1",
          [
            ["A", 0],
            ["C", 60],
          ],
          5,
        ),
        two(),
      ],
      { said },
    );
    expect(waiting).toMatchObject({ at: { ride: 0, aboard: false }, own: true });
    expect(minutes(waiting.asked?.from)).toEqual({ A: 0 });
  });

  it("what they were told stays for a minute more or less", async () => {
    const why = async (late: number, told?: object) =>
      (await on(40, [one(late), two()], { told })).broken?.why;
    expect([await why(7), await why(6)]).toEqual(["missed", undefined]);
    expect([await why(6, { missed: 1 }), await why(3, { missed: 1 })]).toEqual(["missed", undefined]); // biome-ignore format: a row
    const far = vehicle("1", [
      ["A", 0],
      ["C", 60],
      ["D", 85],
    ]);
    const suggested = async (own: number, better: boolean) => {
      const { of } = await on(40, [far, two()], { told: { better } });
      const sure = (min: number) => ({ arrivals: [{ time: at(min), chance: 1 }], never: 0, guessed: false }); // biome-ignore format: a row
      const found = await askForChances(of as ChancesOf, T0, async () => [sure(own), sure(91)]);
      return found?.[1]?.recommended === true;
    };
    const { of } = await on(40, [far, two()]);
    const own = 91 + 4 - (of as ChancesOf).worth;
    expect([await suggested(own, false), await suggested(own, true)]).toEqual([false, true]);
  });

  it("too late on every way: the soonest", async () => {
    const o = { query: { arriveBy: "true", time: at(70) } };
    const { of } = await on(40, [vehicle("1", [["A", 0], ["C", 60], ["D", 85]]), two()], o); // biome-ignore format: a row
    const top = async (...mins: number[]) =>
      (
        await askForChances(
          of as ChancesOf,
          T0,
          async () =>
          mins.map((min) => ({ arrivals: [{ time: at(min), chance: 1 }], never: 0, guessed: false })), // biome-ignore format: a row
        )
      )?.findIndex((t) => t.recommended);
    expect([await top(105, 91), await top(91, 200)]).toEqual([1, 0]);
  });

  it("changes to any platform of a station, with time to get there", async () => {
    const train = one();
    for (const stop of [...(train.intermediateStops ?? []), train.to])
      stop.parentId = `station ${stop.name}`;
    const three = vehicle("3", [["C2", 65], ["D", 80]]); // biome-ignore format: a row
    Object.assign(three.from, platform, { parentId: "station C" });
    const [start, end] = ["START", "END"].map((name) => ({ name, lat: 0, lon: 0 }));
    const walk = { ...three, mode: "WALK", tripId: undefined };
    const legs = [{ ...walk, from: start, to: three.from }, three, { ...walk, from: three.to, to: end }] as MotisLeg[]; // biome-ignore format: a row
    const found = { legs, startTime: at(40), endTime: at(85), duration: 45 * 60, transfers: 0 };
    const { asked, plan } = await on(40, [train, two()], { found: [found] });
    expect(minutes(asked?.from)).toEqual({ C: 22, "station C": 22, Z: 52, "station Z": 52 });
    expect(names(plan?.itineraries[1])).toBe("1 A-C, walk C-C2, 3 C2-D, walk D-END");
    expect(plan?.itineraries[1]?.legs[1]).toMatchObject({ duration: 120, startTime: "2026-12-28T09:00:00.000Z" }); // biome-ignore format: a row
  });

  it("staying in the train ends with a walk that they can do", async () => {
    const far = vehicle("1", [["A", 0], ["C", 60], ["D", 85]]); // biome-ignore format: a row
    const wheelchair = { query: { pedestrianProfile: "WHEELCHAIR" }, steps: true };
    expect((await on(40, [far, two()])).plan?.itineraries).toHaveLength(2);
    // (what is left of their own trip stays)
    const { plan: stepFree } = await on(40, [far, two()], wheelchair);
    expect(stepFree?.itineraries.map(names)).toEqual(["1 A-C, walk C-C, 2 C-D, walk D-END"]);
    // (a shared bike from Z isn't a walk of five minutes)
    const dest = { offsets: [{ stopId: "Z", duration: 300, mode: "BIKE" as const }], legsFor: () => undefined }; // biome-ignore format: a row
    const rental = { plan: async () => ({ dest, direct: [] }) } as unknown as PlanDeps["rental"];
    const bike = { rental, query: { postTransitModes: "WALK,RENTAL" } };
    const { plan, asked } = await on(40, [one(), two()], bike);
    expect(minutes(asked?.to).Z).toBe(5);
    expect(plan?.itineraries).toHaveLength(1);
  });

  it("knows a train under each of its numbers", () => {
    const parts = [vehicle("1", [["A", 0], ["B", 20], ["C", 60]]), vehicle("2", [["C", 65], ["D", 100]])]; // biome-ignore format: a row
    const whole = joined(parts, "2");
    expect(whole).toMatchObject({ tripId: "2", numbers: ["1", "2"], endTime: at(100) });
    expect([whole?.from, ...(whole?.intermediateStops ?? []), whole?.to].map((p) => p?.name)).toEqual(["A", "B", "C", "D"]); // biome-ignore format: a row
    expect(whole?.intermediateStops?.[1]).toMatchObject({ arrival: at(60), departure: at(65) });
    expect(joined([], "1")).toBeUndefined();
  });

  it("takes only whole trips", () => {
    const body = { query: query.toString(), rides, start: at(-10) };
    expect(parseFollowed(JSON.stringify(body))?.rides).toHaveLength(2);
    for (const bad of [
      { ...body, rides: [] },
      { ...body, rides: [{ ...rides[0], departure: "soon" }] },
      { ...body, rides: Array(13).fill(rides[0]) },
      { ...body, query: "toPlace=1,2" },
      { ...body, start: undefined },
      null,
    ])
      expect(parseFollowed(JSON.stringify(bad))).toBeUndefined();
    expect(parseFollowed("{")).toBeUndefined();
    const heard = { time: at(5), at: at(1) };
    const known = (it: unknown) => parseFollowed(JSON.stringify({ ...body, known: it }))?.known;
    expect(known([{ departure: heard, arrival: { time: "soon" }, x: 1 }, null])).toEqual([{ departure: heard }, {}]); // biome-ignore format: a row
    expect(known([{ departure: heard }])).toBeUndefined();
    const huge = { ...heard, time: new Date(8.64e15).toISOString() };
    expect(known([{ departure: huge }, null])).toEqual([{}, {}]);
  });
});
