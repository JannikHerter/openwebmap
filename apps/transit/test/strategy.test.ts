import { describe, expect, it } from "vitest";
import type { ArrivalChances, MotisItinerary, MotisLeg, StrategyQuestion } from "../src/motis.ts";
import { askForChances, chancesOf } from "../src/strategy/chances.ts";
import { delaysForMotis } from "../src/strategy/delays.ts";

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

/** There after that many minutes, with their chances. */
const there = (chances: Record<number, number>, guessed = false): ArrivalChances => {
  const arrivals = Object.entries(chances).map(([min, chance]) => ({ time: at(+min), chance }));
  return { arrivals, never: 1 - arrivals.reduce((sum, a) => sum + a.chance, 0), guessed };
};

async function run(
  trips: MotisItinerary[],
  answer: ArrivalChances[] | undefined,
  o: { deadline?: number; now?: number } = {},
) {
  const asked: Array<StrategyQuestion & { time: string | null }> = [];
  const of = chancesOf(trips, {
    query: new URLSearchParams(),
    fromOffsets: [],
    toOffsets: [],
    deadline: o.deadline === undefined ? undefined : T0 + o.deadline * 60_000,
  });
  const out =
    of &&
    (await askForChances(of, T0 + (o.now ?? -60) * 60_000, async (query, question) => {
      asked.push({ ...question, time: query.get("time") });
      return answer;
    }));
  const chances = (out ?? []).map((it) => it.chances);
  return { of, out, asked, chances, top: (out ?? []).findIndex((it) => it.recommended) };
}

describe("the delays for MOTIS", () => {
  it("say where they were measured, and have a curve for each case", () => {
    const { regions, late, ahead, trouble } = delaysForMotis() as {
      late: number[];
      ahead: number[];
      trouble: number[];
      regions: Array<{
        lat: number;
        lon: number;
        step: number;
        columns: number;
        cells: string;
        kinds: Array<{ kind: string; curves: number[][]; trouble: Array<{ curves: number[][] }> }>;
      }>;
    };
    const measured = (lat: number, lon: number) =>
      regions.map((r) => {
        const [row, column] = [
          Math.floor((lat - r.lat) / r.step),
          Math.floor((lon - r.lon) / r.step),
        ];
        return column >= 0 && column < r.columns && r.cells[row * r.columns + column] === "1";
      });
    // Zurich, Berlin, Sylt, Paris (and the order of the countries)
    expect(measured(47.38, 8.54)).toEqual([true, false]);
    expect(measured(52.52, 13.37)).toEqual([false, true]);
    expect(measured(54.91, 8.31)).toEqual([false, true]);
    expect(measured(48.86, 2.35)).toEqual([false, false]);
    const cases = (late.length + 2) * (ahead.length + 1) * 2;
    for (const { kinds } of regions)
      for (const { curves, trouble: after } of kinds) {
        expect(curves).toHaveLength(cases);
        // after one that was little late, very late, and didn't run
        expect(after).toHaveLength(trouble.length + 2);
        for (const x of after) expect(x.curves).toHaveLength((ahead.length + 1) * 2);
      }
    expect(regions[1]?.kinds.map((k) => k.kind)).toContain("REGIONAL_FAST");
  });
});

