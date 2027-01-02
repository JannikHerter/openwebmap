import { decodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it, vi } from "vitest";
import type { MotisItinerary, MotisLeg, MotisPlace } from "../src/motis.ts";
import { plan } from "../src/plan.ts";
import { fillTransfers, withoutPointlessWalks } from "../src/transfers.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const T0 = Date.parse("2026-12-02T07:30:00Z");
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();

/** A stop, and another one `m` metres on. */
const stops = (lat: number, m: number, more: Partial<MotisPlace> = {}) => {
  const a: MotisPlace = { name: "A", stopId: "a", lat, lon: 9, ...more };
  return [a, { ...a, name: "B", stopId: "b", ...offset(a, 0, m) }] as const;
};
const [A, B] = stops(48, 330);

/** From `start` to `end`: buses that change by walking from A to B (`walk` minutes), or at A. */
function trip(
  id: string,
  start: number,
  end: number,
  walk: number,
  { changes = 1, from = A, to = walk > 2 ? B : A }: { changes?: number } & Partial<MotisLeg> = {},
): MotisItinerary {
  const leg = (mode: string, from: MotisPlace, to: MotisPlace, s: number, e: number): MotisLeg => ({
    ...{ mode, from, to, duration: (e - s) * 60, startTime: iso(s), endTime: iso(e) },
    ...{ scheduledStartTime: iso(s), scheduledEndTime: iso(e), realTime: false },
    ...(mode === "BUS" ? { tripId: `${id}${s}` } : {}),
    legGeometry: { points: "straight", precision: 6, length: 2 },
  });
  const X = { name: "X", stopId: "x", lat: 0, lon: 0 };
  return {
    ...{ duration: (end - start) * 60, startTime: iso(start), endTime: iso(end) },
    transfers: changes,
    legs: [
      leg("BUS", X, from, start, start + 10),
      leg("WALK", from, to, start + 10, start + 10 + walk),
      leg("BUS", to, X, start + 10 + walk, end),
    ],
  };
}

describe("withoutPointlessWalks", () => {
  const plain = trip("plain", 0, 60, 2);
  /** The trips shown for `trips` and what the search without our walks finds, and its question. */
  const compare = async (
    trips: MotisItinerary[],
    without: MotisItinerary[],
    time: number | null = -5,
    more = {},
    since?: number,
  ) => {
    let asked: Record<string, string> | undefined;
    const query = new URLSearchParams({ numItineraries: "5", pageCursor: "LATER|1", ...more });
    const at = time === null ? undefined : new Date(iso(time));
    const search = async (q: URLSearchParams) => {
      asked = Object.fromEntries(q);
      return { itineraries: without };
    };
    const shown = await withoutPointlessWalks(trips, query, at, search, since);
    return { asked, shown, ids: shown.map((it) => it.legs[0]?.tripId) };
  };

  it.each([
    ["is no quicker", trip("walk", 0, 60, 8), ["plain0"]],
    ["gains 2 minutes for 6 more on foot", trip("walk", 2, 60, 8), ["plain0"]],
    ["gains 4 minutes for 6 more on foot (both)", trip("walk", 4, 60, 8), ["plain0", "walk4"]],
    ["gains 20 minutes", trip("walk", 10, 50, 8), ["walk10"]],
    ["is no quicker, but saves a change", trip("walk", 0, 60, 6, { changes: 0 }), ["walk0"]],
  ])("a walk that %s", async (_, walk, shown) => {
    expect((await compare([walk], [plain])).ids).toEqual(shown);
  });

  it("changes nothing else", async () => {
    // a long walk both searches have, a trip only the other one looked at, a short walk
    const same = trip("same", 0, 60, 8);
    const trips = [trip("earlier", -2, 59, 2), same, trip("short", 20, 80, 3)];
    const { shown } = await compare(trips, [...trips.slice(0, 2), trip("late", 90, 150, 2)]);
    expect(shown).toBe(trips);
  });

  it("doesn't search for a short walk or one through a station", async () => {
    const station = trip("t", 0, 60, 8, { to: { ...B, name: "A" } });
    expect((await compare([trip("t", 0, 60, 3), station], [plain])).asked).toBeUndefined();
  });

  it("searches only around the long walks, and not before the time asked for", async () => {
    const trips = [trip("a", 0, 50, 2), trip("b", 20, 80, 8), trip("c", 40, 99, 2)];
    const asked = { arriveBy: "false", numItineraries: "0" };
    expect((await compare(trips, [])).asked).toEqual({
      ...{ ...asked, time: iso(12), searchWindow: String(9 * 60) },
    });
    expect((await compare(trips, [], 15)).asked).toMatchObject({ time: iso(15) });
  });

  it("searches twice when the long walks are too far apart for one search window", async () => {
    const windows: Array<[string | null, string | null]> = [];
    const day = [trip("a", 20, 80, 8), trip("b", 60, 99, 8), trip("c", 800, 860, 8)];
    const late = trip("late", 799, 860, 2);
    const shown = await withoutPointlessWalks(day, new URLSearchParams(), undefined, async (q) => {
      windows.push([q.get("time"), q.get("searchWindow")]);
      return { itineraries: [late] };
    });
    expect(windows).toEqual([
      [iso(20), String(41 * 60)],
      [iso(792), String(9 * 60)],
    ]);
    expect(shown).toEqual([...day.slice(0, 2), late]);
  });

  it("brings back only what the page may show", async () => {
    const walk = trip("walk", 2, 60, 8);
    // left before the time asked for, or on the page before this one
    expect((await compare([walk], [plain], 1)).ids).toEqual(["walk2"]);
    expect((await compare([walk], [plain], null)).ids).toEqual(["walk2"]);
    // arrives too late
    const late = trip("late", 2, 61, 2);
    expect((await compare([walk], [late], 61, { arriveBy: "true" })).ids).toEqual(["late2"]);
    expect((await compare([walk], [late], 60, { arriveBy: "true" })).ids).toEqual(["walk2"]);
    // has gone by now
    const by = [60, { arriveBy: "true" }] as const;
    expect((await compare([walk], [plain], ...by, T0)).ids).toEqual(["plain0"]);
    expect((await compare([walk], [plain], ...by, T0 + 60_000)).ids).toEqual(["walk2"]);
  });
});

