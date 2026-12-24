import { describe, expect, it } from "vitest";
import { onCall, pageOf, withLongWalks, worthWalking } from "../src/longwalks.ts";
import type { MotisItinerary, MotisLeg, MotisPlan, PlanOffset } from "../src/motis.ts";
import { plan } from "../src/plan.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const DAY = "2026-12-28T";
const at = (hhmm: string) => Date.parse(`${DAY}${hhmm}:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/** A trip: walk to the first stop, one ride, 4 min on foot at the end. */
function trip(
  start: string,
  end: string,
  walkMin: number,
  { transfers = 0, headsign = "Reutlingen", mode = "BUS", stopId = "a" } = {},
): MotisItinerary {
  const leg = (m: string, s: number, e: number, from: object, to: object): MotisLeg => ({
    mode: m,
    from: { name: "stop", lat: 0, lon: 0, ...from },
    to: { name: "stop", lat: 0, lon: 0, ...to },
    duration: (e - s) / 1000,
    startTime: iso(s),
    endTime: iso(e),
    scheduledStartTime: iso(s),
    scheduledEndTime: iso(e),
    realTime: false,
    legGeometry: { points: "", precision: 6, length: 0 },
  });
  const [s, e] = [at(start), at(end)];
  const board = s + walkMin * 60_000;
  const alight = e - 4 * 60_000;
  return {
    duration: (e - s) / 1000,
    startTime: iso(s),
    endTime: iso(e),
    transfers,
    legs: [
      leg("WALK", s, board, { name: "START" }, { stopId }),
      { ...leg(mode, board, alight, { stopId }, { stopId: "z" }), headsign },
      leg("WALK", alight, e, { stopId: "z" }, { name: "END" }),
    ],
  };
}
const times = (its: MotisItinerary[]) =>
  its.map((i) => `${i.startTime.slice(11, 16)}-${i.endTime.slice(11, 16)}`);

describe("longer walks", () => {
  it.each([
    { why: "an hour earlier for 16 min more on foot", far: ["10:15", "11:35"], kept: true },
    { why: "5 min earlier for 16 min more on foot", far: ["11:13", "12:30"], kept: false },
    { why: "waiting all night to be there 25 min earlier", far: ["01:00", "12:10"], kept: false },
  ])("$why: $kept", ({ far: [a = "", b = ""], kept }) => {
    const plain = [trip("11:18", "12:35", 9)];
    expect(worthWalking(plain, [trip(a, b, 25)])).toHaveLength(kept ? 2 : 1);
  });

  it("offers a walk to a bus that runs next to one that has to be called", () => {
    const far = trip("08:18", "09:38", 25);
    const near = (o: object) => trip("08:18", "09:38", 9, { transfers: 1, ...o });
    expect(worthWalking([near({})], [far])).toHaveLength(1);
    expect(worthWalking([near({ headsign: "Rufbus A26" })], [far])).toHaveLength(2);
    expect(worthWalking([near({ mode: "ODM" })], [far])).toHaveLength(2);
  });

  it("knows lines that have to be called by their names", () => {
    const called = (headsign: string) => onCall(trip("08:00", "09:00", 5, { headsign }));
    expect(
      ["Rufbus A26", "Taxibus", "Soest, AST-Zielgebiet", "74ALT", "Bedarfsverkehr"].map(called),
    ).toEqual([true, true, true, true, true]);
    expect(["U Alt-Tegel (Berlin)", "Berufsschule", "Hastedt"].map(called)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("ends a page sooner when there are too many, and the next goes on from there", () => {
    const res = (its: MotisItinerary[]): MotisPlan => ({
      direct: [],
      itineraries: its,
      previousPageCursor: `EARLIER|${at("06:00") / 1000}`,
      nextPageCursor: `LATER|${at("20:00") / 1000}`,
    });
    const plain = res([trip("06:30", "07:30", 9), trip("18:30", "19:30", 9)]);
    const far = Array.from({ length: 9 }, (_, i) =>
      trip(`${String(i + 8).padStart(2, "0")}:00`, `${String(i + 9).padStart(2, "0")}:00`, 25),
    );
    const cut = (query: string) => {
      const page = pageOf(plain, new URLSearchParams(query));
      return page && withLongWalks(plain, { page, trips: far });
    };
    const first = cut("");
    expect(times(first?.itineraries ?? [])).toHaveLength(7);
    expect(times(first?.itineraries ?? []).at(-1)).toBe("13:00-14:00");
    expect(first?.nextPageCursor).toBe(`LATER|${at("14:00") / 1000}`);
    expect(first?.previousPageCursor).toBe(plain.previousPageCursor);
    // back in time (arrive by): the trips nearest to the time asked for stay
    const by = cut("arriveBy=true");
    expect(times(by?.itineraries ?? [])[0]).toBe("11:00-12:00");
    expect(times(by?.itineraries ?? []).at(-1)).toBe("18:30-19:30");
    expect(by?.previousPageCursor).toBe(`EARLIER|${at("11:01") / 1000}`);
    expect(by?.nextPageCursor).toBe(plain.nextPageCursor);
  });

  it("asks MOTIS a second time with long walks charged twice, and shows their real times", async () => {
    const O = { lat: 48.2349, lon: 9.4022 };
    const X = offset(O, 25_000, 0);
    const stops = [
      { stopId: "near", name: "near", ...offset(O, 0, 600), modes: ["BUS"] },
      // 25 min on foot
      { stopId: "far", name: "far", ...offset(O, 1800, 0), modes: ["BUS"] },
      { stopId: "z", name: "z", ...offset(X, 0, 240), modes: ["BUS"] },
    ];
    const asked: Array<{ query: URLSearchParams; from: PlanOffset[] }> = [];
    const motis = new FakeMotis(stops, () => ({ direct: [], itineraries: [] }));
    motis.plan = async (query, from) => {
      asked.push({ query, from });
      const cursors = {
        previousPageCursor: `EARLIER|${at("08:00") / 1000}`,
        nextPageCursor: `LATER|${at("13:00") / 1000}`,
      };
      // 35 charged minutes are 25 real ones; the early trip starts at 07:25, before the page
      const long = [trip("08:08", "09:38", 35, { stopId: "far" })];
      const early = trip("07:15", "08:45", 35, { stopId: "far" });
      return query.get("numItineraries") === "0"
        ? { direct: [], itineraries: [early, ...long] }
        : { direct: [], itineraries: [trip("11:18", "12:35", 9, { stopId: "near" })], ...cursors };
    };
    const valhalla = new FakeValhalla(stops);
    const deps = { motis: motis.asMotis(), valhalla, maxPrePostS: 1800, maxDirectS: 7200 };
    const ask = (more: Record<string, string>) =>
      plan(
        deps,
        new URLSearchParams({
          fromPlace: `${O.lat},${O.lon}`,
          toPlace: `${X.lat},${X.lon}`,
          time: `${DAY}08:00:00Z`,
          ...more,
        }),
      );
    const res = await ask({});
    expect(asked[1]?.from).toEqual([
      { stopId: "near", duration: 540, mode: "WALK" },
      { stopId: "far", duration: 35 * 60, mode: "WALK" },
    ]);
    // 30 min more before the page: a 45 min walk counts as 75
    expect(asked[1]?.query.get("time")).toBe(`${DAY}07:30:00Z`);
    expect(asked[1]?.query.get("searchWindow")).toBe(String(5.5 * 3600));
    expect(times(res.itineraries)).toEqual(["08:18-09:38", "11:18-12:35"]);
    expect(res.itineraries[0]?.legs[0]).toMatchObject({ duration: 1500, distance: 1800 });
    // only the plain search for the duration on the app's tab, and in a wheelchair
    for (const [name, value] of [
      ["numItineraries", "1"],
      ["pedestrianProfile", "WHEELCHAIR"],
    ] as const) {
      asked.length = 0;
      expect(times((await ask({ [name]: value })).itineraries)).toEqual(["11:18-12:35"]);
      expect(asked).toHaveLength(1);
    }
  });
});
