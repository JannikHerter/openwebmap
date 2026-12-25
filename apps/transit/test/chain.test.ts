import { describe, expect, it } from "vitest";
import { type ChainDeps, type ChainSection, planChain, tripOf } from "../src/chain.ts";
import type { IfMissed } from "../src/changes.ts";
import { MotisError, type MotisItinerary, type MotisLeg, type MotisPlan } from "../src/motis.ts";

const T0 = Date.parse("2026-12-28T08:00:00Z");
/** Minutes after 8:00, both ways. */
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace(".000Z", "Z");
const minute = (iso: string) => (Date.parse(iso) - T0) / 60_000;

/** The places, by their latitude. */
const PLACES = ["Home", "Doctor", "Shop", "Library", "Work"];
const place = (name: string) => `${50 + PLACES.indexOf(name)},7`;
const nameOf = (text: string | null) => PLACES[Number(text?.split(",")[0]) - 50] ?? "?";

const leg = (mode: string, dep: number, arr: number, line?: string): MotisLeg => ({
  mode,
  from: { name: line ? `${line} from` : "START", lat: 50, lon: 7 },
  to: { name: line ? `${line} to` : "END", lat: 51, lon: 7, tz: "Europe/Berlin" },
  duration: (arr - dep) * 60,
  startTime: at(dep),
  endTime: at(arr),
  scheduledStartTime: at(dep),
  scheduledEndTime: at(arr),
  realTime: false,
  legGeometry: { points: "", precision: 6, length: 0 },
  ...(line ? { tripId: line, displayName: line } : {}),
});

/** A bus every so often: "10" leaves at 10. Or trains with a change in between. */
interface Runs {
  line: string;
  dep: number;
  arr: number;
  mode?: string;
  /** Changes to this one: it leaves and arrives then, and what happens if it is missed. */
  next?: { line: string; dep: number; ifMissed?: { arr: number } | null };
}
function trip({ line, dep, arr, mode = "BUS", next }: Runs): MotisItinerary {
  const way = next?.ifMissed;
  const legs = next
    ? [
        leg(mode, dep, next.dep - 5, line),
        {
          ...leg(mode, next.dep, arr, next.line),
          ...(way !== undefined
            ? {
                ifMissed: {
                  risky: false,
                  ...(way ? { itinerary: trip({ line: "X", dep: next.dep, arr: way.arr }) } : {}),
                },
              }
            : {}),
        },
      ]
    : [leg(mode, dep, arr, line)];
  return {
    legs,
    startTime: at(dep),
    endTime: at(arr),
    duration: (arr - dep) * 60,
    transfers: legs.length - 1,
  };
}
/** `n` buses, one every `every` minutes. */
const buses = (line: string, first: number, every: number, takes: number, n = 40): Runs[] =>
  Array.from({ length: n }, (_, i) => ({
    line: `${line}@${first + i * every}`,
    dep: first + i * every,
    arr: first + i * every + takes,
  }));

interface World {
  /** "Home>Doctor": what runs. */
  runs: Record<string, Runs[]>;
  /** Minutes on foot, where that is short enough. */
  walks?: Record<string, number>;
  drives?: Record<string, number>;
  now?: number;
}

