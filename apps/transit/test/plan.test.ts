import { setImmediate } from "node:timers/promises";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it, vi } from "vitest";
import type { IfMissed } from "../src/changes.ts";
import { packFeed } from "../src/gbfs/packed.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import { distanceM } from "../src/geo.ts";
import type { MotisItinerary, MotisLeg, MotisPlan, PlanOffset } from "../src/motis.ts";
import {
  fastestDirect,
  PlanError,
  parsePlace,
  plan,
  pruneOffsets,
  slowerThanDirect,
  streetLeg,
  withoutSteps,
} from "../src/plan.ts";
import { RentalPlanner, type RentalTrip } from "../src/rental.ts";
import type { ChancesOf } from "../src/strategy/chances.ts";
import { Valhalla } from "../src/valhalla.ts";
import { Calls } from "./calls.ts";
import { FakeMotis, FakeValhalla, offset, singleRidePlan } from "./fakes.ts";

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const T0 = Date.parse("2026-12-02T07:30:00Z");

/** What MOTIS answers for offsets: walk to the first stop, a bus, walk from the last stop. */
function motisAnswer(from: PlanOffset[], to: PlanOffset[], busS = 1200): MotisPlan {
  const a = from[0] as PlanOffset;
  const b = to[0] as PlanOffset;
  const dep = T0 + 10 * 60_000;
  const arr = dep + busS * 1000;
  return singleRidePlan(a, b, {
    access: "WALK",
    ride: "BUS",
    dep,
    arr,
    duration: a.duration + busS + b.duration,
  });
}

function setup(origin: { lat: number; lon: number }) {
  const X = offset(origin, 0, 8000);
  const S1 = { stopId: "s1", name: "S1", ...offset(origin, 0, 300), modes: ["BUS"] };
  const S2 = { stopId: "s2", name: "S2", ...offset(X, 0, -240), modes: ["BUS"] };
  const far = { stopId: "far", name: "far", ...offset(origin, 0, 2000), modes: ["BUS"] };
  const motis = new FakeMotis([S1, S2, far], motisAnswer);
  const valhalla = new FakeValhalla([S1, S2, far]);
  const deps = { motis: motis.asMotis(), valhalla, maxPrePostS: 1800, maxDirectS: 7200 };
  return { X, S1, S2, motis, valhalla, deps };
}

