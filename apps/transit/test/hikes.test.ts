import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it, vi } from "vitest";
import { distanceM, type LatLon, METRES_PER_DEG_LAT } from "../src/geo.ts";
import {
  candidates,
  climb,
  decodeCoords,
  din33466S,
  discoverHikes,
  type HikingRouteRow,
  HikingRoutes,
  resample,
  stagesOfRoute,
} from "../src/hikes.ts";
import type { MotisStop } from "../src/motis.ts";
import { createApp } from "../src/server.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const ORIGIN = { lat: 50.5, lon: 7.0 };
/** 2.5 h: the 3 h Stage of 12 km stays in whatever rounding. */
const MIN_S = 2.5 * 3600;
const KM = 1000;
/** A route 30 km due east of ORIGIN; stops on it at 0, 8, 14, 20 and 28 km. */
const along = (km: number) => offset(ORIGIN, 0, km * KM);
const line = (fromKm: number, toKm: number, id: string, name: string, network?: string) => {
  const points: Array<[number, number]> = [];
  for (let km = fromKm; km <= toKm; km += 0.5) {
    const p = along(km);
    points.push([p.lon, p.lat]);
  }
  return { id, name, network, lengthM: (toKm - fromKm) * KM, line: encodePolyline(points, 5) };
};
const ROUTES: HikingRouteRow[] = [line(0, 30, "r1", "Höhenweg", "rwn")];
const stop = (id: string, km: number, northM = 0): MotisStop =>
  ({ stopId: id, name: id, ...offset(along(km), northM, 0), modes: ["BUS"] }) as MotisStop;
const STOPS = [stop("S0", 0), stop("S8", 8), stop("S14", 14), stop("S20", 20), stop("S28", 28)];
/** Home and its stop, 3 km north of the route's start (out of reach of it on foot). */
const HOME = offset(ORIGIN, 3000, 0);
const HOME_STOP = stop("H", 0, 3200);
const TRAVEL_MIN: Record<string, number> = { S0: 60, S8: 30, S14: 40, S20: 50, S28: 90 };

class OneToAllMotis extends FakeMotis {
  calls: Array<{ stopId: string; time: number; maxMinutes: number }> = [];
  timetable: string | undefined;
  async oneToAllTimetable() {
    return this.timetable;
  }
  async oneToAll(stopId: string, time: Date, maxMinutes: number) {
    this.calls.push({ stopId, time: time.getTime(), maxMinutes });
    return STOPS.map((s) => ({ stop: s, minutes: TRAVEL_MIN[s.stopId] ?? 0 }));
  }
}

class HeightValhalla extends FakeValhalla {
  climbM = 0;
  asked: LatLon[][] = [];
  override async heights(points: LatLon[]) {
    this.asked.push(points);
    return points.map((_, i) => (i ? 100 + this.climbM : 100));
  }
}

function setup(routes = ROUTES) {
  const motis = new OneToAllMotis([HOME_STOP, ...STOPS], () => ({ direct: [], itineraries: [] }));
  const valhalla = new HeightValhalla([]);
  return {
    motis,
    valhalla,
    deps: { motis: motis.asMotis(), valhalla, hikingRoutes: new HikingRoutes(routes) },
  };
}

describe("DIN 33466 and heights", () => {
  it("times a hike by distance and climb", () => {
    expect(din33466S(12_000, 0, 0)).toBe(3 * 3600);
    // 4 km flat = 1 h; 600 m up = 2 h: 2 h + 1 h / 2
    expect(din33466S(4000, 600, 0)).toBe(2.5 * 3600);
  });
  it("leaves out ups and downs under the terrain model's noise", () => {
    expect(climb([100, 103, 101, 104, 120, 110, 140])).toEqual({ ascentM: 50, descentM: 10 });
  });
  it("samples a line every step, its ends included", () => {
    const points = resample([along(0), along(0.12), along(0.2)], 50);
    expect(points.length).toBe(5);
    expect(distanceM(points[0] as LatLon, along(0))).toBeLessThan(0.01);
    expect(distanceM(points[2] as LatLon, along(0.1))).toBeLessThan(0.5);
    expect(distanceM(points[4] as LatLon, along(0.2))).toBeLessThan(0.01);
  });
});