/** A planner with MOTIS' rules: five connections from the time on (until it), and pages. */
function planner({ runs, walks = {}, drives = {}, now = 0 }: World) {
  const asked: URLSearchParams[] = [];
  const deps: ChainDeps = {
    now: () => T0 + now * 60_000,
    driveS: async (a, b) => {
      const s = drives[`${nameOf(`${a.lat}`)}>${nameOf(`${b.lat}`)}`];
      return s === undefined ? undefined : s * 60;
    },
    plan: async (q): Promise<MotisPlan> => {
      asked.push(q);
      const key = `${nameOf(q.get("fromPlace"))}>${nameOf(q.get("toPlace"))}`;
      const arriveBy = q.get("arriveBy") === "true";
      const [side, sec] = q.get("pageCursor")?.split("|") ?? [];
      const back = side ? side === "EARLIER" : arriveBy;
      const from = side ? (Number(sec) * 1000 - T0) / 60_000 : minute(q.get("time") ?? "");
      const window = Number(q.get("searchWindow")) / 60;
      const when = (r: Runs) => (arriveBy ? r.arr : r.dep);
      const all = q.get("preTransitModes") ? (runs[key] ?? []) : [];
      const near = all
        .filter((r) => (back ? when(r) < from + (side ? 0 : 1) : when(r) >= from))
        .sort((a, b) => (back ? when(b) - when(a) : when(a) - when(b)));
      const page = near.filter((r, i) => i < 5 || Math.abs(when(r) - from) < window);
      const edge = page.at(-1);
      const far = edge && page.length === near.length ? when(edge) + (back ? -1e4 : 1e4) : 0;
      const end = edge ? far || when(edge) + (back ? 0 : 1) : from + (back ? -1e4 : 1e4);
      const [lo, hi] = back ? [end, from + (side ? 0 : 1)] : [from, end];
      const cursor = (min: number) => Date.parse(at(min)) / 1000;
      const walk = walks[key];
      const start = arriveBy ? from - (walk ?? 0) : from;
      return {
        direct:
          walk && !side
            ? [
                {
                  legs: [leg("WALK", start, start + walk)],
                  startTime: at(start),
                  endTime: at(start + walk),
                  duration: walk * 60,
                  transfers: 0,
                },
              ]
            : [],
        itineraries: page.sort((a, b) => a.dep - b.dep).map(trip),
        previousPageCursor: `EARLIER|${cursor(lo)}`,
        nextPageCursor: `LATER|${cursor(hi)}`,
      };
    },
  };
  return { deps, asked };
}

const request = (names: string[], more: Record<string, string> = {}) =>
  new URLSearchParams({
    fromPlace: place(names[0] ?? ""),
    toPlace: place(names.at(-1) ?? ""),
    stops: names.slice(1, -1).map(place).join(";"),
    time: at(0),
    arriveBy: "false",
    missedChanges: "true",
    ...more,
  });

async function go(world: World, names: string[], more?: Record<string, string>) {
  const { deps, asked } = planner(world);
  const params = request(names, more);
  const trip = tripOf(params);
  if (!trip) throw new Error("no stops");
  const res = await planChain(deps, params, trip, new AbortController().signal);
  return { res, asked, trips: res.itineraries.map(times) };
}
const sectionsOf = (it: MotisItinerary | undefined) => (it?.sections ?? []) as ChainSection[];
/** "0-10 75-85": from when to when each section goes. */
const times = (it: MotisItinerary) =>
  sectionsOf(it)
    .map((s) => `${minute(s.startTime)}-${minute(s.endTime)}${s.missing ? "?" : ""}`)
    .join(" ");
const missed = (it: MotisItinerary | undefined, line: string) =>
  it?.legs.find((l) => l.tripId === line)?.ifMissed as IfMissed | undefined;
/** No section starts before the one before it is over and the stay is done. */
function works(it: MotisItinerary, stays: number[]) {
  sectionsOf(it).forEach((s, k, all) => {
    const before = all[k - 1];
    if (before)
      expect(minute(s.startTime)).toBeGreaterThanOrEqual(
        minute(before.endTime) + (stays[k - 1] ?? 0),
      );
  });
}

const ERRANDS: World = {
  runs: {
    "Home>Doctor": buses("1", 5, 20, 10),
    "Doctor>Shop": buses("2", 0, 15, 10),
    "Shop>Home": buses("3", 7, 30, 12),
  },
};
const ROUND = ["Home", "Doctor", "Shop", "Home"];

