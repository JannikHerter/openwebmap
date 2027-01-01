import { describe, expect, it } from "vitest";
import { NONE, readTripUpdates } from "../src/gtfs-rt.ts";
import { mergeTrip, type PatternLine, type TripLine, TripsRecorder } from "../src/trips.ts";
import { archive, type FakeStop, fakeFeed, fakeService, MIN, T0 } from "./fakes.ts";

const S0 = T0 / 1000;

describe("readTripUpdates", () => {
  it("reads times, delays (also early ones), skipped stops and cancellations", () => {
    const { timestamp, trips } = readTripUpdates(
      fakeFeed(S0, [
        {
          trip: "t1",
          stops: [
            { seq: 1, id: "A", dep: [S0 + 60, -45] },
            { seq: 2, id: "B", skipped: true },
            { seq: 3, id: "C", arr: [S0 + 300, 120], dep: [S0 + 330, 90] },
          ],
        },
        { trip: "t2", rel: 3, stops: [] },
        // a dial-a-ride bus for one passenger, in the ways feeds say it (added, unscheduled, new)
        ...[1, 2, 8].map((rel) => ({ trip: `t3-${rel}`, rel, stops: [{ id: "A" }] })),
      ]),
    );
    expect(timestamp).toBe(S0);
    expect(trips.map((t) => [t.trip, t.date, t.route, t.rel])).toEqual([
      ["t1", "20261224", "line 1", 0],
      ["t2", "20261224", "line 1", 3],
    ]);
    expect(trips[0]?.stops).toEqual(["1 A", "2 B", "3 C"]);
    expect(trips[0]?.skipped).toEqual([1]);
    expect([...(trips[0]?.times ?? [])]).toEqual([
      ...[NONE, NONE, S0 + 60, -45],
      ...[NONE, NONE, NONE, NONE],
      ...[S0 + 300, 120, S0 + 330, 90],
    ]);
  });
});

const trip = (stops: FakeStop[]) => {
  const [t] = readTripUpdates(fakeFeed(S0, [{ trip: "t", stops }])).trips;
  if (!t) throw new Error("no trip");
  return t;
};
const arrivals = (t: { times: Int32Array }) => [...t.times].filter((_, i) => i % 4 === 0);

describe("mergeTrip", () => {
  it("keeps the stops a feed leaves out once they are passed", () => {
    const old = trip([
      { seq: 1, id: "A", arr: [10, 0] },
      { seq: 2, id: "B", arr: [20, 0] },
      { seq: 3, id: "C", arr: [30, 0] },
    ]);
    const merged = mergeTrip(old, trip([{ seq: 3, id: "C", arr: [35, 5] }]), 0);
    expect(merged.stops).toEqual(["1 A", "2 B", "3 C"]);
    expect(arrivals(merged)).toEqual([10, 20, 35]);
    // a stop it didn't mention before, in its place
    const other = mergeTrip(old, trip([{ seq: 4, id: "D", arr: [40, 0] }]), 0);
    expect(other.stops).toEqual(["1 A", "2 B", "3 C", "4 D"]);
  });

  it("puts two lines of a trip together, with the forecasts of both", () => {
    const [A, B, C] = [1, 2, 3].map((seq) => ({ seq, arr: [seq * 10, 0] as [number, number] }));
    const all = [A, B, C] as FakeStop[];
    const merged = mergeTrip(trip(all), { ...trip(all.slice(1)), ahead: [[0, 30]] }, 5);
    expect(merged.ahead).toEqual([
      [0, 5],
      [2, 30],
    ]);
  });

  it("doesn't take a stop's id for its place when the feed has no sequence numbers", () => {
    const stops = (...ids: number[]) => trip(ids.map((id) => ({ id: String(id), arr: [id, 0] })));
    // another platform for the first stop
    const merged = mergeTrip(stops(100, 200, 300, 400), stops(350, 200, 300, 400), 0);
    expect(merged.stops).toEqual([" 350", " 200", " 300", " 400"]);
  });

  it("finds the right one of a loop's two visits to a stop", () => {
    const old = trip([
      { id: "A", arr: [10, 0] },
      { id: "B", arr: [20, 0] },
      { id: "A", arr: [30, 0] },
    ]);
    expect(arrivals(mergeTrip(old, trip([{ id: "A", arr: [31, 1] }]), 0))).toEqual([10, 20, 31]);
    const all = trip([
      { id: "A", arr: [11, 1] },
      { id: "B", arr: [21, 1] },
      { id: "A", arr: [31, 1] },
    ]);
    expect(arrivals(mergeTrip(old, all, 0))).toEqual([11, 21, 31]);
  });

  it("keeps the times when a trip is cancelled on the way", () => {
    const old = trip([{ seq: 1, id: "A", arr: [10, 0] }]);
    const merged = mergeTrip(old, { ...trip([]), rel: 3 }, 0);
    expect([merged.rel, merged.stops]).toEqual([3, ["1 A"]]);
  });
});