describe("fillTransfers", () => {
  const walkOf = async (it: MotisItinerary, valhalla: FakeValhalla) =>
    (await fillTransfers(valhalla, [it]))[0]?.legs[1] as MotisLeg;

  it("gives a walk between two stops its way and length, asked for once, and keeps its time", async () => {
    const valhalla = new FakeValhalla([]);
    const [from, to] = stops(48.1, 240);
    const it = trip("t", 0, 60, 5, { from, to });
    const [first, second] = await fillTransfers(valhalla, [it, it]);
    const walk = first?.legs[1] as MotisLeg;
    expect(walk.distance).toBe(240);
    expect(walk.duration).toBe(300);
    expect(decodePolyline(walk.legGeometry.points, 6).map((p) => p[0])).toEqual([
      9,
      expect.closeTo((9 + to.lon) / 2, 5),
      expect.closeTo(to.lon, 5),
    ]);
    expect(second).toEqual(first);
    expect(first?.legs[0]).toBe(it.legs[0]);
    await fillTransfers(valhalla, [it]);
    expect(valhalla.calls).toEqual(["route pedestrian"]);
  });

  it("leaves platforms, stops of one station and ways too long for the walk's time alone", async () => {
    const valhalla = new FakeValhalla([]);
    const line = async ([from, to]: readonly [MotisPlace, MotisPlace]) =>
      (await walkOf(trip("t", 0, 60, 2, { from, to }), valhalla)).legGeometry.points;
    expect(await line(stops(48.2, 20))).toBe("straight");
    expect(await line(stops(48.2, 100, { parentId: "p" }))).toBe("straight");
    expect(valhalla.calls).toEqual([]);
    expect(await line(stops(48.2, 400))).toBe("straight");
    expect(valhalla.calls).toEqual(["route pedestrian"]);
  });

  it("keeps the trip when Valhalla fails", async () => {
    const valhalla = new FakeValhalla([]);
    valhalla.route = async () => {
      throw new Error("down");
    };
    const [from, to] = stops(48.3, 240);
    const it = trip("t", 0, 60, 5, { from, to });
    expect(await walkOf(it, valhalla)).toEqual(it.legs[1]);
  });

  it("routes while the choice is open but waits only for the walks of trips that stay", async () => {
    const [a, b] = stops(48.6, 240);
    const kept = trip("kept", 0, 60, 5, { from: a, to: b });
    const dropped = trip("dropped", 0, 60, 5, { from: b, to: a });
    const valhalla = new FakeValhalla([]);
    const route = valhalla.route.bind(valhalla);
    const chosen = new Promise<MotisItinerary[]>((choose) => {
      valhalla.route = (from, to, costing) => {
        if (from === a) return route(from, to, costing);
        // The choice arrives while the other walk is still missing.
        choose([kept]);
        return new Promise(() => {});
      };
    });
    // Neither walk can time out.
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(new AbortController().signal);
    try {
      const trips = await fillTransfers(valhalla, [kept, dropped], chosen);
      expect(trips).toHaveLength(1);
      expect(trips[0]?.legs[1]).toMatchObject({ from: a, to: b, distance: 240 });
      expect(valhalla.calls).toEqual(["route pedestrian"]);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe("fillTransfers", () => {
  it("doesn't keep a plan waiting for a way", async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    try {
      const valhalla = new FakeValhalla([]);
      valhalla.route = () => new Promise(() => {});
      const [from, to] = stops(48.4, 240);
      const it = trip("t", 0, 60, 5, { from, to });
      const filled = fillTransfers(valhalla, [it]);
      limit.abort();
      expect((await filled)[0]?.legs).toEqual(it.legs);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe("plan with walks between stops", () => {
  const from = { lat: 50.5, lon: 7 };
  const to = offset(from, 0, 8000);
  const near = { stopId: "s", name: "S", ...offset(from, 0, 300), modes: ["BUS"] };
  const last = { stopId: "e", name: "E", ...offset(to, 0, 240), modes: ["BUS"] };
  /** The questions to MOTIS (with our walks?) and the trips of the answer. */
  const ask = async (walks: MotisItinerary, more = {}) => {
    const asked: string[] = [];
    const motis = new FakeMotis([near, last], () => {
      const routed = motis.lastPlan?.query.get("useRoutedTransfers") ?? "";
      asked.push(routed);
      return { direct: [], itineraries: [routed === "true" ? walks : trip("plain", 0, 60, 2)] };
    });
    const valhalla = new FakeValhalla([near, last]);
    const query = {
      ...{ fromPlace: `${from.lat},${from.lon}`, toPlace: `${to.lat},${to.lon}`, time: iso(-5) },
      ...{ directModes: "WALK", ...more },
    };
    const deps = { motis: motis.asMotis(), valhalla, maxPrePostS: 1800, maxDirectS: 7200 };
    const res = await plan(deps, new URLSearchParams(query));
    return { asked, start: res.itineraries.map((it) => it.legs[0]?.tripId) };
  };

  it("asks again without them only for a trip with a long one", async () => {
    expect(await ask(trip("walk", 0, 60, 3))).toEqual({ asked: ["true"], start: ["walk0"] });
    expect(await ask(trip("walk", 0, 60, 8))).toEqual({
      asked: ["true", "false"],
      start: ["plain0"],
    });
  });

  it("doesn't use them in a wheelchair: nobody checked them for steps", async () => {
    const { asked, start } = await ask(trip("walk", 0, 60, 8), { pedestrianProfile: "WHEELCHAIR" });
    expect({ asked, start }).toEqual({ asked: ["false"], start: ["plain0"] });
  });

  it("doesn't route a change that the plan can already drop on a later page", async () => {
    const [a, b] = stops(48.5, 240);
    const change = trip("change", 0, 60, 4, { from: a, to: b });
    const direct = trip("direct", 0, 61, 0, { changes: 0 });
    direct.legs = [
      { ...(direct.legs[0] as MotisLeg), endTime: direct.endTime, duration: direct.duration },
    ];
    const motis = new FakeMotis([near, last], () => ({
      direct: [],
      itineraries: [change, direct],
    }));
    motis.departures = async (_, departures) => departures.map(() => []);
    const valhalla = new FakeValhalla([near, last]);
    const result = await plan(
      { motis: motis.asMotis(), valhalla, maxPrePostS: 1800, maxDirectS: 7200 },
      new URLSearchParams({
        fromPlace: `${from.lat},${from.lon}`,
        toPlace: `${to.lat},${to.lon}`,
        time: iso(-5),
        pageCursor: `LATER|${T0 / 1000}`,
        missedChanges: "true",
      }),
    );
    expect(result.itineraries).toEqual([direct]);
    expect(valhalla.calls).not.toContain("route pedestrian");
  });
});