describe("a trip with stops", () => {
  it("goes on after the stay at each stop, by the first connection from then", async () => {
    const { trips, res, asked } = await go(ERRANDS, ROUND, { stay: "1-60,2-20" });
    // there at 15, an hour: 75 is a bus; there at 85, 20 minutes: 105, and the next one is 127
    expect(trips[0]).toBe("5-15 75-85 127-139");
    for (const it of res.itineraries) works(it, [60, 20]);
    expect(res.itineraries[0]?.legs.map((l) => l.displayName)).toEqual(["1@5", "2@75", "3@127"]);
    // one plan per section, however many connections
    expect(asked.filter((q) => q.get("missedChanges") === "true")).toHaveLength(3);
  });

  it("leaves out a trip that leaves earlier and gets there no sooner than another", async () => {
    const { trips } = await go(ERRANDS, ROUND, { stay: "1-60,2-20" });
    // the bus at 25 reaches the same way home
    const ends = trips.map((t) => t.split("-").at(-1));
    expect(new Set(ends).size).toBe(ends.length);
  });

  it("is planned backwards from an arrival, and leaves every place as late as it can", async () => {
    const { trips, res, asked } = await go(ERRANDS, ROUND, {
      stay: "1-60,2-20",
      arriveBy: "true",
      time: at(400),
    });
    // home by 400: 367-379, so 20 minutes at the shop from 347 at the latest: 330-340, and an hour
    // at the doctor's from 270 at the latest: 245-255
    expect(trips.at(-1)).toBe("245-255 330-340 367-379");
    for (const it of res.itineraries) works(it, [60, 20]);
    expect(asked[0]?.get("arriveBy")).toBe("true");
    expect(nameOf(asked[0]?.get("fromPlace") ?? null)).toBe("Shop");
  });

  it("walks where that is quicker, just in time for the first bus and at once after the last", async () => {
    const world: World = {
      runs: { "Doctor>Shop": buses("2", 47, 60, 10) },
      walks: { "Home>Doctor": 5, "Shop>Home": 8 },
    };
    const there = await go(world, ROUND, { stay: "1-30,2-10" });
    expect(there.trips[0]).toBe("12-17 47-57 67-75");
    const back = await go(world, ROUND, { stay: "1-30,2-10", arriveBy: "true", time: at(240) });
    // (not at 232 to be home at 240 sharp)
    expect(back.trips.at(-1)).toBe("132-137 167-177 187-195");
  });

  it("doesn't leave a stop before its time, and says when it is reached too late", async () => {
    const { trips } = await go(ERRANDS, ROUND, { stay: "1-10", after: `1-${at(100)}` });
    expect(trips[0]).toMatch(/ 105-115 /);
    // the last bus that still reaches it, no earlier one
    expect(trips[0]).toMatch(/^85-95 /);
    const late = await go(ERRANDS, ROUND, { stay: "1-10", by: `1-${at(20)}` });
    // the one that is in time for it is suggested
    expect(late.res.itineraries.find((it) => it.recommended)?.startTime).toBe(at(5));
  });

  it("arrives late rather than leaving a stop too early", async () => {
    const { trips, res } = await go(ERRANDS, ROUND, {
      stay: "1-10",
      after: `1-${at(200)}`,
      arriveBy: "true",
      time: at(180),
    });
    expect(trips.at(-1)).toBe("165-175 225-235 247-259");
    // (other times of a trip that is late anyway are no pages of it)
    expect(res.previousPageCursor ?? res.nextPageCursor).toBeUndefined();
  });

  it("never leaves before now for an arrival that can't be kept", async () => {
    const { trips, res } = await go({ ...ERRANDS, now: 300 }, ROUND, {
      stay: "1-60",
      arriveBy: "true",
      time: at(320),
    });
    expect(trips[0]).toMatch(/^305-315 375-385 /);
    // the soonest is suggested, not the one that leaves last
    expect(res.itineraries.findIndex((it) => it.recommended)).toBe(0);
    // a walk that had to start before now is none either
    const onFoot = await go(
      { runs: { "Doctor>Shop": buses("2", 5, 15, 10) }, walks: { "Home>Doctor": 20 }, now: 60 },
      ["Home", "Doctor", "Shop"],
      { stay: "1-60", arriveBy: "true", time: at(160) },
    );
    expect(onFoot.trips.length).toBeGreaterThan(0);
    for (const t of onFoot.trips) expect(Number(t.split("-")[0])).toBeGreaterThanOrEqual(60);
  });

  it("walks on from a stop when one is there before the next bus leaves", async () => {
    const world: World = {
      runs: { "Home>Doctor": buses("1", 5, 60, 10), "Doctor>Shop": buses("2", 14, 60, 10) },
      walks: { "Doctor>Shop": 15 },
    };
    const names = ["Home", "Doctor", "Shop"];
    // ready at 55, the bus goes at 74
    expect((await go(world, names, { stay: "1-40" })).trips[0]).toBe("5-15 55-70");
    // ready at 65: the bus leaves before one would be there on foot
    expect((await go(world, names, { stay: "1-50" })).trips[0]).toBe("5-15 74-84");
    // to be there by 34 for the stay: the bus is there at 15, on foot one leaves after that
    const walk = { ...world, walks: { "Home>Doctor": 15 } };
    const back = await go(walk, names, { stay: "1-40", arriveBy: "true", time: at(90) });
    expect(back.trips.at(-1)).toBe("19-34 74-84");
    // also when the way to the stop is a walk too, and by the time one has to be there
    const both = { ...world, walks: { "Home>Doctor": 10, "Doctor>Shop": 15 } };
    const first = await go(both, names, { stay: "1-20", after: `1-${at(30)}` });
    expect(first.trips.slice(0, 2)).toEqual(["0-10 30-45", "44-54 74-84"]);
    expect(first.res.nextPageCursor).toBeDefined();
    // (the bus at 74 leaves sooner, and is there at 84)
    const visits = { after: `1-${at(60)}`, by: `2-${at(80)}` };
    expect((await go(both, [...names, "Home"], visits)).trips[0]).toMatch(/ 60-75 /);
  });

  it("names the section without a connection and keeps the others", async () => {
    const world: World = {
      runs: { ...ERRANDS.runs, "Doctor>Shop": [] },
      drives: { "Doctor>Shop": 25 },
    };
    const { trips } = await go(world, ROUND, { stay: "1-60,2-20" });
    // on from the shop as if a car had taken 25 minutes
    expect(trips[0]).toBe("5-15 75-100? 127-139");
    const back = await go(world, ROUND, { stay: "1-60,2-20", arriveBy: "true", time: at(400) });
    expect(back.trips.at(-1)).toBe("245-255 322-347? 367-379");
    // nothing goes anywhere: no trip
    expect((await go({ runs: {} }, ROUND)).trips).toEqual([]);
  });

  it("treats a place MOTIS doesn't take as one nothing goes to", async () => {
    const { deps } = planner(ERRANDS);
    const params = request(ROUND);
    const failing: ChainDeps = {
      ...deps,
      plan: async (q, signal) => {
        if (nameOf(q.get("toPlace")) === "Shop") throw new MotisError(404, "");
        return deps.plan(q, signal);
      },
    };
    const trip = tripOf(params);
    const signal = new AbortController().signal;
    const res = trip && (await planChain(failing, params, trip, signal));
    expect(sectionsOf(res?.itineraries[0]).map((s) => !!s.missing)).toEqual([false, true, false]);
  });

  it("tries walks of 45 minutes where nothing else goes, as for a trip without stops", async () => {
    const { asked } = await go({ runs: { ...ERRANDS.runs, "Shop>Home": [] } }, ROUND);
    expect(
      asked
        .filter((q) => nameOf(q.get("fromPlace")) === "Shop")
        .map((q) => q.get("maxPreTransitTime")),
    ).toEqual([null, "2700"]);
  });

  it("stays the same over the change of the clock", async () => {
    // Europe goes to summer time on 2027-03-28 at 1:00 UTC: 2:00 becomes 3:00
    const night = minute("2027-03-28T00:30:00Z");
    const world: World = {
      runs: {
        "Home>Doctor": [{ line: "1", dep: night, arr: night + 10 }],
        "Doctor>Work": buses("2", night, 10, 10, 20),
      },
    };
    const { res } = await go(world, ["Home", "Doctor", "Work"], { stay: "1-60", time: at(night) });
    const [there, on] = sectionsOf(res.itineraries[0]);
    expect(there?.endTime).toBe("2027-03-28T00:40:00Z");
    // an hour later by the watch of the person who waits, 3:40 on the station's clock
    expect(on?.startTime).toBe("2027-03-28T01:40:00Z");
    const clock = (iso = "") =>
      new Date(iso).toLocaleTimeString("de", { timeZone: "Europe/Berlin", timeStyle: "short" });
    expect([clock(there?.endTime), clock(on?.startTime)]).toEqual(["01:40", "03:40"]);
  });

  it("goes on over midnight", async () => {
    const eve = 15 * 60;
    const world: World = {
      runs: {
        "Home>Doctor": [{ line: "1", dep: eve, arr: eve + 30 }],
        "Doctor>Home": [{ line: "N2", dep: eve + 9 * 60, arr: eve + 10 * 60 }],
      },
    };
    const { trips } = await go(world, ["Home", "Doctor", "Home"], { stay: "1-60", time: at(eve) });
    expect(trips).toEqual([`${eve}-${eve + 30} ${eve + 540}-${eve + 600}`]);
  });
});

