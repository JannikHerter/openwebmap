import { describe, expect, it } from "vitest";
import replay from "../../android/app/src/test/resources/fixtures/transit/updates.json" with {
  type: "json",
};
import plan from "../../web/src/transit/fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import {
  changesOf,
  findWaysOn,
  type IfMissed,
  lateChance,
  stationOffsets,
  suggest,
  waysAhead,
} from "../src/changes.ts";
import type { Departure, MotisItinerary, MotisLeg } from "../src/motis.ts";

const T0 = Date.parse("2026-12-28T08:00:00Z");
/** Minutes after 8:00. */
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace(".000Z", "Z");
type Ride = [line: string, from: string, dep: number, to: string, arr: number, mode?: string];

const leg = (mode: string, from: string, dep: number, to: string, arr: number): MotisLeg => ({
  mode,
  // in Vienna: no delays measured there, so a new table changes nothing here
  from: { name: from, stopId: from, lat: 48.2, lon: 16.4 },
  to: { name: to, stopId: to, lat: 48.2, lon: 16.4 },
  duration: (arr - dep) * 60,
  startTime: at(dep),
  endTime: at(arr),
  scheduledStartTime: at(dep),
  scheduledEndTime: at(arr),
  realTime: false,
  legGeometry: { points: "", precision: 6, length: 0 },
});

/** Long-distance trains unless said otherwise, 3 minutes from platform to platform. */
function trip(...rides: Ride[]): MotisItinerary {
  const legs = rides.flatMap(([line, from, dep, to, arr, mode = "HIGHSPEED_RAIL"], i) => [
    ...(i ? [leg("WALK", from, rides[i - 1]?.[4] ?? 0, from, (rides[i - 1]?.[4] ?? 0) + 3)] : []),
    { ...leg(mode, from, dep, to, arr), tripId: line, displayName: line },
  ]);
  const [start, end] = [rides[0]?.[2] ?? 0, rides.at(-1)?.[4] ?? 0];
  return {
    legs,
    startTime: at(start),
    endTime: at(end),
    duration: (end - start) * 60,
    transfers: rides.length - 1,
  };
}

const lines = (it: MotisItinerary | undefined) =>
  it?.legs.flatMap((l) => (l.tripId ? [String(l.tripId)] : []));
const missed = (it: MotisItinerary | undefined, ride: string) =>
  it?.legs.find((l) => l.tripId === ride)?.ifMissed as IfMissed | undefined;

const stopped = (now: boolean) => (now ? AbortSignal.abort() : new AbortController().signal);
const minute = (d: Departure) => (Date.parse(d.time) - T0) / 60_000;

/** Plans with a search that knows the ways on by the minute they are asked for. */
async function run(
  trips: MotisItinerary[],
  ways: Record<number, MotisItinerary[]> = {},
  arriveBy = false,
) {
  const asked: Array<{ query: URLSearchParams; departures: Departure[] }> = [];
  const out = await suggest(trips, {
    query: new URLSearchParams({ numItineraries: "5", pageCursor: "x", transitModes: "BUS" }),
    arriveBy,
    firstPage: true,
    signal: new AbortController().signal,
    search: async (query, departures) => {
      asked.push({ query, departures });
      return departures.map((d) => ways[minute(d)] ?? []);
    },
  });
  return { out, asked, recommended: lines(out.find((t) => t.recommended)) };
}