describe("chances", () => {
  const tight = { ...trip(["1", "A", 0, "X", 60], ["2", "X", 66, "B", 120]), recommended: true };
  const direct = trip(["4", "A", 0, "B", 130]);

  it("are when one is there in half of the cases, and in 95 of 100, on 3 of which something unforeseen happens", async () => {
    const { chances } = await run(
      [tight, direct],
      [
        there({ 120: 0.3, 125: 0.2154, 180: 0.4646, 240: 0.02 }),
        there({ 131: 0.6, 150: 0.37 }, true),
      ],
    );
    // (0.98 is 95 of 100; they come rounded)
    expect(chances).toEqual([
      { likely: at(125), sure: at(180) },
      { likely: at(131), guessed: true },
    ]);
  });

  it("are asked for with the timetable's times, also of a late train", async () => {
    const late = trip(["1", "A", 0, "X", 60, 15], ["2", "X", 66, "B", 120, 20]);
    late.legs.push({ ...late.legs[1], mode: "BIKE", duration: 240 } as MotisLeg);
    const { asked } = await run([late, direct], undefined, { now: 30 });
    expect(asked).toHaveLength(1);
    // the trips begin before now: as of when they do
    expect([asked[0]?.time, asked[0]?.now].map((t) => minute(t ?? ""))).toEqual([0, 0]);
    // two hours after the last one
    expect(minute(asked[0]?.until)).toBe(130 + 120);
    const ride = (tripId: string, from: string, dep: number, to: string, arr: number) => ({
      tripId,
      fromStopId: from,
      departure: at(dep),
      toStopId: to,
      arrival: at(arr),
    });
    expect(asked[0]?.trips).toEqual([
      { rides: [ride("1", "A", 0, "X", 60), ride("2", "X", 66, "B", 120)], egress: 240 },
      { rides: [ride("4", "A", 0, "B", 130)], egress: 0 },
    ]);
  });

  it("know that one stays in a train that goes on under another number", async () => {
    const on = trip(["1", "A", 0, "X", 60], ["1b", "X", 62, "B", 120]);
    on.legs = on.legs.filter((l) => l.tripId);
    Object.assign(on.legs[1] ?? {}, { interlineWithPreviousLeg: true });
    const { asked } = await run([on], undefined);
    expect(asked[0]?.trips[0]?.rides).toEqual([
      { tripId: "1", fromStopId: "A", departure: at(0), toStopId: "B", arrival: at(120) },
    ]);
  });

  it("know the trips' own walks where the plan's don't go that far", () => {
    const far = structuredClone(direct);
    const walk = { ...far.legs[0], mode: "WALK", tripId: undefined } as MotisLeg;
    far.legs = [{ ...walk, duration: 2400 }, ...far.legs, { ...walk, duration: 100 }];
    const offset = (stopId: string, duration: number) => {
      return { stopId, duration, mode: "WALK" as const };
    };
    const of = chancesOf([far], {
      query: new URLSearchParams(),
      fromOffsets: [offset("near", 300)],
      toOffsets: [offset("B", 90)],
    });
    expect(of?.fromOffsets).toEqual([offset("near", 300), offset("A", 2400)]);
    expect(of?.toOffsets).toEqual([offset("B", 90)]);
  });

  it("look until the first trains of the morning when the last ones may be missed", async () => {
    // by the clock in Berlin: there at 21:10 UTC, 22:10; until 0:10 is not enough
    const night = trip(["9", "A", 700, "B", 790]);
    for (const leg of night.legs) leg.to.tz = "Europe/Berlin";
    const { asked } = await run([night], undefined);
    expect(asked[0]?.until).toBe("2026-12-29T07:00:00.000Z");
  });

  it("aren't asked for trips that arrive much later than the first one", async () => {
    const evening = trip(["5", "A", 300, "B", 420]);
    const { asked, out } = await run([evening, tight], [there({ 120: 1 })]);
    expect(asked[0]?.trips.map((t) => t.rides[0]?.tripId)).toEqual(["1"]);
    expect(out).toEqual([{}, { chances: { likely: at(120), sure: at(120) }, recommended: true }]);
  });

  it("suggest the train without a change when the change is what goes wrong", async () => {
    const often = there({ 120: 0.4, 240: 0.6 });
    expect((await run([tight, direct], [often, there({ 135: 1 })])).top).toBe(1);
    expect((await run([tight, direct], [there({ 121: 1 }), there({ 135: 1 })])).top).toBe(0);
    // not to be there at all is worse than an hour's delay
    const lost = there({ 120: 0.7 });
    expect((await run([tight, direct], [lost, there({ 135: 1 })])).top).toBe(1);
  });

  it("leave in time to be there by a time in 95 of 100 cases", async () => {
    const early = trip(["6", "A", -60, "B", 70]);
    const earlier = trip(["7", "A", -90, "B", 40]);
    const answer = [
      there({ 120: 0.93, 200: 0.07 }),
      there({ 75: 0.985, 300: 0.015 }),
      there({ 41: 1 }),
    ];
    const { chances, top } = await run([tight, early, earlier], answer, { deadline: 175 });
    expect(chances.map((c) => c?.inTime)).toEqual([0.9, 0.95, 0.97]);
    expect(top).toBe(1);
    // or as surely as can be
    const none = await run([tight, early], answer.slice(0, 2), { deadline: 60 });
    expect(none.chances.map((c) => c?.inTime)).toEqual([0, 0]);
  });

  it("suggest nothing on a page without a suggestion", async () => {
    const { recommended: _, ...plain } = tight;
    expect((await run([plain], [there({ 120: 1 })])).top).toBe(-1);
  });

  it("aren't there for what MOTIS can't say", async () => {
    expect((await run([tight, direct], undefined)).out).toBeUndefined();
    const nothing = { arrivals: [], never: 1, guessed: false };
    expect((await run([tight, direct], [nothing, nothing])).out).toEqual([{}, {}]);
    // and only walks aren't a question
    const walk = { ...direct, legs: direct.legs.map((l) => ({ ...l, tripId: undefined })) };
    expect((await run([walk], [])).of).toBeUndefined();
  });
});
