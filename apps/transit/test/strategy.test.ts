import { describe, expect, it } from "vitest";
import type { Departure, MotisItinerary, MotisLeg } from "../src/motis.ts";
import { type Chances, withChances } from "../src/strategy/chances.ts";
import type { Kind } from "../src/strategy/delays.ts";
import type { Network } from "../src/strategy/network.ts";
import { Weighed } from "../src/strategy/weigh.ts";
import cases from "./fixtures/strategy-cases.json" with { type: "json" };

/** The random timetables of apps/transit/replay/src/tests.rs (`cases_for_the_port`): from stop 2 to 3. */
function networkOf(c: (typeof cases)[number]): Network {
  const kinds: Kind[] = ["long", "fast", "suburban"];
  const change = (stop: number): [string, number] => [String(stop), 120];
  const walks = new Map(Array.from({ length: 7 }, (_, s) => [String(s), new Map([change(s)])]));
  for (const [a, b, s] of [[0, 1, 180] as const, [1, 4, 240] as const]) {
    walks.get(String(a))?.set(String(b), s);
    walks.get(String(b))?.set(String(a), s);
  }
  const vehicles = c.trips.map(({ kind, calls }, i) => ({
    id: String(i),
    kind: kinds[kind] ?? "bus",
    starts: calls[0]?.[2] ?? 0,
    live: false,
    calls: calls.map(([stop, arr = 0, dep = 0]) => {
      return { stop: String(stop), planned: { arr, dep }, arr, dep, getsOn: true, getsOff: true };
    }),
  }));
  return {
    vehicles: new Map(vehicles.map((v) => [v.id, v])),
    walks,
    egress: new Map([["3", 0]]),
  };
}

describe("the port of the replay's search", () => {
  it("finds the same arrival on random timetables", () => {
    const NOW = 21_540;
    const wrong = cases.map((c) => {
      const got = new Weighed(networkOf(c), NOW, c.lost).arrivalFrom("2", NOW - 120);
      const off = (chance: number, want = 0) => Math.abs((got.by(chance) ?? c.lost) - want);
      return {
        mean: Math.abs(got.mean - c.mean),
        half: off(0.5, c.by[0]),
        most: off(0.95, c.by[1]),
      };
    });
    expect(cases.length).toBe(40);
    // seconds; the curves are kept on fewer points here, which decides a change that just works out
    expect(wrong.filter((w) => w.mean > 10).length).toBeLessThanOrEqual(1);
    expect(Math.max(...wrong.map((w) => w.mean))).toBeLessThan(150);
    // (the replay names the end of its two minutes)
    expect(Math.max(...wrong.flatMap((w) => [w.half, w.most]))).toBeLessThan(180);
  });
});

const T0 = Date.parse("2026-12-28T08:00:00Z");
/** Minutes after 8:00. */
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace(".000Z", "Z");
const minute = (iso: string | undefined) => (Date.parse(iso ?? "") - T0) / 60_000;
type Ride = [train: string, from: string, dep: number, to: string, arr: number, late?: number];

/** By long-distance trains in Germany, 3 minutes from platform to platform. */
function trip(...rides: Ride[]): MotisItinerary {
  const legs = rides.flatMap(([tripId, from, dep, to, arr, late = 0], i): MotisLeg[] => {
    const place = (name: string) => ({ name, stopId: name, lat: 50.1, lon: 8.66 });
    const [startTime, endTime] = [at(dep + late), at(arr + late)];
    const train: MotisLeg = {
      mode: "HIGHSPEED_RAIL",
      tripId,
      from: { ...place(from), departure: startTime, scheduledDeparture: at(dep) },
      to: { ...place(to), arrival: endTime, scheduledArrival: at(arr) },
      duration: (arr - dep) * 60,
      startTime,
      endTime,
      scheduledStartTime: at(dep),
      scheduledEndTime: at(arr),
      realTime: late > 0,
      legGeometry: { points: "", precision: 6, length: 0 },
    };
    return i ? [{ ...train, mode: "WALK", duration: 180, tripId: undefined }, train] : [train];
  });
  const [start, end] = [rides[0]?.[2] ?? 0, rides.at(-1)?.[4] ?? 0];
  return {
    legs,
    startTime: at(start),
    endTime: at(end),
    duration: (end - start) * 60,
    transfers: rides.length - 1,
  };
}

