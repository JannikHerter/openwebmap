import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { StationExits } from "../src/exits.ts";
import type { MotisLeg, MotisPlan, PlanOffset } from "../src/motis.ts";
import {
  type CarPark,
  CarParks,
  JOINED_MS,
  PARK_S,
  parkRideSide,
  UNWANTED_MS,
} from "../src/parkride.ts";
import { plan, withoutPointlessDrives } from "../src/plan.ts";
import { createApp } from "../src/server.ts";
import type { Valhalla } from "../src/valhalla.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const T0 = Date.parse("2026-12-02T07:30:00Z");
const O = { lat: 50.9, lon: 6.9 };

/** MOTIS' answer: the first offset of `mode` at the start, a train, a walk at the end. */
const answer =
  (mode: PlanOffset["mode"], minutes = 30) =>
  (from: PlanOffset[], to: PlanOffset[]): MotisPlan => {
    const a = from.find((o) => o.mode === mode) as PlanOffset;
    const b = to[0] as PlanOffset;
    const dep = T0 + minutes * 60_000;
    const arr = dep + 20 * 60_000;
    const leg = (
      m: string,
      f: { name: string; stopId?: string },
      t: { name: string; stopId?: string },
      s: number,
      e: number,
    ): MotisLeg => ({
      mode: m,
      from: { ...f, lat: 0, lon: 0 },
      to: { ...t, lat: 0, lon: 0 },
      duration: (e - s) / 1000,
      startTime: iso(s),
      endTime: iso(e),
      scheduledStartTime: iso(s),
      scheduledEndTime: iso(e),
      realTime: false,
      legGeometry: { points: "", precision: 7, length: 0 },
    });
    return {
      direct: [],
      itineraries: [
        {
          duration: 0,
          startTime: iso(dep - a.duration * 1000),
          endTime: iso(arr + b.duration * 1000),
          transfers: 0,
          legs: [
            leg(
              a.mode,
              { name: "START" },
              { name: "A", stopId: a.stopId },
              dep - a.duration * 1000,
              dep,
            ),
            leg(
              "REGIONAL_RAIL",
              { name: "A", stopId: a.stopId },
              { name: "B", stopId: b.stopId },
              dep,
              arr,
            ),
            leg(
              "WALK",
              { name: "B", stopId: b.stopId },
              { name: "END" },
              arr,
              arr + b.duration * 1000,
            ),
          ],
        },
      ],
    };
  };

function setup() {
  // a P+R car park 8 km east with a station 300 m from it; a hikers' car park 1 km north
  const P = offset(O, 0, 8000);
  const H = offset(O, 1000, 0);
  const X = offset(O, 0, 30_000);
  const station = { stopId: "st", name: "Station", ...offset(P, 0, 300), modes: ["REGIONAL_RAIL"] };
  const hikers = { stopId: "hk", name: "Hikers", ...offset(H, 0, 100), modes: ["BUS"] };
  const end = { stopId: "end", name: "End", ...offset(X, 0, -240), modes: ["REGIONAL_RAIL"] };
  const carParks = new CarParks([
    { id: "w1", name: "P+R Station", ...P, parkRide: true, hiking: false },
    { id: "w2", name: "Wanderparkplatz", ...H, parkRide: false, hiking: true },
  ]);
  const motis = new FakeMotis([station, hikers, end], answer("CAR"));
  const valhalla = new FakeValhalla([station, hikers, end]);
  const status = vi.spyOn(valhalla, "status").mockResolvedValue({ tileset_last_modified: 1 });
  const deps = {
    motis: motis.asMotis(),
    valhalla,
    carParks,
    maxPrePostS: 1800,
    maxDirectS: 7200,
  };
  const query = (pre: string) =>
    new URLSearchParams({
      fromPlace: `${O.lat},${O.lon}`,
      toPlace: `${X.lat},${X.lon}`,
      time: "2026-12-02T07:30:00Z",
      preTransitModes: pre,
      postTransitModes: "WALK",
      directModes: "WALK",
    });
  return { P, motis, deps, query, status };
}