describe("missed changes", () => {
  it("gives the way on to the destination by any line, not the next train of the same", async () => {
    const it0 = trip(["RE 1", "A", 0, "X", 60, "REGIONAL_RAIL"], ["RE 5", "X", 66, "B", 120]);
    const { out, asked } = await run([it0], {
      67: [
        trip(["RE 5 later", "X", 186, "B", 240]),
        trip(["S 2", "X", 80, "Y", 90], ["IC 9", "Y", 100, "B", 150]),
      ],
    });
    expect(lines(missed(out[0], "RE 5")?.itinerary)).toEqual(["S 2", "IC 9"]);
    // from after the missed train, with the options of the plan but not its page
    expect(asked).toHaveLength(1);
    expect(asked[0]?.query.get("transitModes")).toBe("BUS");
    expect(asked[0]?.query.get("pageCursor")).toBeNull();
  });

  it("says when there is no way on, after looking at the whole day", async () => {
    const { out, asked } = await run(
      [
        trip(["ICE 1", "A", 0, "X", 60], ["RB 9", "X", 66, "B", 120]),
        trip(["ICE 2", "A", 0, "Y", 60], ["RB 8", "Y", 67, "B", 120]),
      ],
      { 68: [trip(["RB 7", "Y", 100, "B", 160])] },
    );
    expect(missed(out[0], "RB 9")).toEqual({ risky: true });
    expect(missed(out[1], "RB 8")?.itinerary).toBeDefined();
    // both at once until two hours later than planned, then what is missing until a day later
    const limits = asked.map((a) => a.departures.map((d) => [minute(d), d.maxTravelTime]));
    expect(limits).toEqual([
      [
        [67, 53 + 120],
        [68, 52 + 120],
      ],
      [[67, undefined]],
    ]);
  });

  it("asks nothing for a change with plenty of time, nor where one stays seated", async () => {
    const seated = trip(["ICE 1", "A", 0, "X", 60], ["ICE 1b", "X", 62, "B", 120]);
    Object.assign(seated.legs[2] ?? {}, { interlineWithPreviousLeg: true });
    const { asked } = await run([
      seated,
      trip(["ICE 2", "A", 0, "X", 60], ["RE 1", "X", 130, "B", 200]),
    ]);
    expect(asked).toEqual([]);
  });

  it("asks once for a train that several trips change to", async () => {
    const { asked } = await run(
      [
        trip(["ICE 1", "A", 0, "X", 60], ["RE 5", "X", 66, "B", 120]),
        trip(["ICE 2", "A", 5, "X", 58], ["RE 5", "X", 66, "B", 120]),
      ],
      { 67: [trip(["RE 6", "X", 80, "B", 130])] },
    );
    expect(asked.map((a) => a.departures.length)).toEqual([1]);
  });

  it("doesn't ask again for what was looked up ahead, but for what failed or is another trip now", async () => {
    const change = (n: number, end = 120) =>
      trip([`RE ${n}`, "A", 0, "X", 60], [`IC ${n}`, "X", 60 + n, "B", end]);
    const never = new AbortController().signal;
    const asked: number[] = [];
    let failing = true;
    const search = async (_: URLSearchParams, departures: Departure[]) =>
      departures.map(({ time }) => {
        const min = (Date.parse(time) - T0) / 60_000;
        asked.push(min);
        if (min === 66 && failing) return undefined;
        return [trip([`after ${min}`, "X", min + 5, "B", 200])];
      });
    const query = new URLSearchParams();
    // the one after 64 arrives later than it seemed at first, the one after 68 wasn't known yet
    const ahead = waysAhead([change(4), change(5), change(6)], query, search, never);
    await ahead.ways;
    expect(asked.splice(0).sort()).toEqual([65, 66, 67]);
    failing = false;
    const ways = await findWaysOn(
      [change(4, 130), change(5), change(6), change(7)],
      query,
      search,
      never,
      ahead,
    );
    expect(asked.sort()).toEqual([65, 66, 68]);
    expect([...ways.values()].map((w) => lines(w ?? undefined)?.[0]).sort()).toEqual(
      [65, 66, 67, 68].map((min) => `after ${min}`),
    );
  });

  it("warns of the worst of several small risks, not of one alone", async () => {
    const RE = "REGIONAL_RAIL";
    // 5, 4 and 7 minutes left at the changes, and an hour lost at each
    const three = trip(
      ["RE 1", "A", 0, "X", 60, RE],
      ["RE 2", "X", 68, "Y", 120, RE],
      ["RE 3", "Y", 127, "Z", 180, RE],
      ["RE 4", "Z", 190, "B", 240, RE],
    );
    const one = trip(["RE 1", "A", 0, "Y", 120, RE], ["RE 3", "Y", 127, "B", 240, RE]);
    const later = [trip(["RE 9", "Y", 200, "B", 300, RE])];
    const ways = { 69: later, 128: later, 191: later };
    const risky = ({ out }: Awaited<ReturnType<typeof run>>) =>
      lines(out[0])?.map((ride) => missed(out[0], ride)?.risky);
    expect(risky(await run([three], ways))).toEqual([undefined, false, true, false]);
    expect(risky(await run([one], ways))).toEqual([undefined, false]);
    // the last train of the day: seldom missed, but then there is none before the morning
    expect(risky(await run([one]))).toEqual([undefined, true]);
  });

  it("knows when nobody gets there before midnight any more, by the clock there", async () => {
    // T0 is 9:00 in Germany: midnight is 900 minutes later
    const strandedBy = async (arrives: number, later?: number, tz = "Europe/Berlin") => {
      const it0 = trip(["RE 1", "A", 700, "X", 760], ["RE 5", "X", 766, "B", arrives]);
      for (const l of it0.legs) l.to.tz = tz;
      const way = later === undefined ? [] : [trip(["RE 6", "X", 800, "B", later])];
      const { out } = await run([it0], { 767: way });
      return missed(out[0], "RE 5")?.stranded;
    };
    expect(await strandedBy(850, 899)).toBeUndefined();
    expect(await strandedBy(850, 900)).toBeUndefined();
    expect(await strandedBy(850, 910)).toBe("midnight");
    expect(await strandedBy(850)).toBe("midnight");
    // midnight in London is an hour later
    expect(await strandedBy(850, 910, "Europe/London")).toBeUndefined();
    // planned for the night: an hour later or more, and not in the morning
    expect(await strandedBy(930, 980)).toBeUndefined();
    expect(await strandedBy(930, 990)).toBe("night");
    expect(await strandedBy(1260, 1400)).toBeUndefined();
  });

  it("looks at the changes most likely to fail when there are too many", async () => {
    const RE = "REGIONAL_RAIL";
    // 14 trains to change to, with 1 to 7 minutes left
    const trips = Array.from({ length: 14 }, (_, i) =>
      trip(
        ["RE 1", "A", 0, "X", 60, RE],
        [`RB ${i}`, "X", 70 - Math.floor(i / 2), "B", 200 + i, RE],
      ),
    );
    const { asked } = await run(trips, {});
    // (two of them at a time)
    const minutes = asked[0]?.departures.map(minute);
    expect(minutes).toEqual([65, 65, 66, 66, 67, 67, 68, 68, 69, 69, 70, 70]);
  });

  it("keeps the trips when a search fails or takes too long", async () => {
    const it0 = trip(["ICE 1", "A", 0, "X", 60], ["RE 5", "X", 66, "B", 120]);
    const query = new URLSearchParams();
    const failing = await findWaysOn(
      [it0],
      query,
      () => Promise.reject(new Error("motis 500")),
      new AbortController().signal,
    );
    expect(failing.size).toBe(0);
    // no time for this one: that isn't the same as no way on
    const late = await findWaysOn([it0], query, async () => [undefined], stopped(false));
    expect(late.size).toBe(0);
    const never = await findWaysOn([it0], query, async () => [[]], stopped(true));
    expect(never.size).toBe(0);
    const stop = new AbortController();
    const hanging = findWaysOn([it0], query, () => new Promise(() => stop.abort()), stop.signal);
    expect((await hanging).size).toBe(0);
  });

  it("starts at the train's platform and everywhere else in the station a little later", () => {
    const arriving = leg("RAIL", "A", 0, "X:2", 60);
    const onward = leg("RAIL", "X:4", 66, "B", 120);
    arriving.to.parentId = onward.from.parentId = "X";
    expect(stationOffsets({ arriving, onward }).map((o) => [o.stopId, o.duration])).toEqual([
      ["X:4", 0],
      ["X", 120],
      ["X:2", 120],
    ]);
  });
});