describe("TripsRecorder", () => {
  async function setup(opts?: Parameters<typeof archive>[0]) {
    const a = await archive(opts);
    let feed = fakeFeed(S0, []);
    let version = 0;
    const { service } = fakeService({
      "/internal/gtfs-rt/nl-1": () =>
        new Response(new Uint8Array(feed), { headers: { "last-modified": String(version) } }),
    });
    const recorder = new TripsRecorder(service, "nl-1", a.writer("trips/nl-1"));
    const round = async (min: number, ...trips: Parameters<typeof fakeFeed>[1]) => {
      feed = fakeFeed(S0 + min * 60, trips);
      version++;
      await recorder.record(T0 + min * MIN);
    };
    const lines = async () => (await a.read<PatternLine | TripLine>("trips/nl-1")).flat();
    return { a, recorder, round, lines };
  }
  const at = (min: number, delayMin: number): [number, number] => [S0 + min * 60, delayMin * 60];

  it("writes a trip once, after it ended, with its last times", async () => {
    const { recorder, round, lines } = await setup();
    await round(0, {
      trip: "1",
      stops: [
        { id: "A", dep: at(1, 0) },
        { id: "B", arr: at(8, 0) },
      ],
    });
    await round(5, {
      trip: "1",
      stops: [
        { id: "A", dep: at(2, 1) },
        { id: "B", arr: at(11, 3) },
      ],
    });
    await round(12);
    expect(await lines()).toEqual([]);
    await round(16);
    await round(40);
    await round(80);
    expect(recorder.size).toBe(0);
    expect(await lines()).toEqual([
      { p: 0, route: "line 1", stops: [" A", " B"] },
      {
        trip: "1",
        date: "20261224",
        pattern: 0,
        seen: S0 + 300,
        t: [null, S0 + 120, 540, null],
        d: [null, 60, 120, null],
      },
    ]);
    // the vehicle would tell which driver was where
    expect(JSON.stringify(await lines())).not.toMatch(/4711|XY|e-1/);
  });

  it("tells a forecast its feed dropped from a time that was confirmed", async () => {
    const { recorder, round, lines } = await setup();
    const [A, B, C] = [
      { id: "A", dep: at(1, 0) },
      { id: "B", arr: at(5, 0), dep: at(6, 0) },
      { id: "C", arr: at(20, 0) },
    ];
    await round(0, { trip: "1", stops: [A, B, C] });
    // B was in the feed until minute 4: whether it got there at 5 and left at 6, nobody said
    await round(4, { trip: "1", stops: [B, C] });
    await round(15, { trip: "1", stops: [{ ...C, arr: at(21, 1) }] });
    await round(16, { trip: "1", stops: [{ ...C, arr: at(22, 2) }] });
    await recorder.stop(T0 + 17 * MIN);
    expect((await lines()).at(-1)).toMatchObject({
      seen: S0 + 16 * 60,
      ahead: [
        [1, 60],
        [2, 60],
        [3, 120],
      ],
    });
  });

  it("goes by the feed's clock: a copy can be older than the round that reads it", async () => {
    const a = await archive();
    const [A, B] = [
      { id: "A", arr: at(5, 0) },
      { id: "B", arr: at(20, 0) },
    ] as [FakeStop, FakeStop];
    let feed = fakeFeed(S0, [{ trip: "1", stops: [A, B] }]);
    const { service } = fakeService({ "/internal/gtfs-rt/x": () => new Response(feed) });
    const recorder = new TripsRecorder(service, "x", a.writer("trips/x"));
    // read at minute 6, but it is from minute 0: the vehicle wasn't at A yet
    await recorder.record(T0 + 6 * MIN);
    feed = fakeFeed(S0 + 2 * 60, [{ trip: "1", stops: [B] }]);
    await recorder.record(T0 + 8 * MIN);
    await recorder.stop(T0 + 9 * MIN);
    expect((await a.read("trips/x")).flat().at(-1)).toMatchObject({ seen: S0, ahead: [[0, 300]] });
  });

  it("doesn't take a time for confirmed that the trip is older than, or that is uncertain", async () => {
    const { recorder, round, lines } = await setup();
    const stops: FakeStop[] = [
      { id: "A", arr: [...at(1, 0), 60] },
      { id: "B", arr: at(2, 0) },
      { id: "C", arr: at(5, 0) },
      { id: "D", arr: [...at(9, 0), 60] },
    ];
    // the feed is from minute 6, what it says of the trip from minute 3
    await round(6, { trip: "1", said: S0 + 3 * 60, stops });
    await recorder.stop(T0 + 7 * MIN);
    expect((await lines()).at(-1)).toMatchObject({ seen: S0 + 3 * 60, ahead: [[0, 0]] });
  });

  it("remembers what was a forecast when the feed names no stops for a while", async () => {
    const { recorder, round, lines } = await setup();
    const B = (min: number): FakeStop => ({ id: "B", arr: at(min, 0) });
    await round(0, { trip: "1", rel: 3, stops: [{ id: "A", arr: at(5, 0) }, B(20)] });
    await round(7, { trip: "1", rel: 3, stops: [] });
    await round(9, { trip: "1", stops: [B(21)] });
    await recorder.stop(T0 + 10 * MIN);
    expect((await lines()).at(-1)).toMatchObject({ seen: S0 + 9 * 60, ahead: [[0, 300]] });
  });

  it("leaves out an older copy, and notices when only the doubt is new", async () => {
    const { recorder, round, lines } = await setup();
    const say = (min: number, said: number, uncertainty: number) =>
      round(min, {
        trip: "1",
        said: S0 + said * 60,
        stops: [{ id: "A", arr: [...at(5, 0), uncertainty] }],
      });
    await say(7, 7, 60);
    await say(8, 4, 0);
    await recorder.stop(T0 + 8 * MIN);
    expect((await lines()).at(-1)).toMatchObject({ seen: S0 + 7 * 60, ahead: [[0, 0]] });
    await say(9, 9, 0);
    await recorder.stop(T0 + 9 * MIN);
    expect((await lines()).at(-1)).toMatchObject({ seen: S0 + 9 * 60 });
    expect((await lines()).at(-1)).not.toHaveProperty("ahead");
  });

  it("writes ended trips also when the feed has nothing new", async () => {
    const { recorder, round, lines } = await setup();
    await round(0, { trip: "1", stops: [{ id: "A", dep: at(1, 0) }] });
    await round(20);
    // (the same answer again)
    await recorder.record(T0 + 40 * MIN);
    expect((await lines()).filter((l) => "trip" in l)).toHaveLength(1);
  });

  it("gives a trip without a date the UTC day of its feed", async () => {
    const { recorder, round, lines } = await setup();
    await round(0, { trip: "1", date: "", stops: [{ id: "A", dep: at(1, 0) }] });
    await round(24 * 60, { trip: "1", date: "", stops: [{ id: "A", dep: at(24 * 60 + 1, 0) }] });
    await recorder.stop(T0 + 24 * 60 * MIN);
    const dates = (await lines()).flatMap((l) => ("trip" in l ? [l.date] : []));
    expect(dates).toEqual(["20261224", "20261225"]);
  });

  it("leaves out a trip without a date at night, when it can be yesterday's", async () => {
    const { recorder, round, lines } = await setup();
    // (T0 is 8:00 UTC)
    const say = (hour: number, trip: string, more = {}) => {
      const min = (hour - 8) * 60;
      return round(min, { trip, date: "", stops: [{ id: "A", dep: at(min + 1, 0) }], ...more });
    };
    await say(23, "evening");
    await say(24, "evening");
    await say(27, "night");
    await say(27, "cancelled", { rel: 3 });
    await say(27, "dated", { date: "20261224" });
    await say(28, "morning");
    await recorder.stop(T0 + 20 * 60 * MIN);
    const trips = (await lines()).flatMap((l) => ("trip" in l ? [`${l.trip} ${l.date}`] : []));
    expect(trips.sort()).toEqual([
      "cancelled 20261225",
      "dated 20261224",
      "evening 20261224",
      "morning 20261225",
    ]);
  });

  it("writes a cancelled trip that stays in the feed for days once", async () => {
    const { recorder, round, lines } = await setup();
    const cancelled = {
      trip: "1",
      rel: 3,
      stops: [{ id: "A", dep: at(1, 0), skipped: true as const }],
    };
    for (const min of [0, 50, 65, 100, 200, 300]) await round(min, cancelled);
    const trips = (await lines()).filter((l) => "trip" in l);
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ rel: 3, skip: [0] });
    await recorder.stop(T0 + 301 * MIN);
    expect((await lines()).filter((l) => "trip" in l)).toHaveLength(1);
  });

  it("keeps the ended trips for the next try when they can't be written", async () => {
    let free = 0;
    const { round, lines } = await setup({ minFreeBytes: 1, free: async () => free });
    const stops = [{ id: "A", dep: at(1, 0) }];
    await round(0, { trip: "1", stops });
    await round(15);
    await round(40);
    expect(await lines()).toEqual([]);
    free = 1e12;
    await round(75);
    expect(await lines()).toMatchObject([{ p: 0 }, { trip: "1", pattern: 0 }]);
  });

  it("writes the trips under way when it stops, marked as open", async () => {
    const { recorder, round, lines } = await setup();
    await round(0, { trip: "1", stops: [{ id: "A", dep: at(1, 0) }] });
    await recorder.stop(T0 + MIN);
    expect((await lines()).filter((l) => "trip" in l)).toMatchObject([{ trip: "1", open: 1 }]);
  });
});