async function run(
  trips: MotisItinerary[],
  o: { on?: MotisItinerary[]; deadline?: number; now?: number; fails?: boolean } = {},
) {
  const asked: Departure[] = [];
  const out = await withChances(trips, {
    query: new URLSearchParams(),
    signal: new AbortController().signal,
    now: T0 + (o.now ?? -60) * 60_000,
    deadline: o.deadline === undefined ? undefined : T0 + o.deadline * 60_000,
    // the trips that leave after that, as MOTIS would
    search: async (_, departures) => {
      asked.push(...departures);
      return departures.map((d) =>
        o.fails ? undefined : (o.on ?? []).filter((it) => minute(it.startTime) >= minute(d.time)),
      );
    },
  });
  const chances = out.map((it) => it.chances as Chances | undefined);
  return { out, asked, chances, top: out.findIndex((it) => it.recommended) };
}

describe("chances", () => {
  const tight = { ...trip(["1", "A", 0, "X", 60], ["2", "X", 66, "B", 120]), recommended: true };
  const roomy = trip(["1", "A", 0, "X", 60], ["3", "X", 90, "B", 144]);
  const direct = trip(["4", "A", 0, "B", 130]);
  const nextDay = trip(["5", "X", 66 + 600, "B", 120 + 600]);
  // (some first trains don't run)
  const later = [20, 60, 100].map((dep) => trip([`later ${dep}`, "A", dep, "B", dep + 130]));

  it("counts a missed change with what is left then", async () => {
    const again = trip(["7", "A", 30, "B", 160]);
    const others = [90, 120, 150].map((dep) => trip([`from ${dep}`, "X", dep, "B", dep + 54]));
    const soon = await run([tight], { on: [again, ...others, nextDay] });
    const late = await run([tight], { on: [again, nextDay] });
    // the train before is late in most cases, but rarely by half an hour
    expect(minute(soon.chances[0]?.likely)).toBeLessThan(135);
    expect(minute(soon.chances[0]?.sure)).toBeGreaterThan(150);
    expect(minute(soon.chances[0]?.sure)).toBeLessThan(200);
    // with nothing until the evening nobody can promise more than that
    expect(minute(late.chances[0]?.sure ?? at(720))).toBeGreaterThan(700);
  });

  it("looks from each change as of a quarter of an hour before one gets there, and after it", async () => {
    const { asked } = await run([tight]);
    expect(asked.map((d) => minute(d.time))).toEqual([1, 67, 45]);
  });

  it("suggests the train without a change when the change is what goes wrong", async () => {
    expect((await run([tight, direct], { on: [nextDay] })).top).toBe(1);
  });

  it("leaves in time to be there by a time in 95 of 100 cases", async () => {
    const early = trip(["6", "A", -60, "B", 70]);
    const o = { on: [...later, roomy, nextDay], deadline: 175 };
    const { chances, top } = await run([tight, early], o);
    expect(chances[0]?.inTime).toBeLessThan(0.95);
    expect(chances[1]?.inTime).toBeGreaterThanOrEqual(0.95);
    expect(top).toBe(1);
  });

  it("knows a late train that is still caught", async () => {
    const o = { on: [nextDay], now: 50 };
    const onTime = await run([tight], o);
    const both = trip(["1", "A", 0, "X", 60, 15], ["2", "X", 66, "B", 120, 20]);
    const late = await run([both], o);
    expect(minute(late.chances[0]?.likely)).toBeGreaterThan(134);
    expect(minute(late.chances[0]?.likely)).toBeLessThan(170);
    expect(minute(onTime.chances[0]?.likely)).toBeLessThan(135);
  });

  it("says nothing when it couldn't look", async () => {
    const { out } = await run([tight], { fails: true });
    expect(out).toEqual([tight]);
  });
});