describe("the options of a trip with stops", () => {
  it("ask for the same in every section, without shared vehicles and a car", async () => {
    const { asked } = await go(ERRANDS, ROUND, {
      pedestrianProfile: "WHEELCHAIR",
      transitModes: "BUS,TRAM",
      requireBikeTransport: "true",
      preTransitModes: "WALK,RENTAL,CAR",
      stay: "1-60",
    });
    for (const q of asked) {
      expect(q.get("pedestrianProfile")).toBe("WHEELCHAIR");
      expect(q.get("transitModes")).toBe("BUS,TRAM");
      expect(q.get("requireBikeTransport")).toBe("true");
      expect(q.get("preTransitModes")).toBe("WALK");
      // (MOTIS would not know them)
      expect(q.has("stops") || q.has("stay")).toBe(false);
    }
  });

  it("has later and earlier trips, that work too", async () => {
    const first = await go(ERRANDS, ROUND, { stay: "1-60,2-20", time: at(300) });
    const later = await go(ERRANDS, ROUND, {
      stay: "1-60,2-20",
      time: at(300),
      pageCursor: first.res.nextPageCursor ?? "",
    });
    const earlier = await go(ERRANDS, ROUND, {
      stay: "1-60,2-20",
      time: at(300),
      pageCursor: first.res.previousPageCursor ?? "",
    });
    const start = (t: string | undefined) => Number(t?.split("-")[0]);
    expect(start(first.trips[0])).toBeGreaterThanOrEqual(300);
    expect(start(later.trips[0])).toBeGreaterThan(start(first.trips.at(-1)));
    expect(start(earlier.trips.at(-1))).toBeLessThan(300);
    for (const it of [...later.res.itineraries, ...earlier.res.itineraries]) works(it, [60, 20]);
    expect(later.res.itineraries.some((it) => it.recommended)).toBe(false);
  });

  it("has later trips when the first section is a walk", async () => {
    const world: World = {
      runs: { "Doctor>Shop": buses("2", 47, 60, 10) },
      walks: { "Home>Doctor": 5, "Shop>Home": 8 },
    };
    const first = await go(world, ROUND, { stay: "1-30" });
    const later = await go(world, ROUND, {
      stay: "1-30",
      pageCursor: first.res.nextPageCursor ?? "",
    });
    expect(later.trips[0]).toBe("312-317 347-357 357-365");
    // the walk alone: nothing to ask MOTIS
    expect(later.asked[0]?.get("preTransitModes")).toBe("");
  });

  it("keeps a page short, and the next one goes on where it ends", async () => {
    const world: World = {
      runs: { "Home>Doctor": buses("1", 0, 1, 10, 200), "Doctor>Work": buses("2", 0, 1, 10, 400) },
    };
    const names = ["Home", "Doctor", "Work"];
    const first = await go(world, names, { stay: "1-30" });
    expect(first.trips).toHaveLength(8);
    const later = await go(world, names, {
      stay: "1-30",
      pageCursor: first.res.nextPageCursor ?? "",
    });
    expect([first.trips.at(-1), later.trips[0]]).toEqual(["7-17 47-57", "8-18 48-58"]);
    const back = await go(world, names, { stay: "1-30", arriveBy: "true", time: at(150) });
    const before = await go(world, names, {
      stay: "1-30",
      arriveBy: "true",
      time: at(150),
      pageCursor: back.res.previousPageCursor ?? "",
    });
    expect([before.trips.at(-1), back.trips[0]]).toEqual(["92-102 132-142", "93-103 133-143"]);
  });
});

