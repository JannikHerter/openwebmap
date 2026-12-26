import { describe, expect, it } from "vitest";
import type { MotisItinerary, MotisLeg, MotisPlace, PlanOffset } from "../src/motis.ts";
import type { PlanDeps } from "../src/plan.ts";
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
  fromPlace: `${A.lat},${A.lon}`,
  toPlace: `${home.lat},${home.lon}`,
  time: at(-10),
  preTransitModes: "WALK,RENTAL",
  postTransitModes: "WALK",
  directModes: "WALK",
  chances: "true",
});

async function on(
  now: number,
  vehicles: MotisLeg[],
  o: {
    said?: object;
    found?: MotisItinerary[];
    query?: Record<string, string>;
    rides?: object[];
  } = {},
) {
  const motis = new FakeMotis(
    [...Object.entries(places), ["C2", platform] as const].map(([name, p]) => ({
      stopId: name,
      name,
      ...p,
      modes: ["RAIL"],
    })),
    () => ({ direct: [], itineraries: o.found ?? [] }),
  );
  const fake = Object.assign(motis, {
    vehicle: async (id: string) => vehicles.find((v) => v.tripId === id),
  });
  const kept: ChancesOf[] = [];
  const deps: PlanDeps = {
    motis: fake.asMotis(),
    valhalla: new FakeValhalla([...Object.values(places), platform, home]),
    maxPrePostS: 900,
    maxDirectS: 1800,
    now: () => new Date(T0 + now * 60_000),
    chances: { set: (_, of) => kept.push(of) },
  };
  const params = new URLSearchParams({ ...Object.fromEntries(query), ...o.query });
  const body = { query: params.toString(), rides: o.rides ?? rides, said: o.said };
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
      "1 A-Z, 3 Z-D, walk D-END",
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

  it("stays in a train that goes on under another number", async () => {
    const [first, on2] = [vehicle("1", [["A", 0], ["C", 60]]), vehicle("2", [["C", 60], ["D", 100]])]; // biome-ignore format: a row
    const stay = [{ ...rides[0], walk: 0 }, { ...rides[1], departure: at(60), stay: true }]; // biome-ignore format: a row
    const { of, broken } = await on(40, [first, on2], { rides: stay });
    expect(broken).toBeUndefined();
    expect(of?.trips[0]?.ask?.rides).toEqual([
      { tripId: "1", fromStopId: "A", departure: at(0), toStopId: "D", arrival: at(100) },
    ]);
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
    expect(await top(undefined, 200)).toBe(1);
    // to be there by a time: as long as it is sure enough
    expect(await top(105, 85, 110)).toBe(0);
    expect(await top(115, 85, 110)).toBe(1);
    // the change to their next train won't work: another way, though that train may be late as well
    expect(await top(105, 108, undefined, 30)).toBe(1);
    expect(await top(105, 108, 110, 30)).toBe(1);
  });

  it("takes only whole trips", () => {
    const body = { query: query.toString(), rides };
    expect(parseFollowed(JSON.stringify(body))?.rides).toHaveLength(2);
    for (const bad of [
      { ...body, rides: [] },
      { ...body, rides: [{ ...rides[0], departure: "soon" }] },
      { ...body, rides: Array(13).fill(rides[0]) },
      { ...body, query: "toPlace=1,2" },
      null,
    ])
      expect(parseFollowed(JSON.stringify(bad))).toBeUndefined();
    expect(parseFollowed("{")).toBeUndefined();
  });
});