describe("the suggested connection", () => {
  const direct = trip(["ICE 10", "A", 40, "B", 376]);

  it("is the direct train, not one with more changes that is a little faster", async () => {
    const changes = trip(
      ["S 1", "A", 0, "X", 100],
      ["ICE 2", "X", 112, "Y", 200],
      ["RE 3", "Y", 212, "B", 350],
    );
    expect((await run([changes, direct])).recommended).toEqual(["ICE 10"]);
  });

  it("is the one where a missed change costs one hour, not two", async () => {
    const two = trip(["ICE 1", "A", 0, "X", 120], ["ICE 2", "X", 128, "B", 300]);
    const one = trip(["ICE 3", "A", 0, "Y", 121], ["ICE 4", "Y", 129, "B", 305]);
    const { recommended, out } = await run([two, one], {
      129: [trip(["ICE 6", "X", 248, "B", 420])],
      130: [trip(["ICE 8", "Y", 189, "B", 365])],
    });
    expect(recommended).toEqual(["ICE 3", "ICE 4"]);
    expect(missed(out[0], "ICE 2")?.risky).toBe(true);
  });

  it("is still the much faster one", async () => {
    const fast = trip(["ICE 1", "A", 0, "X", 100], ["ICE 2", "X", 130, "B", 240]);
    expect((await run([fast, direct])).recommended).toEqual(["ICE 1", "ICE 2"]);
  });

  it("leaves as late as it can when arriving by a time", async () => {
    const early = trip(["ICE 1", "A", 0, "B", 300]);
    expect((await run([early, direct], {}, true)).recommended).toEqual(["ICE 10"]);
  });

  it("is never a cancelled one", async () => {
    const gone = trip(["ICE 1", "A", 0, "B", 100]);
    Object.assign(gone.legs[0] ?? {}, { cancelled: true });
    expect((await run([gone, direct])).recommended).toEqual(["ICE 10"]);
    // nor does it push out one with more changes that runs
    const change = trip(["S 1", "A", 0, "X", 40, "SUBURBAN"], ["ICE 7", "X", 60, "B", 100]);
    expect((await run([gone, change])).recommended).toEqual(["S 1", "ICE 7"]);
  });

  it("keeps the warnings but recommends neither steps nor an unchecked walk", async () => {
    const walk = leg("WALK", "START", 0, "A", 2);
    const early = trip(["S 5", "A", 2, "B", 12]);
    const change = trip(["S 1", "A", 2, "X", 5], ["S 2", "X", 10, "B", 13]);
    for (const it of [early, change]) {
      it.legs.unshift({ ...walk });
      it.startTime = walk.startTime;
      it.duration += walk.duration;
    }
    early.legs[0] = { ...walk, steps: true };
    const later = trip(["RE 1", "A", 39, "B", 51]);
    expect((await run([early, later])).recommended).toEqual(["RE 1"]);

    later.legs.push({ ...leg("WALK", "B", 51, "END", 55), stepsUnchecked: true });
    later.endTime = at(55);
    later.duration += 240;
    const { out, recommended } = await run([early, later]);
    expect(recommended).toBeUndefined();
    expect(out[0]?.legs[0]?.steps).toBe(true);
    expect(out[1]?.legs.at(-1)?.stepsUnchecked).toBe(true);

    // Keep the transfer if its walk is better, but skip it for the same stairs.
    expect((await run([early, change])).recommended).toEqual(["S 1", "S 2"]);
    change.legs[0] = { ...walk, stepsUnchecked: true };
    expect((await run([early, change])).out).toHaveLength(2);
    change.legs[0] = { ...walk, steps: true };
    expect((await run([early, change])).out).toHaveLength(1);
  });

  it("comes without the trips that change more often for next to nothing", async () => {
    const pointless = trip(["S 1", "A", 44, "X", 60, "SUBURBAN"], ["ICE 7", "X", 90, "B", 370]);
    const faster = trip(["S 1", "A", 44, "X", 60, "SUBURBAN"], ["ICE 7", "X", 90, "B", 340]);
    expect((await run([pointless, direct])).out).toHaveLength(1);
    expect((await run([faster, direct])).out).toHaveLength(2);
  });
});