describe("the risk of the whole trip", () => {
  it("follows a missed change to the destination", async () => {
    const world: World = {
      runs: {
        "Home>Doctor": [
          {
            line: "A",
            dep: 0,
            arr: 30,
            mode: "REGIONAL_RAIL",
            // missed: at the doctor's at 50 instead of 30
            next: { line: "B", dep: 15, ifMissed: { arr: 50 } },
          },
        ],
        "Doctor>Home": [
          { line: "C", dep: 92, arr: 110 },
          { line: "D", dep: 212, arr: 230 },
        ],
      },
    };
    const names = ["Home", "Doctor", "Home"];
    const { res } = await go(world, names, { stay: "1-60" });
    const [it] = res.itineraries;
    // 20 minutes late at the doctor's, but two hours at home: the bus after the stay is gone
    expect(missed(it, "B")?.endTime).toBe(at(230));
    expect(missed(it, "B")?.risky).toBe(true);
    expect(missed(it, "B")?.itinerary?.endTime).toBe(at(50));
    // a longer wait there takes the delay in
    const calm = await go(world, names, { stay: "1-30" });
    expect(missed(calm.res.itineraries[0], "B")?.endTime).toBe(at(110));
    expect(missed(calm.res.itineraries[0], "B")?.risky).toBe(false);
  });

  it("says what happens when the first ride after a stay is missed", async () => {
    const world: World = {
      runs: {
        "Home>Doctor": [{ line: "A", dep: 0, arr: 30 }],
        "Doctor>Home": [
          { line: "C", dep: 91, arr: 110 },
          { line: "D", dep: 211, arr: 230 },
        ],
      },
    };
    const { res } = await go(world, ["Home", "Doctor", "Home"], { stay: "1-60" });
    expect(missed(res.itineraries[0], "C")).toMatchObject({ risky: true, endTime: at(230) });
    // half an hour to spare: no word about it
    const calm = await go(world, ["Home", "Doctor", "Home"], { stay: "1-30" });
    expect(missed(calm.res.itineraries[0], "C")).toBeUndefined();
  });

  it("looks for later connections when the trip was planned backwards", async () => {
    const { res, asked } = await go(ERRANDS, ROUND, {
      stay: "1-70,2-20",
      arriveBy: "true",
      time: at(400),
    });
    const last = res.itineraries.at(-1);
    // the bus at 330 is reached with 5 minutes to spare; after the one at 345 the bus home at 367
    // is gone too
    expect(missed(last, "2@330")?.endTime).toBe(at(409));
    // what else runs is asked for without its own risks
    expect(asked.some((q) => q.get("missedChanges") === "false")).toBe(true);
  });

  it("suggests a later trip over one that a missed change makes hours late", async () => {
    const world: World = {
      runs: {
        "Home>Doctor": [
          { line: "A", dep: 0, arr: 30 },
          { line: "A2", dep: 1, arr: 40 },
        ],
        "Doctor>Home": [
          { line: "C", dep: 91, arr: 110 },
          { line: "D", dep: 115, arr: 125 },
          { line: "E", dep: 600, arr: 620 },
        ],
      },
    };
    const { res } = await go(world, ["Home", "Doctor", "Home"], { stay: "1-60" });
    expect(res.itineraries).toHaveLength(2);
    expect(res.itineraries.find((it) => it.recommended)?.legs[0]?.tripId).toBe("A");
  });

  it("isn't worked out for who doesn't ask", async () => {
    const { res } = await go(ERRANDS, ROUND, { stay: "1-60", missedChanges: "false" });
    expect(res.itineraries.some((it) => it.legs.some((l) => l.ifMissed))).toBe(false);
  });
});