describe("plan", () => {
  it.each([
    { abort: "quick", lon: 6.95 },
    { abort: "full", lon: 6.96 },
    { abort: "neither", lon: 6.97 },
    { abort: "both", lon: 6.98 },
  ])("shares the rental plan when cancelling $abort during the walks", async ({ abort, lon }) => {
    // Different points per case so both walking trees start cold.
    const from = { name: "START", lat: 50.95, lon };
    const to = { name: "END", ...offset(from, 0, 4900) };
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
    const valhalla = new FakeValhalla([]);
    const rental = new RentalPlanner(new GbfsStore(), motis, valhalla);
    const leg = streetLeg("RENTAL", from, to, T0, 900, 4900, []);
    const { startTime, endTime, duration } = leg;
    const ride = { startTime, endTime, duration, transfers: 0, legs: [leg] };
    const rent = vi.spyOn(rental, "plan").mockResolvedValue({ direct: [ride] });
    const deps = { motis, valhalla, rental, maxPrePostS: 2700, maxDirectS: 7200 };
    const query = (numItineraries: string) =>
      new URLSearchParams({
        fromPlace: `${from.lat},${from.lon}`,
        toPlace: `${to.lat},${to.lon}`,
        time: iso(T0),
        preTransitModes: "WALK,RENTAL",
        postTransitModes: "WALK,RENTAL",
        directModes: "WALK,RENTAL",
        maxDirectTime: "1200",
        numItineraries,
      });
    const quick = new AbortController();
    const full = new AbortController();
    const results = Promise.allSettled([
      plan(deps, query("1"), quick.signal),
      plan(deps, query("5"), full.signal),
    ]);
    // Cancel synchronously, before either async expansion can finish the walks.
    if (abort === "quick" || abort === "both") quick.abort();
    if (abort === "full" || abort === "both") full.abort();

    const cancelled = { status: "rejected", reason: { name: "AbortError" } };
    const planned = { status: "fulfilled", value: { direct: [ride], itineraries: [] } };
    expect(await results).toMatchObject([
      quick.signal.aborted ? cancelled : planned,
      full.signal.aborted ? cancelled : planned,
    ]);
    expect(valhalla.calls).toEqual(["expansion pedestrian fwd", "expansion pedestrian rev"]);
    expect(rent).toHaveBeenCalledTimes(abort === "both" ? 0 : 1);
  });

  describe("with shared bikes nobody waits for any more", () => {
    // each test its own places: walks are cached between plans
    let north = 0;
    /** One plan at a time has its turn: the first asked for holds it until `release`. */
    const setup = async () => {
      const from = offset({ lat: 47, lon: 7 }, 5000 * north++, 0);
      const to = offset(from, 0, 3000);
      const bike = offset(from, 0, 100);
      const store = new GbfsStore({ now: () => T0 });
      store.update(
        "bikes",
        packFeed({
          vehicleStatusAt: T0,
          vehicleStatus: [
            { id: "1", ...bike, vehicleTypeId: "bike", isReserved: false, isDisabled: false },
          ],
          vehicleTypes: [
            {
              ...{ id: "bike", name: "Bike", formFactor: "BICYCLE", propulsionType: "HUMAN" },
              returnConstraint: "NONE",
            },
          ],
        }),
      );
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const queued = new Calls();
      const started = new Calls();
      const held = {
        freshen: async () => queued.record(),
        near: async (...q: Parameters<GbfsStore["near"]>) => {
          started.record();
          await released;
          return store.near(...q);
        },
      };
      const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
      const valhalla = new FakeValhalla([bike, to]);
      const rental = new RentalPlanner(held, motis, valhalla, 1);
      const deps = { motis, valhalla, rental, maxPrePostS: 1800, maxDirectS: 7200 };
      const ask = (minute: number, signal?: AbortSignal) =>
        plan(
          deps,
          new URLSearchParams({
            fromPlace: `${from.lat},${from.lon}`,
            toPlace: `${to.lat},${to.lon}`,
            time: iso(T0 + minute * 60_000),
            ...{ preTransitModes: "", postTransitModes: "", directModes: "RENTAL" },
          }),
          signal,
        );
      const first = ask(0);
      await started.waitFor();
      const walks = valhalla.calls.length; // (for all plans of the test)
      return { ask, first, release, queued, asked: () => valhalla.calls.length - walks };
    };
    const byBike = (p: MotisPlan) => p.direct.some((d) => d.legs.some((l) => l.mode === "RENTAL"));
    const aborted = { name: "AbortError" };

    it("asks Valhalla for nothing when its turn comes, and plans the trip afresh later", async () => {
      const one = await setup();
      one.release();
      expect(byBike(await one.first)).toBe(true);
      const perPlan = one.asked();
      expect(perPlan).toBeGreaterThan(0);

      const { ask, first, release, queued, asked } = await setup();
      const gone = Array.from({ length: 5 }, () => new AbortController());
      const waits = Promise.allSettled(gone.map((c, i) => ask(1 + i, c.signal)));
      await queued.waitFor(1 + gone.length);
      for (const c of gone) c.abort();
      expect(await waits).toMatchObject(gone.map(() => ({ status: "rejected", reason: aborted })));
      release();
      expect(byBike(await first)).toBe(true);
      await setImmediate(); // Give the cancelled promises a chance to start an unwanted trip.
      expect(asked()).toBe(perPlan);
      expect(byBike(await ask(1))).toBe(true);
      expect(asked()).toBeGreaterThan(perPlan);
    });

    it("answers the other one of two who wait", async () => {
      const { ask, first, release, queued } = await setup();
      const gone = new AbortController();
      const waits = expect(ask(1, gone.signal)).rejects.toMatchObject(aborted);
      const other = ask(1);
      await queued.waitFor(2);
      gone.abort();
      await waits;
      release();
      expect(byBike(await other)).toBe(true);
      await first;
    });

    it("answers who joins before its turn", async () => {
      const { ask, first, release, queued } = await setup();
      const gone = new AbortController();
      const waits = expect(ask(1, gone.signal)).rejects.toMatchObject(aborted);
      await queued.waitFor(2);
      gone.abort();
      await waits;
      const joins = ask(1);
      release();
      expect(byBike(await joins)).toBe(true);
      await first;
    });

    it("answers who asks the moment it is skipped, and those after them", async () => {
      const { ask, first, release } = await setup();
      release();
      const planned = new Calls();
      const jobs: Array<{ wanted: () => boolean; fail: () => void; answer: () => void }> = [];
      const ride = await first;
      const rent = vi.spyOn(RentalPlanner.prototype, "plan").mockImplementation(
        (_, wanted = () => true) =>
          new Promise<RentalTrip>((resolve, reject) => {
            const fail = () => reject(new Error("skipped"));
            jobs.push({ wanted, fail, answer: () => resolve({ direct: ride.direct }) });
            planned.record();
          }),
      );
      try {
        const gone = new AbortController();
        const waits = expect(ask(1, gone.signal)).rejects.toMatchObject(aborted);
        await planned.waitFor();
        gone.abort();
        await waits;
        expect(jobs[0]?.wanted()).toBe(false);
        const next = ask(1); // before the skipped one has failed
        await planned.waitFor(2);
        jobs[0]?.fail();
        await expect(rent.mock.results[0]?.value).rejects.toThrow("skipped");
        const after = ask(1);
        await setImmediate(); // A duplicate trip would have reached the planner by now.
        expect(jobs).toHaveLength(2); // the two share one
        jobs[1]?.answer();
        expect((await Promise.all([next, after])).map(byBike)).toEqual([true, true]);
      } finally {
        rent.mockRestore();
      }
    });
  });

  // The bike takes 10 min, walking 31: more than the 20 the apps ask for with shared vehicles
  it.each([
    { byBus: 15, access: "WALK", sharing: true, shown: true },
    { byBus: 40, access: "WALK", sharing: true, shown: false },
    { byBus: 15, access: "BIKE", sharing: true, shown: true },
    { byBus: 40, access: "BIKE", sharing: true, shown: false },
    // (a service without a list of shared vehicles)
    { byBus: 45, access: "WALK", sharing: true, shown: false, none: true },
    { byBus: 15, access: "WALK", sharing: false, shown: true },
    { byBus: 40, access: "WALK", sharing: false, shown: false },
  ])(
    "a shared bike hides no trip that is quicker than walking: $byBus min, $access to the stop, sharing $sharing",
    async (c) => {
      const from = { lat: 46, lon: 7 + c.byBus / 100 };
      const to = offset(from, 0, 2200);
      const stop = (stopId: string, at: { lat: number; lon: number }) => ({
        ...{ stopId, name: stopId, modes: ["BUS"], ...at },
      });
      const stops = [stop("s1", offset(from, 0, 200)), stop("s2", offset(to, 0, -200))];
      const motis = new FakeMotis(stops, (pre, post) => {
        const walksS = (pre[0]?.duration ?? 0) + (post[0]?.duration ?? 0);
        const { itineraries, ...res } = motisAnswer(pre, post, c.byBus * 60 - walksS);
        const trips = itineraries.map((it) => ({
          ...it,
          legs: it.legs.map((l, i) => (i ? l : { ...l, mode: c.access })),
        }));
        return { ...res, itineraries: trips };
      }).asMotis();
      const valhalla = new FakeValhalla(stops);
      const rental = new RentalPlanner(new GbfsStore(), motis, valhalla);
      const leg = streetLeg(
        "RENTAL",
        { name: "START", ...from },
        { name: "END", ...to },
        T0,
        600,
        2200,
        [],
      );
      const { startTime, endTime, duration } = leg;
      const ride = { startTime, endTime, duration, transfers: 0, legs: [leg] };
      vi.spyOn(rental, "plan").mockResolvedValue({ direct: [ride] });
      const modes = c.sharing ? "WALK,RENTAL" : "WALK";
      const res = await plan(
        { motis, valhalla, ...(c.none ? {} : { rental }), maxPrePostS: 2700, maxDirectS: 7200 },
        new URLSearchParams({
          fromPlace: `${from.lat},${from.lon}`,
          toPlace: `${to.lat},${to.lon}`,
          time: iso(T0),
          preTransitModes: modes,
          postTransitModes: modes,
          directModes: modes,
          maxDirectTime: c.sharing ? "1200" : "3600",
          numItineraries: "1",
        }),
      );
      expect(res.itineraries).toHaveLength(c.shown ? 1 : 0);
      expect(res.direct.map((d) => d.legs[0]?.mode)).toEqual(
        c.sharing && !c.none ? ["RENTAL", "WALK"] : ["WALK"],
      );
    },
  );

  // 2.2 km: 31 min on foot, 13 by shared bike. The walks to the first stop and from the last one take
  // 10 or 14 min, a bit longer than the rides (`pre`, `post`).
  // Of the trips with one bus, MOTIS answers only the one that gets to it (and from it) soonest.
  it.each([
    {
      long: "closed bikes",
      toStop: 700,
      pre: 7,
      fromStop: 700,
      post: 7,
      access: ["WALK", "WALK"],
      closed: { byBike: "open", onFoot: "closed" },
    },
    {
      long: "the suggested bikes closed",
      toStop: 700,
      pre: 7,
      fromStop: 700,
      post: 7,
      access: ["WALK", "WALK"],
      closed: { byBike: "closed", onFoot: "open" },
    },
    { long: "neither", toStop: 700, pre: 7, fromStop: 700, post: 7, access: ["BIKE", "BIKE"] },
    { long: "the first", toStop: 1000, pre: 13, fromStop: 700, post: 7, access: ["WALK", "BIKE"] },
    { long: "the last", toStop: 700, pre: 7, fromStop: 1000, post: 13, access: ["BIKE", "WALK"] },
  ])(
    "the bus stays with rides to and from its stops, $long as long as riding all the way",
    async (c) => {
      const from = { lat: 47, lon: 7 + (c.pre + 2 * c.post) / 100 };
      const to = offset(from, 0, 2200);
      const stops = [
        { stopId: "s1", name: "s1", modes: ["BUS"], ...offset(from, 0, c.toStop) },
        { stopId: "s2", name: "s2", modes: ["BUS"], ...offset(to, 0, -c.fromStop) },
      ];
      const soonest = (offsets: PlanOffset[]) =>
        [...offsets].sort((a, b) => a.duration - b.duration)[0] as PlanOffset;
      const motis = new FakeMotis(stops, (pre, post) => {
        const [a, b] = [soonest(pre), soonest(post)];
        const res = motisAnswer([a], [b], 300);
        const itineraries = res.itineraries.map((it) => ({
          ...it,
          legs: it.legs.map((l, i) => ({ ...l, mode: [a.mode, "BUS", b.mode][i] as string })),
        }));
        if (c.closed) {
          const trips = ["open", "closed"].flatMap((tripId) =>
            itineraries.map((it) => ({
              ...it,
              recommended: tripId === (a.mode === "BIKE" ? c.closed.byBike : c.closed.onFoot),
              legs: it.legs.map((l) => (l.mode === "BUS" ? { ...l, tripId } : l)),
            })),
          );
          return {
            ...res,
            itineraries: trips,
            previousPageCursor: `EARLIER|${T0 / 1000 - 600}`,
            nextPageCursor: `LATER|${T0 / 1000 + (a.mode === "BIKE" ? 3600 : 1800)}`,
          };
        }
        return { ...res, itineraries };
      });
      const valhalla = new FakeValhalla(stops);
      const rental = new RentalPlanner(new GbfsStore(), motis.asMotis(), valhalla);
      const [A, B] = [
        { name: "START", ...from },
        { name: "END", ...to },
      ];
      const leg = streetLeg("RENTAL", A, B, T0, 780, 2200, []);
      const { startTime, endTime, duration } = leg;
      const side = (stopId: string, min: number) => ({
        offsets: [{ stopId, duration: min * 60, mode: "BIKE" as const }],
        legsFor: () => undefined,
      });
      vi.spyOn(rental, "plan").mockResolvedValue({
        direct: [{ startTime, endTime, duration, transfers: 0, legs: [leg] }],
        start: side("s1", c.pre),
        dest: side("s2", c.post),
      });
      const chances = new Map<string, ChancesOf>();
      const res = await plan(
        {
          motis: motis.asMotis(),
          valhalla,
          rental,
          chances,
          maxPrePostS: 2700,
          maxDirectS: 7200,
          ...(c.closed && {
            rentalOpen: (it: MotisItinerary) =>
              it.legs.some((leg) => leg.tripId === "open") ||
              it.legs.every((leg) => leg.mode !== "BIKE" && leg.mode !== "RENTAL"),
          }),
        },
        new URLSearchParams({
          fromPlace: `${from.lat},${from.lon}`,
          toPlace: `${to.lat},${to.lon}`,
          time: iso(T0),
          preTransitModes: "WALK,RENTAL",
          postTransitModes: "WALK,RENTAL",
          directModes: "WALK,RENTAL",
          numItineraries: "1",
          chances: "true",
        }),
      );
      if (c.closed) {
        // the chances go by the order of these trips, not of a plan before the closed rides went
        const of = chances.get(res.chancesId as string);
        expect(chances.size).toBe(1);
        expect(of?.trips.map((t) => t.minutes * 60)).toEqual(
          res.itineraries.map((i) => i.duration),
        );
        expect(res.nextPageCursor).toBe(`LATER|${T0 / 1000 + 1800}`);
        expect(res.itineraries.filter((it) => it.recommended)).toHaveLength(1);
        expect(res.itineraries).toHaveLength(2);
        expect(
          res.itineraries.find((it) => it.legs.some((l) => l.tripId === "open"))?.legs[0]?.mode,
        ).toBe("BIKE");
      }
      const legs =
        res.itineraries.find((it) => !c.closed || it.legs.some((l) => l.tripId === "closed"))
          ?.legs ?? [];
      expect([legs[0]?.mode, legs.at(-1)?.mode]).toEqual(c.access);
    },
  );

  it("looks for public transport where only a shared bike takes less than 5 minutes", async () => {
    const from = { lat: 45, lon: 7 };
    const to = offset(from, 0, 700); // 10 min on foot
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] }));
    const stops = [
      { stopId: "s1", name: "s1", modes: ["BUS"], ...offset(from, 0, 50) },
      { stopId: "s2", name: "s2", modes: ["BUS"], ...offset(to, 0, -50) },
    ];
    motis.stops.push(...stops);
    const valhalla = new FakeValhalla(stops);
    const rental = new RentalPlanner(new GbfsStore(), motis.asMotis(), valhalla);
    const leg = streetLeg(
      "RENTAL",
      { name: "START", ...from },
      { name: "END", ...to },
      T0,
      240,
      700,
      [],
    );
    const { startTime, endTime, duration } = leg;
    const ride = { startTime, endTime, duration, transfers: 0, legs: [leg] };
    vi.spyOn(rental, "plan").mockResolvedValue({ direct: [ride] });
    await plan(
      { motis: motis.asMotis(), valhalla, rental, maxPrePostS: 2700, maxDirectS: 7200 },
      new URLSearchParams({
        fromPlace: `${from.lat},${from.lon}`,
        toPlace: `${to.lat},${to.lon}`,
        time: iso(T0),
        directModes: "WALK,RENTAL",
        numItineraries: "1",
      }),
    );
    expect(motis.lastPlan?.from.map((o) => o.stopId)).toEqual(["s1"]);
  });

  it("looks for the way on to the destination when a change is missed, only if asked to", async () => {
    const O = { lat: 52.4, lon: 13.3 };
    const { X, motis, deps } = setup(O);
    const searches: URLSearchParams[] = [];
    // a bus to M, 4 minutes there, another bus on; a third one 30 minutes later
    motis.answer = (from, to) => {
      const query = motis.lastPlan?.query as URLSearchParams;
      searches.push(query);
      const res = motisAnswer(from, to);
      const trip = res.itineraries[0] as MotisItinerary;
      const [walk, bus, last] = trip.legs as [MotisLeg, MotisLeg, MotisLeg];
      const M = { name: "M", stopId: "m", lat: 52.45, lon: 13.3 };
      const [change, end] = [T0 + 16 * 60_000, Date.parse(bus.endTime)];
      const on = (tripId: string, late: number): MotisLeg[] => [
        { ...bus, tripId, from: M, startTime: iso(change + late), endTime: iso(end + late) },
        { ...last, startTime: iso(end + late), endTime: iso(Date.parse(last.endTime) + late) },
      ];
      const first = { ...bus, tripId: "first", to: M, endTime: iso(change - 4 * 60_000) };
      const start = { ...walk, to: M };
      const sncf = { mode: "HIGHSPEED_RAIL", displayName: "601A", tripShortName: "6607" };
      const train = { ...(on("later", 30 * 60_000)[0] as MotisLeg), ...sncf };
      const legs = query.has("timetableView")
        ? [start, ...on("later", 30 * 60_000).map((l) => (l.tripId === "later" ? train : l))]
        : [walk, first, ...on("missed", 0)];
      const endTime = legs.at(-1)?.endTime ?? "";
      return {
        direct: [],
        itineraries: [{ ...trip, legs, endTime }],
      };
    };
    const q = new URLSearchParams({
      fromPlace: `${O.lat},${O.lon}`,
      toPlace: `${X.lat},${X.lon}`,
      time: iso(T0),
    });
    const ways = (res: MotisPlan) =>
      res.itineraries[0]?.legs.map((l) => (l.ifMissed as IfMissed | undefined)?.itinerary);
    expect(ways(await plan(deps, q))).toEqual([undefined, undefined, undefined, undefined]);
    expect(searches).toHaveLength(1);

    q.set("missedChanges", "true");
    const way = ways(await plan(deps, q))?.[2];
    expect(searches).toHaveLength(3);
    expect(searches.some((s) => s.has("missedChanges"))).toBe(false);
    // from the stop, with our walk to the door at the end
    expect(way?.legs.map((l) => l.tripId ?? l.mode)).toEqual(["later", "WALK"]);
    expect(way?.legs[1]?.distance).toBeGreaterThan(200);
    // named like the trips' own trains (names.ts)
    expect(way?.legs[0]?.displayName).toBe("TGV 6607");
  });

  it("hands MOTIS walking offsets (whole minutes, rounded up) and fills in the walks", async () => {
    const O = { lat: 52.5, lon: 13.3 };
    const { X, motis, deps } = setup(O);
    const q = new URLSearchParams({
      fromPlace: `${O.lat},${O.lon}`,
      toPlace: `${X.lat},${X.lon}`,
      time: "2026-12-02T07:30:00Z",
      preTransitModes: "WALK",
      postTransitModes: "WALK",
      directModes: "WALK",
      numItineraries: "5",
    });
    const res = await plan(deps, q);
    // 300 m at 1.2 m/s = 250 s → 5 min; the stop 2 km away is beyond a 15 min walk
    expect(motis.lastPlan?.from).toEqual([{ stopId: "s1", duration: 300, mode: "WALK" }]);
    expect(motis.lastPlan?.to).toEqual([{ stopId: "s2", duration: 240, mode: "WALK" }]);
    // MOTIS doesn't do street routing: those parameters stay with us
    expect(motis.lastPlan?.query.get("preTransitModes")).toBeNull();
    expect(motis.lastPlan?.query.get("directModes")).toBe("");
    expect(motis.lastPlan?.query.get("numItineraries")).toBe("5");
    const it = res.itineraries[0];
    const first = it?.legs[0];
    const last = it?.legs[2];
    expect(first?.distance).toBe(300);
    const shape = decodePolyline(first?.legGeometry.points ?? "", 6); // [lon, lat]
    expect(shape[0]?.[1]).toBeCloseTo(O.lat, 5);
    expect(shape[0]?.[0]).toBeCloseTo(O.lon, 5);
    expect(last?.distance).toBe(240);
    // 8 km: no walk the whole way within the default 30 min
    expect(res.direct).toEqual([]);
  });

  it("walks step-free for the wheelchair profile, without shared vehicles", async () => {
    const O = { lat: 52.55, lon: 13.3 };
    const { X, valhalla, deps } = setup(O);
    const res = await plan(
      deps,
      new URLSearchParams({
        fromPlace: `${O.lat},${O.lon}`,
        toPlace: `${X.lat},${X.lon}`,
        time: "2026-12-02T07:30:00Z",
        preTransitModes: "WALK,RENTAL",
        postTransitModes: "WALK",
        pedestrianProfile: "WHEELCHAIR",
      }),
    );
    expect(valhalla.calls.filter((c) => c.startsWith("expansion")).sort()).toEqual([
      "expansion wheelchair fwd",
      "expansion wheelchair rev",
    ]);
    expect(valhalla.calls.some((c) => c.includes("pedestrian"))).toBe(false);
    expect(res.itineraries[0]?.legs.map((l) => l.mode)).toEqual(["WALK", "BUS", "WALK"]);
    // each walk was checked for steps
    expect(valhalla.calls.filter((c) => c === "stepsOn")).toHaveLength(2);
  });

  it("checks the first and last walks together, once for all departures", async () => {
    const { itineraries } = motisAnswer(
      [{ stopId: "a", duration: 300, mode: "WALK" }],
      [{ stopId: "b", duration: 240, mode: "WALK" }],
    );
    for (const leg of itineraries[0]?.legs ?? []) leg.legGeometry.points = leg.to.name;
    const stepsOn = vi.fn(async (line: string) => {
      if (line === "A") await setImmediate();
      return line === "END" ? undefined : [];
    });
    const checked = withoutSteps({ stepsOn, routeAvoiding: vi.fn() }, [
      ...itineraries,
      ...itineraries,
    ]);
    expect(stepsOn.mock.calls.map(([line]) => line)).toEqual(["A", "END"]);
    for (const trip of await checked) {
      expect(trip.legs[0]?.stepsUnchecked).toBeUndefined();
      expect(trip.legs.at(-1)?.stepsUnchecked).toBe(true);
    }
    expect(stepsOn).toHaveBeenCalledTimes(2);
  });

  it("walks round steps and escalators for wheelchairs, or says there is no way round", async () => {
    const walk = (points: string) => ({
      mode: "WALK",
      from: { name: "START", lat: 50.9413, lon: 6.9583 },
      to: { name: "A", stopId: "a", lat: 50.943, lon: 6.9583 },
      duration: 420,
      startTime: "2026-12-02T07:33:00Z",
      endTime: "2026-12-02T07:40:00Z",
      scheduledStartTime: "",
      scheduledEndTime: "",
      realTime: false,
      legGeometry: { points, precision: 6, length: 2 },
    });
    const ride = {
      ...walk("ride"),
      mode: "BUS",
      startTime: "2026-12-02T07:40:00Z",
      endTime: "2026-12-02T08:00:00Z",
    };
    const it = (points: string) => ({
      duration: 1620,
      startTime: "2026-12-02T07:33:00Z",
      endTime: "2026-12-02T08:00:00Z",
      transfers: 0,
      legs: [walk(points), ride],
    });
    const checked: string[] = [];
    const valhalla = {
      // the escalator walk and the one with steps everywhere; the detour is step-free
      stepsOn: async (line: string) => {
        checked.push(line);
        return line === "escalator" || line === "stairs" ? [{ lat: 50.942, lon: 6.958 }] : [];
      },
      routeAvoiding: async (from: { lat: number }) =>
        from.lat === 50.9413 && checked.includes("stairs") && !checked.includes("escalator")
          ? { timeS: 900, distM: 1000, shape: "stairs" }
          : { timeS: 840, distM: 969, shape: "detour" },
    };
    const [round, flat] = await withoutSteps(valhalla, [it("escalator"), it("flat")]);
    // 14 min round the escalator: the trip starts 7 min earlier, the bus is the same
    expect(round?.legs[0]?.distance).toBe(969);
    expect(round?.legs[0]?.startTime).toBe("2026-12-02T07:26:00Z");
    expect(round?.legs[0]?.endTime).toBe("2026-12-02T07:40:00Z");
    expect(round?.startTime).toBe("2026-12-02T07:26:00Z");
    expect(round?.duration).toBe(2040);
    expect(flat?.legs[0]?.legGeometry.points).toBe("flat");
    // asked to leave at 07:30: starting at 07:26 misses it, the walk stays and is marked
    const [late] = await withoutSteps(valhalla, [it("escalator")], undefined, {
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    });
    expect(late?.legs[0]?.steps).toBe(true);
    expect(late?.startTime).toBe("2026-12-02T07:33:00Z");
    // arriving by 07:40, a direct step-free walk keeps its end and starts earlier
    const direct = { ...it("escalator"), legs: [walk("escalator")] };
    const [byTime] = await withoutSteps(valhalla, [direct], undefined, {
      time: new Date("2026-12-02T07:40:00Z"),
      arriveBy: true,
    });
    expect(byTime?.legs[0]?.endTime).toBe("2026-12-02T07:40:00Z");
    expect(byTime?.legs[0]?.startTime).toBe("2026-12-02T07:26:00Z");
    // by bus, a way round that one would have had to start on before now is too long
    const caught = (now: string) =>
      withoutSteps(valhalla, [it("escalator")], undefined, {
        time: new Date("2026-12-02T08:00:00Z"),
        arriveBy: true,
        since: Date.parse(now),
      });
    expect((await caught("2026-12-02T07:26:00Z"))[0]?.startTime).toBe("2026-12-02T07:26:00Z");
    expect((await caught("2026-12-02T07:27:00Z"))[0]?.legs[0]?.steps).toBe(true);
    // a request time with seconds: the walk starting in that minute fits
    const [inMinute] = await withoutSteps(valhalla, [direct], undefined, {
      time: new Date("2026-12-02T07:33:30Z"),
      arriveBy: false,
    });
    expect(inMinute?.legs[0]?.distance).toBe(969);
    expect(inMinute?.legs[0]?.steps).toBeUndefined();
    // steps found, and then the way round fails: the walk stays marked
    const [failed] = await withoutSteps(
      {
        ...valhalla,
        routeAvoiding: async () => {
          throw new Error("Valhalla down");
        },
      },
      [it("escalator")],
    );
    expect(failed?.legs[0]?.steps).toBe(true);
    // a walk that can't be checked is kept, marked as unchecked
    const [unknown] = await withoutSteps({ ...valhalla, stepsOn: async () => undefined }, [
      it("flat"),
    ]);
    expect(unknown?.legs[0]?.stepsUnchecked).toBe(true);
    expect(unknown?.legs[0]?.steps).toBeUndefined();
    const [stuck] = await withoutSteps(
      { ...valhalla, routeAvoiding: async () => ({ timeS: 900, distM: 1000, shape: "stairs" }) },
      [it("stairs")],
    );
    expect(stuck?.legs[0]?.steps).toBe(true);
  });

  it.each([
    "start",
    "end",
    "direct",
    "platform",
    "far",
    "escalator",
    "steps",
    "unmatched",
    "other error",
  ])("tries a path beside a pin on an escalator, keeping a warning (%s)", async (which) => {
    // The pin at Berlin Hbf snaps to an escalator. Another walkway leads to a lift.
    const pin = { name: "START", vertexType: "NORMAL", lat: 52.524945, lon: 13.369661 };
    const stop = { name: "Hbf", stopId: "a", lat: 52.52507, lon: 13.369501 };
    const back = which === "end";
    const reverse = back || which === "platform";
    const ends = back ? ([stop, pin] as const) : ([pin, stop] as const);
    const shape = (lon: number, lat: number, endLon = stop.lon) => {
      const path: [number, number][] = [
        [lon, lat],
        [13.3697, 52.52485],
        [endLon, stop.lat],
      ];
      return encodePolyline(back ? path.reverse() : path, 6);
    };
    const old = shape(13.369614, 52.524924);
    // For a short direct walk the tree and /route project the destination 2 m apart.
    const lift = shape(
      which === "far" ? 13.3694 : 13.369621,
      52.524911,
      which === "direct" ? stop.lon + 0.00003 : stop.lon,
    );
    const { itineraries } = motisAnswer(
      [{ stopId: "a", duration: 120, mode: "WALK" }],
      [{ stopId: "b", duration: 120, mode: "WALK" }],
    );
    const index = back ? 2 : 0;
    const leg = itineraries[0]?.legs[index] as MotisLeg;
    [leg.from, leg.to] = ends;
    if (which === "direct") {
      leg.to = { ...pin, name: "END", lon: stop.lon, lat: stop.lat };
      itineraries[0]?.legs.splice(1);
    }
    leg.legGeometry.points = old;
    const routes: { locations: { radius?: number }[] }[] = [];
    const valhalla = new Valhalla({
      baseUrl: "http://valhalla",
      walkSpeed: 1.2,
      bikeSpeed: 4.2,
      fetch: async (url, init) => {
        const body = JSON.parse(String(init?.body));
        if (String(url).endsWith("/trace_attributes")) {
          const first = body.encoded_polyline === old;
          const use = first ? "escalator" : which === "steps" ? "steps" : "footway";
          const begin = first && reverse ? 1 : 0;
          const edge = { use, begin_shape_index: begin, end_shape_index: first ? begin + 1 : 2 };
          return Response.json({
            shape: first ? old : lift,
            edges: !first && which === "unmatched" ? [] : [edge],
          });
        }
        routes.push(body);
        if (routes.length === 1) {
          const error_code = which === "other error" ? 154 : 442;
          return Response.json({ error_code }, { status: 400 });
        }
        const type = which === "escalator" ? 41 : 39;
        const maneuvers = [
          { type, begin_shape_index: 0, instruction: "Go up" },
          { type: 4, begin_shape_index: 2, instruction: "Arrive" },
        ];
        const summary = { time: 57, length: 0.064 };
        return Response.json({ trip: { summary, legs: [{ shape: lift, maneuvers }] } });
      },
    });
    const [trip] = await withoutSteps(valhalla, itineraries);
    const result = trip?.legs[index];
    const retry = which !== "platform" && which !== "other error";
    expect(routes).toHaveLength(retry ? 2 : 1);
    if (retry) {
      expect(routes[1]?.locations.map((p) => p.radius)).toEqual(
        back ? [undefined, 5] : [5, undefined],
      );
      expect(routes[1]).toMatchObject({
        costing_options: { pedestrian: { type: "wheelchair", elevator_penalty: 0 } },
      });
    }
    if (which === "start" || back || which === "direct") {
      expect(result).toMatchObject({ distance: 64, duration: 57, stepsUnchecked: true });
      expect(result?.steps).toBeUndefined();
      expect(back ? result?.from : result?.to).toMatchObject(back ? leg.from : leg.to);
    } else {
      expect(result).toMatchObject({ steps: true, legGeometry: { points: old } });
    }
  });

  it("doesn't let a walk with steps keep public transport out in a wheelchair", async () => {
    const O = { lat: 52.65, lon: 13.3 };
    const ask = async (profile: string, steps: boolean) => {
      const { motis, valhalla, deps } = setup(O);
      valhalla.stepsEverywhere = steps;
      // 340 m (40 m past the stop): walking takes ≤ 5 min, so MOTIS isn't asked on foot
      const X = offset(O, 0, 340);
      const res = await plan(
        deps,
        new URLSearchParams({
          fromPlace: `${O.lat},${O.lon}`,
          toPlace: `${X.lat},${X.lon}`,
          time: "2026-12-02T07:30:00Z",
          pedestrianProfile: profile,
        }),
      );
      return { asked: motis.lastPlan !== undefined, res };
    };
    expect((await ask("FOOT", false)).asked).toBe(false);
    const stairs = await ask("WHEELCHAIR", true);
    expect(stairs.asked).toBe(true);
    // the walk is still offered, marked
    expect(stairs.res.direct[0]?.legs[0]?.steps).toBe(true);
  });

  it("still recommends a connection when a quicker walk the whole way has steps", async () => {
    const O = { lat: 52.66, lon: 13.3 };
    const X = offset(O, 0, 2400);
    const { motis, valhalla, deps } = setup(O);
    const q = new URLSearchParams({
      fromPlace: `${O.lat},${O.lon}`,
      toPlace: `${X.lat},${X.lon}`,
      time: iso(T0),
      directModes: "WALK",
      maxDirectTime: "3600",
      pedestrianProfile: "WHEELCHAIR",
      missedChanges: "true",
    });
    const walk = (await plan(deps, q)).direct[0];
    valhalla.steps.add(walk?.legs[0]?.legGeometry.points ?? "");
    motis.answer = (from, to) => ({
      direct: [],
      itineraries: [1800, 2100].flatMap((s) => motisAnswer(from, to, s).itineraries),
    });
    const res = await plan(deps, q);
    expect(res.direct[0]?.legs[0]?.steps).toBe(true);
    expect(res.itineraries.map((it) => it.recommended)).toEqual([true, undefined]);
  });

  it("asks MOTIS nothing when no stop is in reach of a side", async () => {
    const O = { lat: 52.6, lon: 13.3 };
    const { motis, deps } = setup(O);
    const res = await plan(
      deps,
      new URLSearchParams({
        fromPlace: `${O.lat},${O.lon}`,
        toPlace: "52.9,13.9",
        time: "2026-12-02T07:30:00Z",
      }),
    );
    expect(motis.lastPlan).toBeUndefined();
    expect(res.itineraries).toEqual([]);
  });

  it("walks the whole way when that is short, ending at `time` with arriveBy", async () => {
    const O = { lat: 52.7, lon: 13.3 };
    const { deps } = setup(O);
    const X = offset(O, 0, 600);
    const res = await plan(
      deps,
      new URLSearchParams({
        fromPlace: `${O.lat},${O.lon}`,
        toPlace: `${X.lat},${X.lon}`,
        time: "2026-12-02T07:30:00Z",
        arriveBy: "true",
      }),
    );
    expect(res.direct).toHaveLength(1);
    expect(res.direct[0]?.legs[0]?.mode).toBe("WALK");
    expect(res.direct[0]?.duration).toBeCloseTo(500, -1);
    expect(res.direct[0]?.endTime).toBe("2026-12-02T07:30:00Z");
    // Valhalla's shape between the two ends, in the right order
    const shape = decodePolyline(res.direct[0]?.legs[0]?.legGeometry.points ?? "", 6);
    expect(shape).toHaveLength(3);
    for (const [lon, lat] of shape) {
      expect(distanceM({ lat, lon }, O)).toBeLessThanOrEqual(distanceM(X, O) + 1);
      expect(distanceM({ lat, lon }, X)).toBeLessThanOrEqual(distanceM(X, O) + 1);
    }
  });

  it("handles an abort when only the first of two walks fits under the limit", async () => {
    const { deps, valhalla } = setup({ lat: 51, lon: 7 });
    const query = (i: number, both = false) =>
      new URLSearchParams({
        fromPlace: `51,${7 + i / 1000}`,
        toPlace: "51.1,8",
        preTransitModes: "WALK",
        postTransitModes: both ? "WALK" : "",
        directModes: "",
      });

    // Start all requests before the first await so none of the 48 walks can finish.
    const pending = Array.from({ length: 47 }, (_, i) => plan(deps, query(i)));
    const controller = new AbortController();
    const busy = plan(deps, query(47, true), controller.signal);
    controller.abort();
    // Another request can still use the last admitted walk, even at capacity.
    pending.push(plan(deps, query(47)));

    await expect(busy).rejects.toMatchObject({ name: "PlanError", status: 503 });
    await Promise.all(pending);
    expect(valhalla.calls).toHaveLength(48);
    // Let Node report any unhandled rejection from the aborted request to Vitest.
    await setImmediate();
  });

  it("rejects places that are neither coordinates nor stops", () => {
    expect(parsePlace("52.5,13.4")).toEqual({ lat: 52.5, lon: 13.4 });
    expect(parsePlace("52.5,13.4,0")).toEqual({ lat: 52.5, lon: 13.4 });
    expect(parsePlace("de_de:11000:900100001")).toBeUndefined();
    expect(() => parsePlace("95,13")).toThrow(PlanError);
  });
});