describe("HikingRoutes", () => {
  it("finds the routes near a point and where along them", () => {
    const routes = new HikingRoutes(ROUTES);
    const hit = routes.near(offset(along(10), 300, 0), 600).get(0);
    expect(hit?.alongM).toBeCloseTo(10_000, -2);
    expect(hit?.offM).toBeCloseTo(300, -1);
    expect(routes.near(offset(along(10), 900, 0), 600).size).toBe(0);
  });
  it("cuts a stretch out of a route in the order asked", () => {
    const routes = new HikingRoutes(ROUTES);
    const route = routes.route("r1");
    if (!route) throw new Error("no route");
    const back = routes.slice(route, 9000, 3000);
    expect(back[0]?.lon).toBeCloseTo(along(9).lon, 3);
    expect(back[back.length - 1]?.lon).toBeCloseTo(along(3).lon, 3);
  });
  it("decodes a line straight into lon, lat pairs", () => {
    const points: Array<[number, number]> = [
      [7.00001, 50.5],
      [-0.12345, 51.50001],
      [179.99999, -89.9],
    ];
    const flat = decodeCoords(encodePolyline(points, 5));
    expect(flat).toHaveLength(6);
    points.forEach(([lon, lat], i) => {
      expect(flat[2 * i]).toBeCloseTo(lon, 4);
      expect(flat[2 * i + 1]).toBeCloseTo(lat, 4);
    });
    expect(decodeCoords("")).toHaveLength(0);
  });
  it("skips rows without a line", () => {
    expect(new HikingRoutes([{ id: "r1" } as HikingRouteRow, ...ROUTES]).size).toBe(1);
  });

  it("finds route 65,537 across an ocean of empty cells", { timeout: 60_000 }, () => {
    const short = {
      ...line(0, 1, "r0", "Nearby"),
      line: encodePolyline(
        [
          [-150, -31],
          [-149.99, -31],
        ],
        5,
      ),
    };
    const rows = Array.from({ length: 65_536 }, (_, i) => ({ ...short, id: `r${i}` }));
    rows.push(line(0, 1, "r65536", "Here"));
    const routes = new HikingRoutes(rows);
    expect(routes.size).toBe(65_537);
    expect([...routes.near(along(0.1), 100).keys()]).toEqual([65_536]);
    expect(routes.route("r65536")?.name).toBe("Here");
  });

  it("indexes a line past 32,767 points and the next route", { timeout: 60_000 }, () => {
    const points = Array.from({ length: 32_780 }, (_, i): [number, number] => [
      -1 + i * 0.0001,
      -0.16,
    ]);
    const long = { id: "long", name: "Long", line: encodePolyline(points, 5), lengthM: 365_000 };
    const routes = new HikingRoutes([long, ...ROUTES]);
    for (const i of [1, 255, 256, 257, 32_769, points.length - 1]) {
      const [lon, lat] = points[i] as [number, number];
      const hit = routes.near({ lon, lat }, 1).get(0);
      expect(hit?.offM).toBeLessThan(0.1);
      expect(hit?.alongM).toBeCloseTo(i * 11.12, -3);
    }
    expect([...routes.near(along(8), 50).keys()]).toEqual([1]);
  });

  it("finds all 256 segments in a cell, including the next range after a cache eviction", () => {
    const points = Array.from({ length: 270 }, (_, i): [number, number] => [
      0.001 + 0.00002 * i,
      0.003,
    ]);
    const row = { id: "r", name: "R", line: encodePolyline(points, 5), lengthM: 600 };
    const others = Array.from({ length: 5_001 }, (_, i) => line(0, 1, `x${i}`, "Far away"));
    const routes = new HikingRoutes([row, ...others]);
    // Inside segment 256, then on the last point of the following range.
    const query = () =>
      [0.00611, 0.00638].map((lon) => routes.near({ lon, lat: 0.003 }, 0.5).get(0));
    const before = query();
    expect(before.map((hit) => Math.round(hit?.alongM ?? 0))).toEqual([568, 598]);
    for (const other of others) routes.route(other.id);
    expect(query()).toEqual(before);
  });

  it("keeps the first equal hit on a retraced line, including the exact search radius", () => {
    const row = {
      id: "return",
      name: "Out and back",
      line: encodePolyline(
        [
          [-0.02, 0],
          [0.02, 0],
          [-0.02, 0],
        ],
        5,
      ),
      lengthM: 8_896,
    };
    const routes = new HikingRoutes([row]);
    const p = { lon: 0, lat: 0.01 };
    const radius = p.lat * METRES_PER_DEG_LAT;
    const hit = routes.near(p, radius).get(0);
    expect(hit?.offM).toBe(radius);
    expect(hit?.alongM).toBeCloseTo(2_224, -1);
    expect(routes.near(p, radius - 0.01).size).toBe(0);
  });

  it("handles huge jumps without filling a continent of cells and bounds polar searches", () => {
    const row = {
      id: "r",
      name: "R",
      line: encodePolyline(
        [
          [-120, -40],
          [120, 40],
          [120.01, 40],
        ],
        5,
      ),
      lengthM: 10_000_000,
    };
    const routes = new HikingRoutes([row]);
    expect(routes.near({ lon: 0, lat: 0 }, 1).get(0)?.offM).toBeLessThan(0.1);
    expect(routes.near({ lon: 120.01, lat: 40 }, 1).get(0)?.offM).toBeLessThan(1);
    expect(routes.near({ lon: 0, lat: 90 }, 600).size).toBe(0);
  });

  it("merges large jumps in cell and segment order, preserving tied hits and route order", () => {
    const row = (id: string, points: [number, number][]) => ({
      id,
      name: id,
      line: encodePolyline(points, 5),
      lengthM: 320_000,
    });
    const p = { lon: 0, lat: 0 };
    const retraced = row("r", [
      [0, 0],
      [1, 1],
      [0.2, 0],
      [0, 0],
      [0.02, 0],
    ]);
    expect(new HikingRoutes([retraced]).near(p, 600).get(0)).toEqual({ alongM: 0, offM: 0 });
    const jump = row("a", [
      [0, 0],
      [1, 1],
    ]);
    const short = row("b", [
      [0, 0],
      [0.02, 0],
    ]);
    const firstCell = row("c", [
      [-0.01, 0],
      [0, 0],
    ]);
    const routes = new HikingRoutes([jump, short, firstCell]);
    expect([...routes.near(p, 600).keys()]).toEqual([2, 0, 1]);
  });

  it("reads compact and one-route-per-line JSON identically, even after the file changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hikes-"));
    try {
      const file = join(dir, "hiking-routes.json");
      const rows = [...ROUTES, line(0, 20, "r2", 'Δρομή\n"a",\u2028𐍈')];
      await writeFile(file, JSON.stringify({ routes: rows }));
      const compact = await HikingRoutes.load(file);
      await writeFile(file, `{"routes":[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}`);
      const indexed = await HikingRoutes.load(file);
      await writeFile(file, '{"routes":[\n\n]}');
      expect((await HikingRoutes.load(file)).size).toBe(0);
      expect(indexed.size).toBe(2);
      expect(indexed.route("r2")?.name).toBe(rows[1]?.name);
      expect(indexed.near(along(10), 600)).toEqual(compact.near(along(10), 600));
      expect([...indexed.near(along(10), 600).keys()]).toEqual([0, 1]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("discoverHikes", () => {
  it("offers one Stage per route, between two stops a trip reaches, the quickest there and back first", async () => {
    const { deps, motis, valhalla } = setup([...ROUTES, line(0, 30, "r2", "Nebenweg")]);
    const t = Date.UTC(2026, 5, 6, 6, 0);
    const stages = await discoverHikes(deps, HOME, new Date(t), MIN_S, 6 * 3600, 3 * 3600);
    // on both routes the best is 8 → 20 km (30 + 50 min there and back, 3 h on foot); the
    // regional route ahead of the unclassified one. The two share the trail: the second
    // gives its next best, not the same Stage between the same places again
    expect(stages.map((s) => [s.route.name, s.from.name, s.to.name])).toEqual([
      ["Höhenweg", "S8", "S20"],
      ["Nebenweg", "S14", "S0"],
    ]);
    expect(valhalla.asked).toHaveLength(2); // no heights for the shared pair or a route already in
    const [first] = stages;
    expect(first?.lengthM).toBeCloseTo(12_000, -2);
    expect(first?.hikeS).toBeCloseTo(3 * 3600, -2);
    expect(first?.from.travelS).toBeGreaterThan(30 * 60);
    const shape = decodePolyline(first?.shape ?? "", 5);
    expect(shape[0]?.[0]).toBeCloseTo(along(8).lon, 4);
    expect(shape[shape.length - 1]?.[0]).toBeCloseTo(along(20).lon, 4);
    // from the home stop, after the walk to it, for what's left of the travel time
    const walkS = (3200 - 3000) / 1.2;
    expect(motis.calls).toHaveLength(1);
    expect(motis.calls[0]?.stopId).toBe("H");
    expect(Math.abs((motis.calls[0]?.time ?? 0) - (t + walkS * 1000))).toBeLessThan(5000);
    expect(motis.calls[0]?.maxMinutes).toBeCloseTo((3 * 3600 - walkS) / 60, 0);
  });

  it("keeps MOTIS order on a tie even when the western stop is looked up first", async () => {
    const { deps, motis } = setup();
    motis.oneToAll = async () => [
      { stop: stop("East", 20), minutes: 40 },
      { stop: stop("West", 0), minutes: 40 },
    ];
    const [stage] = await discoverHikes(deps, HOME, new Date(), MIN_S, 6 * 3600, 3 * 3600);
    expect([stage?.from.name, stage?.to.name]).toEqual(["East", "West"]);
  });

  it("chooses the earliest arrival by id and then name before applying the lower travel limit", async () => {
    const { deps, motis } = setup();
    motis.stops.push(stop("H2", 0, 3300));
    const platform = stop("A", 0);
    const other = { ...stop("A2", 1), name: "A" };
    motis.oneToAll = async (id) =>
      id === "H"
        ? [
            { stop: platform, minutes: 70 },
            { stop: other, minutes: 65 },
            { stop: stop("B", 14), minutes: 80 },
            { stop: stop("C", 28), minutes: 95 },
          ]
        : [{ stop: platform, minutes: 40 }];
    // The second start reaches A too soon. Neither A's later trip nor A2 should qualify.
    const [stage] = await discoverHikes(
      deps,
      HOME,
      new Date(),
      MIN_S,
      21600,
      7200,
      undefined,
      3600,
    );
    expect([stage?.from.stopId, stage?.to.stopId]).toEqual(["B", "C"]);
  });

  it("keeps the first pairs on tied scores, even when a better pair arrives later", () => {
    const stops = STOPS.map((s, i) => ({ ...s, alongM: i * 5000, offM: 0 }));
    const list = candidates(0, stops, 7200, 21600, (a, b) =>
      a.stopId === "S28" && b.stopId === "S0" ? 0 : 1,
    );
    expect(list.map((c) => [c.from.stopId, c.to.stopId])).toEqual([
      ["S28", "S0"],
      ["S0", "S8"],
      ["S0", "S14"],
    ]);
  });

  it("stops timing when full and never fills in from beyond the first 24 pairs", async () => {
    const routes = Array.from({ length: 25 }, (_, i) => line(20 * i, 20 * i + 14, `r${i}`, "Weg"));
    const { deps, motis, valhalla } = setup(routes);
    motis.oneToAll = async () =>
      routes.flatMap((_, i) => [
        { stop: stop(`A${i}`, 20 * i), minutes: 30 },
        { stop: stop(`B${i}`, 20 * i + 14), minutes: 40 },
      ]);
    const search = () => discoverHikes(deps, HOME, new Date(), MIN_S, 21600, 7200);
    expect(await search()).toHaveLength(10);
    expect(valhalla.asked).toHaveLength(10);
    valhalla.asked.length = 0;
    valhalla.climbM = 3000;
    expect(await search()).toEqual([]);
    expect(valhalla.asked).toHaveLength(24);
  });

  it("stops on cancellation during a height lookup instead of trying the next pair", async () => {
    const { deps } = setup();
    const cancel = new AbortController();
    const heights = vi.fn(async () => {
      cancel.abort();
      throw cancel.signal.reason;
    });
    await expect(
      discoverHikes({ ...deps, heights }, HOME, new Date(), MIN_S, 21600, 7200, cancel.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(heights).toHaveBeenCalledTimes(1);
  });

  it("reuses just the ranked pairs across length edits, checking walks and heights again", async () => {
    const { deps, motis, valhalla } = setup();
    motis.timetable = "today";
    const cached = { ...deps, hikeTimetable: "tt.bin" };
    const time = new Date(0);
    for (const [min, max] of [
      [10800, 21600],
      [7200, 14400],
      [18000, 28800],
    ] as const) {
      const actual = await discoverHikes(cached, HOME, time, min, max, 7200);
      expect(actual).toEqual(await discoverHikes(setup().deps, HOME, time, min, max, 7200));
    }
    valhalla.climbM = 3000;
    expect(await discoverHikes(cached, HOME, time, 10800, 21600, 7200)).toEqual([]);
    expect(valhalla.calls).toEqual(Array(4).fill("matrix pedestrian"));
    expect(motis.calls).toHaveLength(1);
  });

  it("only reuses identical trips with a known timetable, briefly and within a fixed bound", async () => {
    vi.useFakeTimers();
    try {
      const { deps, motis } = setup();
      const search = (home = HOME, time = 0, min = 0) =>
        discoverHikes(
          { ...deps, hikeTimetable: "tt.bin" },
          home,
          new Date(time),
          10800,
          21600,
          7200,
          undefined,
          min,
        );
      await search();
      await search(); // unverified server
      motis.timetable = "today";
      await search();
      await search(offset(HOME, 10, 0)); // same station, different walk
      await search(HOME, 60_000);
      await search(HOME, 0, 3600);
      motis.timetable = "tomorrow";
      await search();
      vi.advanceTimersByTime(31_000);
      await search();
      expect(motis.calls).toHaveLength(8);
      for (let i = 1; i <= 10; i++) await search(HOME, i * 60_000);
      expect(deps.hikingRoutes.shortlists.size).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts out of town when asked to: no Stage from a stop reached sooner", async () => {
    const { deps } = setup();
    const stages = await discoverHikes(
      deps,
      HOME,
      new Date(),
      MIN_S,
      6 * 3600,
      3 * 3600,
      undefined,
      35 * 60,
    );
    expect(stages.length).toBeGreaterThan(0);
    expect(stages.every((s) => (s.from.travelS ?? 0) >= 35 * 60)).toBe(true);
  });

  it("times a Stage with the climb along it, the heights every 50 m", async () => {
    const { deps, valhalla } = setup();
    valhalla.climbM = 200;
    const [stage] = await discoverHikes(deps, HOME, new Date(), MIN_S, 6 * 3600, 3 * 3600);
    expect(stage).toMatchObject({ ascentM: 200, descentM: 0 });
    expect(stage?.hikeS).toBe(din33466S(stage?.lengthM ?? 0, 200, 0));
    const asked = valhalla.asked[0] ?? [];
    expect(asked.length).toBeCloseTo((stage?.lengthM ?? 0) / 50, -1);
  });

  it("takes the heights from `heights` when given (the terrain archive)", async () => {
    const { deps, valhalla } = setup();
    const heights = async (points: LatLon[]) => points.map((_, i) => 300 + i);
    const [stage] = await discoverHikes(
      { ...deps, heights },
      HOME,
      new Date(),
      MIN_S,
      6 * 3600,
      3 * 3600,
    );
    expect(valhalla.asked).toEqual([]);
    expect(stage?.ascentM).toBeGreaterThan(100);
  });

  it("gives no climb where heights are missing, not 0 m: Valhalla without elevation data", async () => {
    const { deps } = setup();
    const heights = async (points: LatLon[]) => points.map((_, i) => (i % 2 ? 100 : undefined));
    const stages = await discoverHikes(
      { ...deps, heights },
      HOME,
      new Date(),
      MIN_S,
      6 * 3600,
      3 * 3600,
    );
    expect(stages.length).toBeGreaterThan(0);
    for (const s of stages) {
      expect(s).not.toHaveProperty("ascentM");
      expect(s).not.toHaveProperty("descentM");
      expect(s.hikeS).toBe(din33466S(s.lengthM, 0, 0));
    }
    // and in the JSON the clients read: no field, so they show none
    expect(JSON.stringify(stages)).not.toContain("ascentM");
  });

  it("drops a Stage whose climb makes it longer than asked", async () => {
    const { deps, valhalla } = setup();
    valhalla.climbM = 3000;
    expect(await discoverHikes(deps, HOME, new Date(), MIN_S, 6 * 3600, 3 * 3600)).toEqual([]);
  });

  it("leaves out a Stage it couldn't get heights for: its time would be the flat one", async () => {
    const { deps, valhalla } = setup();
    valhalla.heights = async () => {
      throw new Error("valhalla down");
    };
    expect(await discoverHikes(deps, HOME, new Date(), MIN_S, 6 * 3600, 3 * 3600)).toEqual([]);
  });

  it("considers a stretch much shorter than asked: its climb can make it long enough", () => {
    const at = (id: string, km: number) => ({
      stopId: id,
      name: id,
      ...along(km),
      alongM: km * KM,
      offM: 0,
    });
    // 10 km are 2.5 h on the flat, with 1,500 m up 6.25 h by DIN: in a 5–8 h band
    const list = candidates(0, [at("A", 0), at("B", 10), at("C", 4)], 5 * 3600, 8 * 3600, () => 0);
    expect(list.map((c) => [c.from.stopId, c.to.stopId])).toEqual([
      ["A", "B"],
      ["B", "A"],
    ]);
  });

  it("keeps the order of tied pairs when reserving a height lookup for a longer stretch", () => {
    const stops = [0, ...Array.from({ length: 30 }, (_, i) => 2100 + i), 4100].map((alongM) => ({
      stopId: String(alongM),
      name: String(alongM),
      ...along(alongM / KM),
      alongM,
      offM: 0,
    }));
    const score = (a: { alongM: number }) => (a.alongM === 0 ? 1 : Number.POSITIVE_INFINITY);
    const best = (mode: "discovery" | "route") =>
      candidates(0, stops, 0, 7200, score, mode).map((c) => c.to.alongM);
    expect(best("discovery")).toEqual([2100, 2101, 2102]);
    expect(best("route")).toEqual([...Array.from({ length: 23 }, (_, i) => 2100 + i), 4100]);
  });

  it("finds nothing without a stop to start from", async () => {
    const { deps } = setup();
    expect(
      await discoverHikes(deps, offset(HOME, 20_000, 0), new Date(), 3600, 6 * 3600, 3600),
    ).toEqual([]);
  });
});

describe("stagesOfRoute", () => {
  it("finds a day hike when the most centred pairs are all too short", async () => {
    const { deps, motis, valhalla } = setup();
    // Five stops on each side of the picked point make 25 well-centred 6 km walks.
    // A longer Stage starts farther out, at S0.
    motis.stops.length = 0;
    motis.stops.push(stop("S0", 0));
    for (let i = 0; i < 5; i++) {
      motis.stops.push(stop(`A${i}`, 12 + i / 10), stop(`B${i}`, 18 + i / 10));
    }
    const stages = await stagesOfRoute(deps, "r1", along(15), 3 * 3600, 6 * 3600);
    expect(stages?.map((s) => s.from.name)).toEqual(["S0"]);
    expect(valhalla.asked.length).toBeLessThanOrEqual(24);
  });

  it("offers the Stages over the point picked, the one centred on it first", async () => {
    const { deps } = setup([...ROUTES, line(0, 30, "r2", "Panoramaweg")]);
    const read = vi.spyOn(deps.hikingRoutes, "at");
    const stages = await stagesOfRoute(deps, "r1", along(15), MIN_S, 6 * 3600);
    expect(read).not.toHaveBeenCalledWith(1);
    expect(stages?.map((s) => [s.from.name, s.to.name])).toEqual([
      ["S8", "S20"],
      ["S8", "S28"],
      ["S0", "S20"],
    ]);
    expect(await stagesOfRoute(deps, "r9", along(15), MIN_S, 6 * 3600)).toBeUndefined();
  });
});

describe("the hikes endpoints", () => {
  const app = (withRoutes = true) => {
    const { deps } = setup();
    return createApp({
      motis: deps.motis,
      valhalla: deps.valhalla,
      maxPrePostS: 1800,
      maxDirectS: 7200,
      ...(withRoutes ? { hikingRoutes: deps.hikingRoutes } : {}),
    });
  };
  const at = `lat=${HOME.lat}&lon=${HOME.lon}`;

  it("answers Stages, checks the limits, and says when it has no routes", async () => {
    const ok = await app().request(`/api/v1/hikes?${at}&time=${Date.now()}&travel=10800&min=9000`);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { stages: unknown[] }).stages).toHaveLength(1);
    expect((await app().request(`/api/v1/hikes?${at}&min=7200&max=3600`)).status).toBe(400);
    expect((await app().request(`/api/v1/hikes?${at}&travel=99999`)).status).toBe(400);
    expect((await app(false).request(`/api/v1/hikes?${at}`)).status).toBe(503);
  });

  it("waits for routes that are still loading, while the rest of the service answers", async () => {
    const { deps } = setup();
    let loaded = (_: HikingRoutes) => {};
    const loading = new Promise<HikingRoutes>((resolve) => {
      loaded = resolve;
    });
    const starting = createApp({
      motis: deps.motis,
      valhalla: deps.valhalla,
      maxPrePostS: 1800,
      maxDirectS: 7200,
      hikingRoutes: loading,
    });
    let answered = false;
    const hikes = Promise.resolve(
      starting.request(`/api/v1/hikes?${at}&time=${Date.now()}&travel=10800&min=9000`),
    ).finally(() => {
      answered = true;
    });
    expect((await starting.request("/health")).status).toBe(200);
    expect(answered).toBe(false);
    loaded(deps.hikingRoutes);
    expect((await hikes).status).toBe(200);
  });

  it("answers a route's Stages, unknown routes with 404", async () => {
    const p = along(15);
    const ok = await app().request(`/api/v1/hikes/route?id=r1&lat=${p.lat}&lon=${p.lon}&min=9000`);
    expect(((await ok.json()) as { stages: unknown[] }).stages).toHaveLength(3);
    expect(
      (await app().request(`/api/v1/hikes/route?id=r9&lat=${p.lat}&lon=${p.lon}`)).status,
    ).toBe(404);
    expect((await app().request(`/api/v1/hikes/route?id=x&lat=1&lon=1`)).status).toBe(400);
  });
});