describe("what a trip with stops may cost", () => {
  it("has at most four stops", () => {
    expect(() =>
      tripOf(request(["Home", "Doctor", "Shop", "Library", "Work", "Home"])),
    ).not.toThrow();
    const five = request(["Home", "Doctor", "Shop", "Library", "Work", "Shop", "Home"]);
    expect(() => tripOf(five)).toThrow(expect.objectContaining({ status: 422 }));
    expect(tripOf(new URLSearchParams({ fromPlace: "1,1", toPlace: "2,2" }))).toBeUndefined();
    for (const bad of ["stay=1-x", "stay=1-9999", "after=1-never", "stops=x"])
      expect(() => tripOf(request(ROUND, Object.fromEntries([bad.split("=")])))).toThrow(
        expect.objectContaining({ status: 400 }),
      );
  });

  it("asks for no more than 14 plans, whatever happens", async () => {
    // every bus is hard to reach, and nothing goes on after the last of each page
    const sparse = (line: string, shift: number) => buses(line, shift, 700, 10, 60);
    const world: World = {
      runs: {
        "Home>Doctor": sparse("1", 0),
        "Doctor>Shop": sparse("2", 11),
        "Shop>Library": sparse("3", 22),
        "Library>Work": sparse("4", 33),
        "Work>Home": sparse("5", 44),
      },
    };
    const names = ["Home", "Doctor", "Shop", "Library", "Work", "Home"];
    for (const arriveBy of ["false", "true"]) {
      const { res, asked } = await go(world, names, { arriveBy, time: at(9000) });
      expect(asked.length).toBeLessThanOrEqual(14);
      expect(res.itineraries.length).toBeGreaterThan(0);
      for (const it of res.itineraries) works(it, []);
    }
    // an arrival that can't be kept is planned twice: that has to fit too
    const soon: World = {
      now: 600,
      runs: {
        "Home>Doctor": buses("1", 3, 120, 10, 100),
        "Doctor>Shop": buses("2", 10, 10, 10, 400),
        "Shop>Library": buses("3", 17, 10, 10, 400),
        "Library>Work": buses("4", 24, 10, 10, 400),
        "Work>Home": buses("5", 31, 10, 10, 400),
      },
    };
    const { res } = await go(soon, names, { arriveBy: "true", time: at(630) });
    expect(res.itineraries.length).toBeGreaterThan(0);
  });

  it("stops when the client is gone", async () => {
    const { deps, asked } = planner(ERRANDS);
    const gone = new AbortController();
    const params = request(ROUND);
    const trip = tripOf(params);
    const plan: ChainDeps["plan"] = (q, signal) => {
      gone.abort(new Error("gone"));
      return deps.plan(q, signal);
    };
    if (trip)
      await expect(planChain({ ...deps, plan }, params, trip, gone.signal)).rejects.toThrow("gone");
    expect(asked).toHaveLength(1);
  });
});