describe("direct filters (as MOTIS)", () => {
  const leg = (mode: string, from: string, to: string, duration: number) =>
    ({
      mode,
      from: { name: from, lat: 0, lon: 0 },
      to: { name: to, lat: 0, lon: 0 },
      duration,
    }) as never;
  const itin = (duration: number, legs: unknown[]) =>
    ({ duration, startTime: "", endTime: "", transfers: 0, legs }) as never;

  it("drops itineraries that walk as long as walking the whole way", () => {
    const fast = fastestDirect([itin(900, [leg("WALK", "START", "END", 900)])]);
    expect(fast).toEqual({ all: 900, walk: 900 });
    const t = (a: number, b: number, total: number) =>
      itin(total, [
        leg("WALK", "START", "S1", a),
        leg("BUS", "S1", "S2", 120),
        leg("WALK", "S2", "END", b),
      ]);
    expect(slowerThanDirect(t(240, 660, 899), fast)).toBe(true); // 4 + 11 min ≥ 15
    expect(slowerThanDirect(t(240, 300, 1000), fast)).toBe(true); // longer than walking
    expect(slowerThanDirect(t(240, 300, 700), fast)).toBe(false);
  });

  it("holds trips with rides to the walk only", () => {
    const fast = fastestDirect([
      itin(1800, [leg("WALK", "START", "END", 1800)]),
      itin(600, [leg("RENTAL", "START", "END", 600)]),
    ]);
    expect(fast).toEqual({ all: 1800, walk: 1800 });
    // before its legs are filled in, MOTIS calls a shared bike BIKE
    const rides = (ride: number, total: number) =>
      itin(total, [
        leg("BIKE", "START", "S1", ride),
        leg("BUS", "S1", "S2", 300),
        leg("BIKE", "S2", "END", ride),
      ]);
    expect(slowerThanDirect(rides(420, 1140), fast)).toBe(false);
    expect(slowerThanDirect(rides(420, 1800), fast)).toBe(true);
    // park and ride: a drive longer than the direct ride
    const drive = [leg("CAR", "START", "S1", 840), leg("BUS", "S1", "S2", 300)];
    expect(slowerThanDirect(itin(1140, drive), fast)).toBe(false);
  });

  it("prunes offsets that can't beat the fastest direct trip", () => {
    const o = (stopId: string, duration: number) => ({ stopId, duration, mode: "WALK" as const });
    expect(
      pruneOffsets([o("a", 300), o("b", 840)], [o("c", 120)], 900).map((x) => x.stopId),
    ).toEqual(["a"]);
    expect(pruneOffsets([o("a", 300)], [o("c", 120)], Number.POSITIVE_INFINITY)).toHaveLength(1);
  });
});