describe("park and ride", () => {
  it("drives to a P+R car park and walks to the station, as one offset", async () => {
    const { P, motis, deps, query } = setup();
    const res = await plan(deps, query("WALK,CAR"));
    // drive 8 km at the fake 10 m/s (800 s), park (300 s), walk 300 m at 1.2 m/s (250 s)
    // = 1350 s → 23 min; the hikers' car park isn't one for park and ride
    const byCar = motis.lastPlan?.from.filter((o) => o.mode === "CAR");
    expect(byCar).toEqual([{ stopId: "st", duration: 23 * 60, mode: "CAR" }]);
    const legs = res.itineraries[0]?.legs ?? [];
    expect(legs.map((l) => l.mode)).toEqual(["CAR", "WALK", "REGIONAL_RAIL", "WALK"]);
    const [drive, walk, train] = legs as [MotisLeg, MotisLeg, MotisLeg];
    expect(drive.to.name).toBe("P+R Station");
    expect(drive.to.lat).toBeCloseTo(P.lat, 6);
    expect(drive.distance).toBeCloseTo(8000, -2);
    expect(walk.from.name).toBe("P+R Station");
    // the walk reaches the train when it leaves; parking lies between the drive and the walk
    expect(walk.endTime).toBe(train.startTime);
    expect(Date.parse(walk.startTime) - Date.parse(drive.endTime)).toBe(PARK_S * 1000);
    // the trip starts with the drive
    expect(res.itineraries[0]?.startTime).toBe(drive.startTime);
  });

  it("counts the way inside the station", async () => {
    const { deps, P } = setup();
    const start = async (stationExits?: StationExits) =>
      parkRideSide({ ...deps, stationExits }, O, 1800);
    const exits = new Map([["st", [{ ...offset(P, 0, 300), in: 180 }]]]);
    const before = (await start())?.offsets[0]?.duration ?? Number.NaN;
    // (the cache is for one set of car parks, and a service has one set of exits)
    deps.carParks = setup().deps.carParks;
    expect((await start(exits))?.offsets[0]?.duration).toBe(before + 180);
    const side = await start(exits);
    const time = "2026-12-02T07:30:00Z";
    const legs = await side?.legsFor({
      mode: "CAR",
      from: { name: "START", ...O },
      to: { name: "Station", stopId: "st", ...offset(P, 0, 300) },
      duration: 0,
      startTime: time,
      endTime: time,
      scheduledStartTime: time,
      scheduledEndTime: time,
      realTime: false,
      legGeometry: { points: "", precision: 6, length: 0 },
    });
    // (the exit is at the platform: 180 s instead of none)
    expect(legs?.[1]?.duration).toBeCloseTo(300 / 1.2 + 180, -1);
  });

  it("shares the same drive and walk between departures of one plan, keeping their times", async () => {
    const { P, deps } = setup();
    const side = await parkRideSide(deps, O, 1800);
    if (!side) throw new Error("no park and ride");
    const leg = answer("CAR")(side.offsets, [{ stopId: "end", mode: "WALK", duration: 60 }])
      .itineraries[0]?.legs[0];
    if (!leg) throw new Error("no departure");
    const station = { ...leg.to, ...offset(P, 0, 300) };
    const earlier = { ...leg, to: station };
    const later = { ...earlier, endTime: iso(Date.parse(earlier.endTime) + 600_000) };
    const [a, b] = await Promise.all([side.legsFor(earlier), side.legsFor(later)]);
    const routes = () => deps.valhalla.calls.filter((call) => call.startsWith("route "));
    expect(routes()).toEqual(["route auto", "route pedestrian"]);
    expect(a?.[1]?.endTime).toBe(earlier.endTime);
    expect(b?.[1]?.endTime).toBe(later.endTime);
    expect(a?.[0]?.startTime).not.toBe(b?.[0]?.startTime);
    // A different physical platform can share a stop id. Only the drive is the same.
    await side.legsFor({ ...later, to: { ...station, ...offset(station, 10, 0) } });
    expect(routes()).toEqual(["route auto", "route pedestrian", "route pedestrian"]);
    const next = await parkRideSide(deps, O, 1800);
    await next?.legsFor(earlier);
    expect(routes()).toHaveLength(5);
  });

  it("keeps the matrices when the preview is cancelled, but plans and routes each page anew", async () => {
    const { P, deps, motis, query } = setup();
    const valhalla: Valhalla = deps.valhalla;
    const matrix = valhalla.matrix.bind(valhalla);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const matrices = vi.spyOn(valhalla, "matrix").mockImplementationOnce(async (...args) => {
      await hold;
      args[3]?.throwIfAborted();
      return matrix(...args);
    });
    const stops = vi.spyOn(motis, "stopsNear");
    const routes = vi.spyOn(valhalla, "route");
    const plans = vi.spyOn(motis, "plan");
    const quick = new AbortController();
    const q = query("WALK,CAR");
    q.set("numItineraries", "1");
    const preview = plan(deps, q, quick.signal);
    // The drive starts alongside /status, without waiting for its answer.
    expect(matrices).toHaveBeenCalledTimes(1);
    quick.abort();
    await expect(preview).rejects.toMatchObject({ name: "AbortError" });

    const full = new AbortController();
    const pending = plan(deps, query("WALK,CAR"), full.signal);
    release();
    const first = await pending;
    full.abort();
    const later = new AbortController();
    const page = query("WALK,CAR");
    page.set("pageCursor", "after");
    page.set("transitModes", "REGIONAL_RAIL");
    motis.answer = (a, b) => ({ ...answer("CAR", 60)(a, b), previousPageCursor: "before" });
    const second = await plan(deps, page, later.signal);

    expect(matrices.mock.calls.map((c) => c[2])).toEqual(["auto", "pedestrian"]);
    expect(stops.mock.calls.filter(([p]) => p.lon === P.lon)).toHaveLength(1);
    expect(plans).toHaveBeenCalledTimes(2);
    expect(plans.mock.calls[0]?.[1]).toEqual(plans.mock.calls[1]?.[1]);
    expect(motis.lastPlan?.query.get("pageCursor")).toBe("after");
    expect(second.previousPageCursor).toBe("before");
    expect(first.itineraries[0]?.legs[1]?.endTime).toBe(iso(T0 + 30 * 60_000));
    expect(second.itineraries[0]?.legs[1]?.endTime).toBe(iso(T0 + 60 * 60_000));
    expect(routes).toHaveBeenCalledTimes(4);
    for (const call of routes.mock.calls.slice(0, 2)) expect(call[3]).toBe(full.signal);
    for (const call of routes.mock.calls.slice(2)) expect(call[3]).toBe(later.signal);
  });

  it("requires the same graph, car parks, stops, exact origin, budget and walking speed", async () => {
    const { deps, status } = setup();
    const fresh = async (from = O, budget = 1800) => {
      deps.valhalla.calls.length = 0;
      const side = await parkRideSide(deps, from, budget);
      expect(deps.valhalla.calls).toEqual(["matrix auto", "matrix pedestrian"]);
      return side;
    };
    const first = await fresh();
    deps.valhalla.calls.length = 0;
    expect((await parkRideSide(deps, O, 1800))?.offsets).toEqual(first?.offsets);
    expect(deps.valhalla.calls).toEqual([]);
    await fresh({ ...O, lon: O.lon + 1e-7 });
    await fresh(O, 1750);
    status.mockResolvedValue({ tileset_last_modified: 2 });
    await fresh();
    status.mockRejectedValueOnce(new Error("no status"));
    await fresh();
    deps.carParks = setup().deps.carParks;
    await fresh();
    vi.spyOn(deps.valhalla, "walkSpeed", "get").mockReturnValue(1.3);
    await fresh();
    deps.motis = new FakeMotis([], answer("CAR")).asMotis();
    expect(await parkRideSide(deps, O, 1800)).toBeUndefined();
  });

  it("retries after a failed lookup or incomplete walking matrix", async () => {
    const { deps, motis, P } = setup();
    const ask = () => parkRideSide(deps, O, 1800);
    vi.spyOn(motis, "stopsNear").mockRejectedValueOnce(new Error("MOTIS unavailable"));
    await expect(ask()).rejects.toThrow("MOTIS unavailable");
    motis.stops.push({ stopId: "other", name: "Other", ...offset(P, 0, 100) });
    const valhalla: Valhalla = deps.valhalla;
    const matrix = valhalla.matrix.bind(valhalla);
    vi.spyOn(valhalla, "matrix")
      .mockImplementationOnce(matrix)
      .mockResolvedValueOnce([[{ timeS: 250, distM: 300 }, null]]);
    expect((await ask())?.offsets.map((o) => o.stopId)).toEqual(["st"]);
    expect((await ask())?.offsets.map((o) => o.stopId)).toEqual(["st", "other"]);
  });

  /** A drive matrix that waits for `finish` (with an error: fails), and the signals it got. */
  function heldDrive(valhalla: Valhalla) {
    const matrix = valhalla.matrix.bind(valhalla);
    let finish!: (error?: Error) => void;
    const held = new Promise<Error | undefined>((resolve) => {
      finish = resolve;
    });
    const matrices = vi.spyOn(valhalla, "matrix").mockImplementationOnce(async (...args) => {
      const error = await held;
      if (error) throw error;
      args[3]?.throwIfAborted();
      return matrix(...args);
    });
    const drives = () => matrices.mock.calls.filter((c) => c[2] === "auto").map((c) => c[3]);
    return { finish, drives };
  }

  it("cancels a preview's work once no request has come back for it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { deps } = setup();
      const { finish, drives } = heldDrive(deps.valhalla);
      const ask = () => {
        const request = new AbortController();
        const side = parkRideSide(deps, O, 1800, request.signal);
        side.catch(() => {});
        return { side, cancel: () => request.abort() };
      };
      const preview = ask();
      preview.cancel();
      await expect(preview.side).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(UNWANTED_MS - 1);
      // another request in time keeps it going, for as long as that one waits
      const full = ask();
      await vi.advanceTimersByTimeAsync(UNWANTED_MS * 3);
      expect(drives()).toHaveLength(1);
      expect(drives()[0]?.aborted).toBe(false);
      full.cancel();
      await expect(full.side).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(UNWANTED_MS);
      expect(drives()[0]?.aborted).toBe(true);
      // and nobody joins the cancelled one
      expect((await ask().side)?.offsets).toHaveLength(1);
      expect(drives()).toHaveLength(2);
      // whose late end leaves the new result alone
      finish();
      await vi.advanceTimersByTimeAsync(0);
      await ask().side;
      expect(drives()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tries itself when the preview it joined fails, but not for longer than its own time", async () => {
    const { deps, motis, query } = setup();
    const { finish, drives } = heldDrive(deps.valhalla);
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === JOINED_MS ? deadline.signal : timeout(ms),
    );
    try {
      const preview = parkRideSide(deps, O, 1800);
      const full = plan(deps, query("WALK,CAR"), new AbortController().signal);
      // everything but the held drive has run: the full plan has joined, without a matrix
      await new Promise((resolve) => setImmediate(resolve));
      expect(AbortSignal.timeout).toHaveBeenCalledWith(JOINED_MS);
      expect(drives()).toHaveLength(1);
      finish(new Error("Valhalla timed out"));
      await expect(preview).rejects.toThrow("Valhalla timed out");
      expect((await full).itineraries[0]?.legs[0]?.mode).toBe("CAR");
      expect(motis.lastPlan?.from.some((o) => o.mode === "CAR")).toBe(true);
      expect(drives()).toHaveLength(2);
      expect(drives()[1]?.aborted).toBe(false);
      deadline.abort();
      expect(drives()[1]?.aborted).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("expires access even when it is used again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { deps } = setup();
      const ask = () => parkRideSide(deps, O, 1800);
      await ask();
      vi.setSystemTime(Date.now() + 40_000);
      await ask();
      vi.setSystemTime(Date.now() + 40_000);
      await ask();
      expect(deps.valhalla.calls.filter((c) => c === "matrix auto")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is asked only with CAR at the start", async () => {
    const { motis, deps, query } = setup();
    motis.answer = answer("WALK");
    await plan(deps, query("WALK"));
    expect(deps.valhalla.calls).not.toContain("matrix auto");
    expect(motis.lastPlan?.from).toEqual([{ stopId: "hk", duration: 840, mode: "WALK" }]);
  });

  it("leaves car parks out that are farther than the drive allows", async () => {
    const { deps, query, motis } = setup();
    // 1800 s in all: 8 km at 10 m/s is 800 s, but not with only 900 s
    motis.answer = answer("WALK");
    const res = await plan({ ...deps, maxPrePostS: 900 }, query("WALK,CAR"));
    expect(motis.lastPlan?.from).toEqual([{ stopId: "hk", duration: 840, mode: "WALK" }]);
    expect(res.itineraries).toHaveLength(1);
  });
});

describe("withoutPointlessDrives", () => {
  const trip = (first: string, start: string, end: string) =>
    ({
      duration: 0,
      startTime: `2026-12-14T${start}:00Z`,
      endTime: `2026-12-14T${end}:00Z`,
      transfers: 0,
      legs: [{ mode: first }],
    }) as unknown as Parameters<typeof withoutPointlessDrives>[0][number];

  it("drops a drive when a trip without one leaves no earlier and arrives no later", () => {
    // Köln Neumarkt → Düsseldorf: by car to the S-Bahn 07:01–08:22, by tram and train 07:06–07:49
    const slow = trip("CAR", "07:01", "08:22");
    const tram = trip("WALK", "07:06", "07:49");
    const quick = trip("CAR", "06:38", "07:22");
    expect(withoutPointlessDrives([slow, tram, quick])).toEqual([tram, quick]);
    // nothing else to compare with: kept
    expect(withoutPointlessDrives([slow])).toEqual([slow]);
  });
});

describe("CarParks", () => {
  const rows: CarPark[] = [
    { id: "n1", name: "a", lat: 50.9, lon: 6.9, parkRide: true, hiking: false },
    { id: "n2", name: "b", lat: 50.91, lon: 6.9, parkRide: false, hiking: true },
    { id: "n3", name: "c", lat: 51.5, lon: 6.9, parkRide: true, hiking: false },
  ];

  it("finds those within a radius, nearest first, across grid cells", () => {
    const c = new CarParks(rows);
    const near = c.near({ lat: 50.9005, lon: 6.9 }, 2000);
    expect(near.map((p) => p.id)).toEqual(["n1", "n2"]);
    expect(c.near({ lat: 50.999, lon: 6.9 }, 12_000).map((p) => p.id)).toEqual(["n2", "n1"]);
  });

  // A test timeout can't interrupt a synchronous loop whose column index stops advancing.
  function withReadLimit(parks: CarPark[], limit: number) {
    const index = new CarParks(parks);
    // biome-ignore lint/complexity/useLiteralKeys: the grid is private to CarParks
    const cells = index["cells"];
    const get = cells.get.bind(cells);
    let reads = 0;
    cells.get = (key) => {
      if (++reads > limit) throw new Error("too many car park grid reads");
      return get(key);
    };
    return index;
  }

  it("skips the grid outside its latitude range, even at the poles", () => {
    for (const c of [withReadLimit(rows, 0), withReadLimit([], 0)])
      for (const lat of [90, -90, 89.999999, -89.999999])
        expect(c.near({ lat, lon: 0 }, 37_500)).toEqual([]);
  });

  it("bounds the longitude scan even when there are car parks near the pole", () => {
    // One row, three columns, with the farther car park visited first.
    const c = withReadLimit(
      [
        { id: "far", name: "a", lat: 89.98, lon: -0.1, parkRide: true, hiking: false },
        { id: "near", name: "b", lat: 89.99, lon: 0.1, parkRide: true, hiking: false },
      ],
      3,
    );
    expect(c.near({ lat: 90, lon: 180 }, 5000).map((p) => p.id)).toEqual(["near", "far"]);
  });

  it("loads the import's file, and nothing from a missing or broken one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "carparks-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "ok.json"), JSON.stringify([...rows, { id: 1 }]));
    writeFileSync(join(dir, "bad.json"), "{");
    expect((await CarParks.load(join(dir, "ok.json"))).size).toBe(3);
    expect((await CarParks.load(join(dir, "bad.json"))).size).toBe(0);
    expect((await CarParks.load(join(dir, "missing.json"))).size).toBe(0);
  });

  it("serves the car parks near a point", async () => {
    const { deps } = setup();
    const app = createApp(deps);
    const res = await app.request(`/api/v1/carparks?lat=${O.lat}&lon=${O.lon}&radius=1500`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      expect.objectContaining({ id: "w2", name: "Wanderparkplatz", hiking: true, parkRide: false }),
    ]);
    expect((await app.request("/api/v1/carparks?lat=x&lon=1")).status).toBe(400);
    expect((await app.request(`/api/v1/carparks?lat=1&lon=1&radius=9000`)).status).toBe(400);
  });
});