describe("how often a change fails", () => {
  const fails = (mode: string, slack: number, country?: string, onto = "REGIONAL_RAIL") =>
    Math.round(lateChance(mode, slack, { country, onto }) * 1000) / 10;

  it("is what was measured where the change is, and the guess elsewhere", () => {
    expect(fails("REGIONAL_FAST_RAIL", 5, "ch")).toBeCloseTo(3.6, 0);
    expect(fails("REGIONAL_FAST_RAIL", 5, "de")).toBeCloseTo(18.3, 0);
    expect(fails("REGIONAL_FAST_RAIL", 5, "at")).toBe(12.9);
    expect(fails("REGIONAL_FAST_RAIL", 5)).toBe(12.9);
    // only trains were measured in Germany; onto a bus counts as onto a regional train
    expect(fails("BUS", 5, "de")).toBe(8.6);
    expect(fails("HIGHSPEED_RAIL", 5, "de", "BUS")).toBe(fails("HIGHSPEED_RAIL", 5, "de"));
  });

  /** Whether a change is worth a warning from an RE that comes from one place, by others (minute, place), to a third one. */
  const warned = async (
    from: [number, number],
    to: [number, number],
    by: Array<[number, [number, number]]> = [],
  ) => {
    const place = ([lat, lon]: [number, number]) => ({ lat, lon, tz: "Europe/Berlin" });
    const it0 = trip(["RE 1", "A", 0, "X", 90, "REGIONAL_RAIL"], ["RE 5", "X", 98, "B", 150]);
    for (const l of it0.legs) {
      Object.assign(l.from, place(l.tripId === "RE 1" ? from : to));
      Object.assign(l.to, place(to));
    }
    const stops = by.map(([min, p]) => ({
      name: "S",
      arrival: at(min),
      departure: at(min),
      ...place(p),
    }));
    Object.assign(it0.legs[0] as MotisLeg, { intermediateStops: stops });
    const { out } = await run([it0], { 99: [trip(["RE 5 later", "X", 218, "B", 270])] });
    return missed(out[0], "RE 5")?.risky;
  };
  const frankfurt: [number, number] = [50.107, 8.663];
  const zurich: [number, number] = [47.378, 8.54];
  const basel: [number, number] = [47.547, 7.589];

  it("goes by where the stop is, not its time zone, and tells a regional express by its name", async () => {
    expect(await warned(frankfurt, frankfurt)).toBe(true);
    expect(await warned(zurich, zurich)).toBe(false);
  });

  it("goes by where the train was an hour before", async () => {
    expect(await warned(frankfurt, basel)).toBe(true);
    expect(await warned(zurich, basel)).toBe(false);
    // in Switzerland for longer than that, or not yet
    // (before it leaves its last stop on the way)
    const near: [number, [number, number]] = [86, zurich];
    expect(await warned(frankfurt, zurich, [[25, basel], near])).toBe(false);
    expect(await warned(frankfurt, zurich, [[27, basel], near])).toBe(true);
    // where nothing was measured the place of the change counts
    expect(await warned([48.2, 16.4], frankfurt)).toBe(true);
  });

  it("never rises with more minutes to spare", () => {
    for (const country of ["ch", "de", "at"])
      for (const mode of ["HIGHSPEED_RAIL", "REGIONAL_RAIL", "BUS"]) {
        const curve = Array.from({ length: 180 }, (_, i) =>
          lateChance(mode, i / 2 - 5, { country }),
        );
        expect(
          curve.every((p, i) => p >= 0 && p <= 1 && (i === 0 || p <= (curve[i - 1] ?? 0))),
        ).toBe(true);
      }
  });
});

