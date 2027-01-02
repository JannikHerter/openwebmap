import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onCall, worthWalking } from "../src/longwalks.ts";
import type { MotisItinerary, MotisLeg, PlanOffset, Turn } from "../src/motis.ts";
import { plan } from "../src/plan.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

/** "08:18", or a day in January: "4 05:30". */
const at = (t: string) => {
  const [, day, hhmm] = /^(?:(\d) )?(.*)$/.exec(t) ?? [];
  return Date.parse(`${day ? `2027-01-0${day}` : "2026-12-28"}T${hhmm}:00Z`);
};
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
    expect(worthWalking(plain, [trip(a, b, 25)])).toHaveLength(kept ? 1 : 0);
  });

  it("offers a walk to a bus that runs next to one that has to be called", () => {
    const far = trip("08:18", "09:38", 25);
    const near = (o: object) => trip("08:18", "09:38", 9, { transfers: 1, ...o });
    expect(worthWalking([near({})], [far])).toHaveLength(0);
    expect(worthWalking([near({ headsign: "Rufbus A26" })], [far])).toHaveLength(1);
    expect(worthWalking([near({ mode: "ODM" })], [far])).toHaveLength(1);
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
});

describe("plans with longer walks", () => {
  const O = { lat: 48.2349, lon: 9.4022 };
  const X = offset(O, 25_000, 0);
  // 9 and 25 min on foot from the start, 4 min from the destination
  const stops = [
    { stopId: "near", name: "near", ...offset(O, 0, 600), modes: ["BUS"] },
    { stopId: "far", name: "far", ...offset(O, 1800, 0), modes: ["BUS"] },
    { stopId: "z", name: "z", ...offset(X, 0, 240), modes: ["BUS"] },
  ];

  /**
   * A MOTIS with these buses ([board, alight]) that covers the `page` asked for, or the
   * search window; `plan` asks for one more page with a cursor.
   */
  function setup(near: string[][], far: string[][], first: [string, string]) {
    const asked: Array<{ query: URLSearchParams; from: PlanOffset[]; inLine: boolean }> = [];
    const motis = new FakeMotis(stops, () => ({ direct: [], itineraries: [] }));
    const turn: Turn = (ask) => ask();
    /** The first trips of each plan, which the apps show before it is ready. */
    const early: Array<{ trips: string[]; cursor: string | undefined }> = [];
    let page = first;
    motis.plan = async (query, from, _to, _signal, waits) => {
      asked.push({ query, from, inLine: waits === turn });
      const arriveBy = query.get("arriveBy") === "true";
      const long = query.get("numItineraries") === "0";
      const time = Date.parse(query.get("time") ?? "");
      const span = Number(query.get("searchWindow")) * 1000;
      const [lo, hi] = long
        ? arriveBy
          ? [time - span, time + 60_000]
          : [time, time + span]
        : [at(page[0]), at(page[1])];
      const itineraries = [
        ...near.map((t) => ["near", ...t] as const),
        ...far.map((t) => ["far", ...t] as const),
      ].flatMap(([stopId, board = "", alight = ""]) => {
        const o = from.find((f) => f.stopId === stopId);
        if (!o) return [];
        const start = iso(at(board) - o.duration * 1000);
        const end = iso(at(alight) + 240_000);
        const t = Date.parse(arriveBy ? end : start);
        const it = trip("08:00", "09:00", 5, { stopId });
        const [walk, ride, last] = it.legs as [MotisLeg, MotisLeg, MotisLeg];
        const [b, a] = [iso(at(board)), iso(at(alight))];
        return t >= lo && t < hi
          ? {
              ...it,
              startTime: start,
              endTime: end,
              legs: [
                { ...walk, duration: o.duration, startTime: start, endTime: b },
                { ...ride, startTime: b, endTime: a },
                { ...last, duration: 240, startTime: a, endTime: end },
              ],
            }
          : [];
      });
      return {
        direct: [],
        itineraries,
        previousPageCursor: `EARLIER|${lo / 1000}`,
        nextPageCursor: `LATER|${hi / 1000}`,
      };
    };
    const ask = (more: Record<string, string> = {}, at?: [string, string], now?: string) => {
      page = at ?? first;
      return plan(
        {
          motis: motis.asMotis(),
          turn,
          valhalla: new FakeValhalla(stops),
          maxPrePostS: 1800,
          maxDirectS: 7200,
          ...(now ? { now: () => new Date(time(now)) } : {}),
          early: (res) =>
            early.push({ trips: times(res.itineraries), cursor: res.previousPageCursor }),
        },
        new URLSearchParams({
          fromPlace: `${O.lat},${O.lon}`,
          toPlace: `${X.lat},${X.lon}`,
          ...more,
        }),
      );
    };
    return { asked, early, motis, ask };
  }
  const time = (t: string) => iso(at(t));
  const hourly = (n: number, from: number, mm: string) =>
    Array.from({ length: n }, (_, i) => [`${from + i}:${mm}`, `${from + i + 1}:${mm}`]);

  it("charges long walks twice, and shows their real times", async () => {
    // (the one at 08:20 can't be reached any more)
    const { asked, ask } = setup(
      [["11:27", "12:31"]],
      [
        ["08:20", "09:14"],
        ["08:43", "09:34"],
      ],
      ["08:00", "13:00"],
    );
    const res = await ask({ time: time("08:00") });
    expect(asked[1]?.from).toEqual([
      { stopId: "near", duration: 540, mode: "WALK" },
      { stopId: "far", duration: 35 * 60, mode: "WALK" },
    ]);
    // without the walks between stops: MOTIS would drop trips for ones that walk even more
    expect(asked.map((a) => a.query.get("useRoutedTransfers"))).toEqual(["true", "false"]);
    // one change more than the plain trips have
    expect(asked[1]?.query.get("maxTransfers")).toBe("1");
    expect(times(res.itineraries)).toEqual(["08:18-09:38", "11:18-12:35"]);
    expect(res.itineraries[0]?.legs[0]).toMatchObject({ duration: 1500, distance: 1800 });
    // only the plain search for the duration on the app's tab, and in a wheelchair
    for (const [name, value] of [
      ["numItineraries", "1"],
      ["pedestrianProfile", "WHEELCHAIR"],
    ] as const) {
      asked.length = 0;
      const plain = await ask({ time: time("08:00"), [name]: value });
      expect(times(plain.itineraries)).toEqual(["11:18-12:35"]);
      expect(asked).toHaveLength(1);
    }
  });

  describe("next to the search for trips without pointless walks", () => {
    /** The plain trip has 10 min on foot to another stop, which that search looks at. */
    function sideBySide(without: Partial<MotisItinerary>) {
      const s = setup([["11:27", "12:31"]], [["08:43", "09:34"]], ["08:00", "13:00"]);
      const answer = s.motis.plan;
      const waiting = { open: () => {} };
      const open = new Promise<void>((done) => {
        waiting.open = done;
      });
      const longer = { seen: () => {} };
      const seen = new Promise<void>((done) => {
        longer.seen = done;
      });
      s.motis.plan = async (query, from, to, signal, turn) => {
        const res = await answer(query, from, to, signal, turn);
        const [it] = res.itineraries;
        if (query.get("numItineraries") !== "0" && it) {
          const bus = it.legs[1] as MotisLeg;
          const walk = {
            ...bus,
            mode: "WALK",
            duration: 600,
            from: { ...bus.from, name: "A", stopId: "a" },
            to: { ...bus.to, name: "B", stopId: "b", lat: bus.to.lat + 0.005 },
          };
          return { ...res, itineraries: [{ ...it, legs: it.legs.toSpliced(2, 0, walk) }] };
        }
        if (query.has("maxTransfers")) {
          longer.seen();
          return res;
        }
        await open;
        return { ...res, itineraries: res.itineraries.map((i) => ({ ...i, ...without })) };
      };
      return { ...s, seen, open: waiting.open };
    }
    const changes = (asked: Array<{ query: URLSearchParams }>) =>
      asked.flatMap((a) => a.query.get("maxTransfers") ?? []);

    it("looks for longer walks meanwhile, once", async () => {
      const { asked, ask, seen, open } = sideBySide({});
      const res = ask({ time: time("08:00") });
      await seen;
      open();
      expect(times((await res).itineraries)).toEqual(["08:18-09:38", "11:18-12:35"]);
      expect(changes(asked)).toEqual(["1"]);
      expect(asked.every((a) => a.inLine)).toBe(true);
    });

    it("looks for them again if that finds trips with more changes", async () => {
      const { asked, ask, seen, open } = sideBySide({
        transfers: 1,
        startTime: time("11:17"),
      });
      const res = ask({ time: time("08:00") });
      await seen;
      open();
      expect(times((await res).itineraries)).toEqual(["08:18-09:38", "11:18-12:35", "11:18-12:35"]);
      expect(changes(asked)).toEqual(["1", "2"]);
    });
  });

  it("offers no trip twice or not at all where a page ends", async () => {
    const { ask } = setup(
      [
        ["18:27", "19:34"],
        ["19:27", "20:34"],
      ],
      [["18:50", "19:20"]],
      ["18:00", "20:00"],
    );
    const q = { time: time("18:00") };
    const one = times((await ask(q)).itineraries);
    expect(one).toEqual(["18:18-19:38", "18:25-19:24", "19:18-20:38"]);
    const first = await ask(q, ["18:00", "18:19"]);
    const second = await ask({ ...q, pageCursor: `LATER|${at("18:19") / 1000}` }, [
      "18:19",
      "20:00",
    ]);
    expect([...times(first.itineraries), ...times(second.itineraries)]).toEqual(one);
  });

  it("doesn't drop a walk for a bus that an on-call one hides", async () => {
    const { motis, ask } = setup([["08:25", "09:30"]], [["08:40", "09:28"]], ["08:00", "10:00"]);
    const answer = motis.plan;
    const called = trip("08:21", "09:24", 9, { mode: "ODM", stopId: "near" });
    motis.plan = async (query, from, to) => {
      const res = await answer(query, from, to);
      return query.get("numItineraries") === "0" ? res : { ...res, itineraries: [called] };
    };
    const res = await ask({ time: time("08:00") });
    expect(times(res.itineraries)).toEqual(["08:15-09:32", "08:21-09:24"]);
  });

  it("looks through a page of days, and ends it where it found something", async () => {
    // Saturday afternoon to Monday noon, and a bus from the next village early on Monday
    const { ask } = setup(
      [["4 11:09", "4 12:00"]],
      [["4 05:55", "4 06:46"]],
      ["2 14:00", "4 12:00"],
    );
    const res = await ask({ time: time("2 14:00") });
    expect(times(res.itineraries)).toEqual(["05:30-06:50"]);
    // the one at 11:00 is on the next page
    expect(res.nextPageCursor).toBe(`LATER|${at("4 08:00") / 1000}`);
  });

  it("ends a page sooner when there are too many, and the next goes on from there", async () => {
    const { ask } = setup(
      [
        ["06:39", "07:26"],
        ["18:39", "19:26"],
      ],
      hourly(9, 10, "25"),
      ["06:00", "20:00"],
    );
    const res = await ask({ time: time("06:00") });
    expect(times(res.itineraries)).toEqual([
      "06:30-07:30",
      ...hourly(6, 10, "00").map(([a, b]) => `${a}-${String(b).replace(":00", ":29")}`),
    ]);
    expect(res.nextPageCursor).toBe(`LATER|${at("16:00") / 1000}`);
    // back in time (arrive by): the trips nearest to the time asked for stay
    const by = await ask({ time: time("19:59"), arriveBy: "true" });
    expect(times(by.itineraries)).toHaveLength(7);
    expect(times(by.itineraries).at(-1)).toBe("18:30-19:30");
    // (the walk at 18:00 isn't worth it next to that)
    expect(by.previousPageCursor).toBe(`EARLIER|${at("12:30") / 1000}`);
  });

  describe("to be there by a time", () => {
    // (they leave 9 min, those with the longer walk 25 min before the bus)
    const near = [
      ["06:39", "07:26"],
      ["08:09", "09:26"],
      ["08:39", "09:56"],
      ["10:39", "11:26"],
    ];
    const by = { time: time("12:00"), arriveBy: "true" };

    it("leaves out the trips that have gone, and Earlier goes on with them", async () => {
      const { ask, early } = setup(near, [], ["06:00", "12:01"]);
      // (who leaves this minute can still catch it)
      const res = await ask({ ...by, missedChanges: "true" }, undefined, "08:30");
      expect(times(res.itineraries)).toEqual(["08:30-10:00", "10:30-11:30"]);
      expect(res.itineraries.map((it) => it.recommended)).toEqual([undefined, true]);
      const cursor = res.previousPageCursor ?? "";
      expect(cursor).toBe(`EARLIER|${at("09:31") / 1000}`);
      expect(early).toEqual([{ trips: ["08:30-10:00", "10:30-11:30"], cursor }]);
      const earlier = await ask({ ...by, pageCursor: cursor }, ["06:00", "09:31"], "08:30");
      expect(times(earlier.itineraries)).toEqual(["06:30-07:30", "08:00-09:30"]);
      const wheelchair = { ...by, pedestrianProfile: "WHEELCHAIR" };
      expect(times((await ask(wheelchair, undefined, "08:30")).itineraries)).toEqual([
        "08:30-10:00",
        "10:30-11:30",
      ]);
    });

    it("finds none when all have gone, and all for a time that is over", async () => {
      const { ask, early } = setup(near, [], ["06:00", "12:01"]);
      const late = await ask(by, undefined, "11:50");
      expect([late.itineraries, early]).toEqual([[], []]);
      expect(late.previousPageCursor).toBe(`EARLIER|${at("11:31") / 1000}`);
      expect((await ask(by, undefined, "12:00")).itineraries).toHaveLength(4);
    });

    it("leaves none out of a trip that leaves at a time", async () => {
      const { ask } = setup(near, [], ["06:00", "12:01"]);
      expect((await ask({ time: time("06:00") }, undefined, "11:50")).itineraries).toHaveLength(4);
    });

    it("offers a longer walk next to a trip that has gone, not one that has gone itself", async () => {
      const far = [
        ["08:20", "09:00"],
        ["09:25", "10:10"],
      ];
      const { ask } = setup(near.slice(0, 3), far, ["06:00", "12:01"]);
      const res = await ask(by, undefined, "08:31");
      expect(times(res.itineraries)).toEqual(["09:00-10:14"]);
    });

    it("has a trip on Earlier that has gone and arrives after one that can be caught", async () => {
      const { ask } = setup(
        [
          ["08:09", "11:26"],
          ["09:39", "10:26"],
        ],
        [],
        ["06:00", "12:01"],
      );
      const res = await ask(by, undefined, "09:00");
      expect(times(res.itineraries)).toEqual(["09:30-10:30"]);
      expect(res.previousPageCursor).toBe(`EARLIER|${at("11:31") / 1000}`);
    });
  });

  describe("when MOTIS is slow", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const c = new AbortController();
        setTimeout(() => c.abort(new DOMException("too slow", "TimeoutError")), ms);
        return c.signal;
      });
      vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    /** MOTIS takes this long for the plain search, and for those for longer walks. */
    const slow = (plainMs: number, longMs: number, until = "13:00") => {
      const s = setup([["11:27", "12:31"]], [["08:43", "09:34"]], ["08:00", until]);
      const answer = s.motis.plan;
      s.motis.plan = async (query, from, to) => {
        const res = answer(query, from, to);
        const ms = query.get("numItineraries") === "0" ? longMs : plainMs;
        await new Promise((done) => setTimeout(done, ms));
        return res;
      };
      return s;
    };

    it("doesn't keep a plan waiting for them, nor MOTIS searching", async () => {
      const { asked, ask } = slow(1500, 60_000);
      const res = ask({ time: time("08:00") });
      await vi.advanceTimersByTimeAsync(4_500);
      expect(times((await res).itineraries)).toEqual(["11:18-12:35"]);
      expect(asked[1]?.query.get("timeout")).toBe("3");
    });

    it("doesn't look for them after a slow plain search", async () => {
      const { asked, ask } = slow(2500, 0);
      const res = ask({ time: time("08:00") });
      await vi.advanceTimersByTimeAsync(2_500);
      expect(times((await res).itineraries)).toEqual(["11:18-12:35"]);
      expect(asked).toHaveLength(1);
    });

    it("looks for them where the plain search took long because little runs", async () => {
      // (a page of ten days: they are looked for in the first one)
      const { ask } = slow(6000, 100, "7 08:00");
      const res = ask({ time: time("08:00") });
      await vi.advanceTimersByTimeAsync(6_500);
      expect(times((await res).itineraries)).toEqual(["08:18-09:38", "11:18-12:35"]);
    });

    it("looks at one day only after a slow search, at the others after a quick one", async () => {
      for (const [plainMs, days] of [
        [2000, 6],
        [6000, 1],
      ] as const) {
        const { asked, motis, ask } = setup([["11:27", "12:31"]], [], ["08:00", "2 08:00"]);
        const answer = motis.plan;
        motis.plan = async (query, from, to) => {
          const wait = query.get("numItineraries") === "0" ? 0 : plainMs;
          await new Promise((done) => setTimeout(done, wait));
          return answer(query, from, to);
        };
        const res = ask({ time: time("08:00") });
        await vi.advanceTimersByTimeAsync(plainMs + 100);
        expect((await res).itineraries).toHaveLength(1);
        const starts = asked.slice(1).map((a) => Date.parse(a.query.get("time") ?? ""));
        const last = Math.max(...starts) - Math.min(...starts);
        expect(Math.floor(last / (21 * 3600_000)) + 1).toBe(days);
      }
    });

    it("gives the searches after a slow first one 30 % of its time", async () => {
      for (const [plainMs, doneMs, timeout] of [
        [2000, 4000, null],
        [6000, 7800, "2"],
      ] as const) {
        const { asked, motis, ask } = setup([["11:27", "12:31"]], [], ["08:00", "13:00"]);
        const answer = motis.plan;
        motis.plan = async (query, from, to) => {
          const first = query.get("useRoutedTransfers") === "true";
          const res = await answer(query, from, to);
          // (a walk of 10 minutes to another stop: that is looked at without the walks)
          const bus = res.itineraries[0]?.legs[1];
          if (first && bus)
            res.itineraries[0]?.legs.splice(2, 0, {
              ...bus,
              mode: "WALK",
              duration: 600,
              from: { ...bus.from, name: "A", stopId: "a" },
              to: { ...bus.to, name: "B", stopId: "b", lat: bus.to.lat + 0.005 },
            });
          await new Promise((done) => setTimeout(done, first ? plainMs : 2000));
          return res;
        };
        let done = 0;
        const began = Date.now();
        const res = ask({ time: time("08:00"), numItineraries: "1" }).then((r) => {
          done = Date.now() - began;
          return r;
        });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(times((await res).itineraries)).toEqual(["11:18-12:35"]);
        expect(done).toBe(doneMs);
        expect(asked.map((a) => a.query.get("timeout"))).toEqual([null, timeout]);
      }
    });
  });
});