it("the Köln change loses its two spare minutes, then the feeder is cancelled and restored", async () => {
  const [trip, later, direct] = plan.itineraries as unknown as MotisItinerary[];
  if (!trip || !later || !direct) throw new Error("Missing Köln plan");
  const feeder = trip.legs.find((l) => l.tripId === replay.feeder);
  const next = later.legs.find((l) => l.tripId === replay.fallback);
  if (!feeder || !next) throw new Error("Missing recorded train");
  const way = { ...later, startTime: next.startTime, legs: later.legs.slice(1) };
  const observations = [];
  for (const update of [{ late: 0, cancelled: false }, ...replay.updates]) {
    const endTime = new Date(Date.parse(feeder.endTime) + update.late * 60_000).toISOString();
    const legs = trip.legs.map((l) =>
      l === feeder ? { ...l, endTime, cancelled: update.cancelled } : l,
    );
    const current = { ...trip, legs };
    const out = await suggest([current, direct], {
      query: new URLSearchParams(),
      arriveBy: false,
      firstPage: true,
      signal: new AbortController().signal,
      search: async (_, departures) => {
        expect(departures.map((d) => d.time)).toEqual(["2026-11-20T17:59:00.000Z"]);
        return [[way]];
      },
    });
    const withChange = out.find((t) => t.legs.some((l) => l.tripId === replay.feeder));
    expect(lines(missed(withChange, replay.connection)?.itinerary)).toEqual([replay.fallback]);
    observations.push(changesOf(current)[0]?.slackMin);
    if (!update.late || update.cancelled) {
      expect(lines(out.find((t) => t.recommended))).toEqual(
        lines(update.cancelled ? direct : trip),
      );
    }
  }
  expect(observations).toEqual([2, -4, -4, 2]);
});
