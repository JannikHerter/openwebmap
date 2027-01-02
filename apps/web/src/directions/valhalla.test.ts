import { readFileSync } from "node:fs";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { ROAD_ROUTE_LIMIT_M } from "@openwebmap/shared/region";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadPlan } from "../engine/core.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import recorded from "./fixtures/alternatives-geisingen-reutlingen.json" with { type: "json" };
import muenster from "./fixtures/alternatives-muenster-bicycle.json" with { type: "json" };
import {
  climb,
  closureSpots,
  costingOptions,
  DEFAULT_ROUTE_OPTIONS,
  distinctVia,
  fetchDepartureDuration,
  fetchJunctionRoute,
  fetchLiveRoute,
  fetchModeDuration,
  fetchPlaceDuration,
  fetchRoutes,
  fetchTrackRoute,
  forgetTabRide,
  hasSteps,
  mphAt,
  pickVia,
  type Route,
  type RouteOptions,
  routeLimitM,
  routeTimeoutMs,
  smoothHeights,
  type TravelMode,
  valhallaDateTime,
} from "./valhalla.ts";

/**
 * Whether the app asks if a closure is why a car's route misses its stops. The tests that answer
 * every trip with one recorded elsewhere leave these requests out.
 */
const asksThroughClosures = (init: RequestInit) =>
  String(init.body).includes('"ignore_closures":true');
vi.mock("../engine/core.ts", async (original) => {
  const real = await original<typeof import("../engine/core.ts")>();
  return { ...real, loadPlan: vi.fn(real.loadPlan) };
});
// before a test has an answer of its own for every download
beforeAll(async () => void (await loadPlan()));

describe("truck dimensions", () => {
  const truck = { ...DEFAULT_ROUTE_OPTIONS, vehicle: "truck" as const };
  it("sends the exact dimensions, including both ends of each range", () => {
    for (const [height, weight] of [
      [1.5, 2],
      [3.05, 18.25],
      [5, 60],
    ] as const) {
      expect(
        costingOptions("auto", { ...truck, truckHeightM: height, truckWeightT: weight }, true),
      ).toMatchObject({ truck: { height, weight } });
    }
  });
  it("never substitutes a different truck for invalid saved dimensions", () => {
    for (const truckHeightM of [1.4, 6, NaN, Infinity])
      expect(() => costingOptions("auto", { ...truck, truckHeightM }, true)).toThrow(RangeError);
    for (const truckWeightT of [1, 184.5])
      expect(() => costingOptions("auto", { ...truck, truckWeightT }, true)).toThrow(RangeError);
  });
});

describe("the router's lower bounds for long rides (ADR 0023)", () => {
  it("are built for exactly the bikes the app asks for", () => {
    const source = readFileSync(
      new URL("../../../../infra/valhalla/lower-bounds/lower_bounds.cc", import.meta.url),
      "utf8",
    );
    const built = [...source.matchAll(/\{"bicycle", R"\((.*?)\)"\}/g)].map((m) =>
      JSON.parse(m[1] ?? ""),
    );
    const bikes: RouteOptions["bikeType"][] = ["city", "ebike", "road", "mountain"];
    const asked = bikes.map((bikeType) => {
      const options = costingOptions("bicycle", { ...DEFAULT_ROUTE_OPTIONS, bikeType }, false);
      // Valhalla's default, which the bounds have too
      const { use_ferry, ...bike } = options.bicycle as Record<string, unknown>;
      expect(use_ferry).toBe(0.5);
      return bike;
    });
    expect(built).toEqual(asked);
  });
});

describe("distinctVia", () => {
  // Freiburg → Konstanz: both routes were "via B31, B33"; the second turns off at Hüfingen
  const best = {
    via: ["B31", "B33"],
    lengthM: 125_000,
    roads: { B31: 70_000, B33: 29_000, A81: 20_000 },
  };
  const alt = {
    via: ["B31", "B33"],
    lengthM: 138_000,
    roads: { B31: 61_000, B33: 29_000, A81: 33_000, B27: 9_000, "E 41": 33_000 },
  };

  it("names the road an alternative has to itself when the labels would be the same", () => {
    const [a, b] = distinctVia([best, alt]);
    expect(a?.via).toEqual(["B31", "B33"]);
    // 13 km more A81 than the best route (the E 41 is the same road)
    expect(b?.via).toEqual(["A81", "B31"]);
  });

  it("leaves labels that already differ, and routes without road lengths", () => {
    const other = { ...alt, via: ["B27", "B31"] };
    expect(distinctVia([best, other])[1]).toBe(other);
    const bare = { via: ["B31", "B33"], lengthM: 138_000 };
    expect(distinctVia([best, bare])[1]).toBe(bare);
  });

  it("keeps the label when no road is the alternative's own (under 1 km and 5 %)", () => {
    const close = { ...alt, roads: { B31: 70_000, B33: 29_000, A81: 20_500 } };
    expect(distinctVia([best, close])[1]?.via).toEqual(["B31", "B33"]);
  });

  it("compares with every earlier route, in either order of the names", () => {
    // the B27 is the second route's too: only the L185 is the third's own
    const third = {
      ...alt,
      via: ["B33", "B31"],
      roads: { B31: 60_000, B33: 29_000, B27: 9_000, L185: 8_000 },
    };
    const [, b, c] = distinctVia([best, alt, third]);
    expect(b?.via).toEqual(["A81", "B31"]);
    expect(c?.via).toEqual(["L185", "B33"]);
  });
});

describe("pickVia", () => {
  it("names the roads that carry most of the route, as refs", () => {
    // Köln → Düsseldorf: maneuver names said "K 4" for 26 km of A 57
    const lengths = new Map([
      ["A 57", 25.0],
      ["A 46", 4.0],
      ["Auf'm Hennekamp", 1.2],
      ["K 4", 1.2],
    ]);
    expect(pickVia(lengths, 39.8)).toEqual(["A57", "A46"]);
  });

  it("prefers national refs over European route numbers", () => {
    expect(
      pickVia(
        new Map([
          ["E 35", 50],
          ["A 3", 49],
        ]),
        100,
      ),
    ).toEqual(["A3"]);
  });

  it("drops minor roads below 10 % of the route", () => {
    expect(
      pickVia(
        new Map([
          ["Hauptstraße", 9],
          ["Nebenweg", 0.5],
        ]),
        10,
      ),
    ).toEqual(["Hauptstraße"]);
  });
});

it("a remembered fuel-saving setting leaves the moped's 45 km/h profile alone", () => {
  const eco = { ...DEFAULT_ROUTE_OPTIONS, eco: true };
  expect(costingOptions("auto", { ...eco, vehicle: "scooter" }, true)).toEqual(
    costingOptions("auto", { ...DEFAULT_ROUTE_OPTIONS, vehicle: "scooter" }, true),
  );
  expect(costingOptions("auto", eco, true)).toHaveProperty("auto.top_speed", 100);
  expect(costingOptions("auto", { ...eco, vehicle: "motorcycle" }, true)).toHaveProperty(
    "motorcycle.top_speed",
    100,
  );
});

describe("costingOptions on foot", () => {
  it("walks and hikes favour footways, only a hike raises the SAC limit", () => {
    const hike = { ...DEFAULT_ROUTE_OPTIONS, walkType: "hike" as const, hikeDifficulty: 4 };
    const walking = {
      use_ferry: 0.5,
      walkway_factor: 0.75,
      sidewalk_factor: 0.85,
      use_tracks: 0.8,
    };
    expect(costingOptions("pedestrian", hike, false)).toEqual({
      pedestrian: { ...walking, max_hiking_difficulty: 4, use_hills: 0.8 },
    });
    expect(costingOptions("pedestrian", DEFAULT_ROUTE_OPTIONS, false)).toEqual({
      pedestrian: walking,
    });
    // the wheelchair wins: no mountain paths in a wheelchair
    expect(costingOptions("pedestrian", { ...hike, wheelchair: true }, false)).toEqual({
      pedestrian: { use_ferry: 0.5, type: "wheelchair" },
    });
  });
});

describe("routes by junction numbers", () => {
  afterEach(() => vi.unstubAllGlobals());
  const points = Array.from({ length: 11 }, (_, i): [number, number] => [7 + i / 1000, 51]);
  function answer(line: typeof points) {
    const last = line.length - 1;
    const summary = { length: 0.06, time: 15 };
    const leg = {
      shape: encodePolyline(line, 6),
      maneuvers: [
        { type: 1, instruction: "Bike", begin_shape_index: 0, end_shape_index: last },
        { type: 4, instruction: "Arrive", begin_shape_index: last, end_shape_index: last },
      ],
      summary,
      elevation: [10, 15, 20],
    };
    return Response.json({ trip: { legs: [leg], summary } });
  }

  it("joins eleven numbers at the tenth with one arrival and the directions and elevations of both parts", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const { locations, elevation_interval } = JSON.parse(String(init.body));
      expect(elevation_interval).toBe(30);
      const line = locations.length === 10 ? points.slice(0, 10) : points.slice(9);
      expect(locations).toMatchObject(
        line.map(([lon, lat], i) => ({
          lon,
          lat,
          type: i === 0 || i === line.length - 1 ? "break" : "via",
        })),
      );
      return answer(line);
    });
    vi.stubGlobal("fetch", fetch);
    const route = await fetchJunctionRoute(points, "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(route.shape).toEqual(points);
    expect(route.maneuvers.map((m) => [m.type, m.beginShapeIndex])).toEqual([
      [1, 0],
      [1, 9],
      [4, 10],
    ]);
    expect(route.legTimesS).toEqual([30]);
    expect(route.lengthM).toBeCloseTo(120);
    expect(route.elevation?.distancesM.at(-1)).toBeCloseTo(120);
  });

  it("keeps the original walk if avoiding a busy road misses a number", async () => {
    const walk: typeof points = [
      [7, 51],
      [7.001, 51.0005],
      [7.002, 51],
    ];
    const routes: { type: string }[][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/trace_attributes")) {
        const road = {
          use: "road",
          road_class: "secondary",
          sidewalk: "none",
          speed_limit: 90,
          length: 0.1,
          begin_shape_index: 0,
          end_shape_index: 1,
        };
        return Response.json({ edges: [road] });
      }
      const { locations, exclude_locations } = JSON.parse(String(init.body));
      routes.push(locations);
      return answer(
        exclude_locations
          ? [
              [7, 51],
              [7.002, 51],
            ]
          : walk,
      );
    });
    const route = await fetchJunctionRoute(walk, "pedestrian", DEFAULT_ROUTE_OPTIONS);
    expect(routes.map((locations) => locations[1]?.type)).toEqual(["via", "via"]);
    expect(route.shape).toEqual(walk);
  });

  it("takes the first pass at a junction even if the return pass is closer", async () => {
    const line: typeof points = [
      [7, 51],
      [7.001, 51.0002],
      [7.002, 51],
      [7.001, 51],
      [7.001, 51.002],
    ];
    vi.stubGlobal("fetch", async () => answer(line));
    const route = await fetchJunctionRoute(
      [...points.slice(0, 3), [7.001, 51.002]],
      "bicycle",
      DEFAULT_ROUTE_OPTIONS,
    );
    expect(route.shape).toEqual(line);
  });

  function requestedLine(init: RequestInit): typeof points {
    const { locations } = JSON.parse(String(init.body));
    return locations.map(({ lon, lat }: { lon: number; lat: number }) => [lon, lat]);
  }

  it.each([
    { tenth: 9, split: 8 }, // turn back at the tenth number
    { tenth: 7, split: 6 }, // the ninth is a reversal too, and the tenth repeats the eighth
  ])("moves the split before the reversals to index $split", async ({ tenth, split }) => {
    const ride: typeof points = [...points.slice(0, 9), [7 + tenth / 1000, 51], [7.008, 51]];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => answer(requestedLine(init)));
    vi.stubGlobal("fetch", fetch);
    const route = await fetchJunctionRoute(ride, "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect(route.shape).toEqual(ride);
    expect(route.maneuvers.map((m) => m.beginShapeIndex)).toEqual([0, split, 10]);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("refuses two different roads at the junction shared by two requests", async () => {
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const line = requestedLine(init);
      const start = line[0];
      if (start && start[0] !== 7) start[1] += 0.0001;
      return answer(line);
    });
    await expect(
      fetchJunctionRoute(points, "bicycle", DEFAULT_ROUTE_OPTIONS),
    ).rejects.toMatchObject({ noRoute: true });
  });

  it("accepts a junction on a segment but refuses one missed or only passed out of order", async () => {
    const line: typeof points = [
      [7, 51],
      [7.003, 51],
    ];
    vi.stubGlobal("fetch", async () => answer(line));
    const plan = (p: typeof points) => fetchJunctionRoute(p, "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect((await plan(points.slice(0, 4))).shape).toEqual(line);
    await expect(
      plan([
        [7, 51],
        [7.001, 51.00043],
        [7.003, 51],
      ]),
    ).rejects.toMatchObject({ noRoute: true });
    await expect(
      plan([
        [7, 51],
        [7.002, 51],
        [7.001, 51],
        [7.003, 51],
      ]),
    ).rejects.toMatchObject({ noRoute: true });
  });
});

describe("following a GPX track", () => {
  afterEach(() => vi.unstubAllGlobals());
  const points = [0, 1, 2, 3].map((i): [number, number] => [7 + i / 1000, 51]);
  const piece = (line: LngLat[], length = 0.07) => ({
    legs: [
      {
        shape: encodePolyline(line, 6),
        maneuvers: [{ type: 4, instruction: "Arrive", begin_shape_index: 1, end_shape_index: 1 }],
      },
    ],
    summary: { length, time: 15 },
  });
  const trip = (i: number) => piece(points.slice(i, i + 2));
  const split = { trip: trip(0), alternates: [{ trip: trip(2) }] };

  it("keeps the recorded points on a sparse motorway between two dense stretches", async () => {
    // Taking every third point turned three 1.1 km stretches into a gap over 3 km.
    const dense = (lon: number) =>
      Array.from({ length: 1500 }, (_, i): LngLat => [lon + i / 10000, 51]);
    const sparse = [7.15, 7.166, 7.182, 7.198].map((lon): LngLat => [lon, 51]);
    const track = [...dense(7), ...sparse, ...dense(7.199)];
    let sent: LngLat[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const { shape } = JSON.parse(String(init.body)) as { shape: { lon: number; lat: number }[] };
      sent = shape.map(({ lon, lat }) => [lon, lat]);
      return Response.json({ trip: piece(track, 25) });
    });
    await fetchTrackRoute(track, "auto", DEFAULT_ROUTE_OPTIONS);
    expect(sent.length).toBeLessThanOrEqual(1500);
    expect(sent[0]).toEqual(track[0]);
    expect(sent.at(-1)).toEqual(track.at(-1));
    expect(sent).toEqual(expect.arrayContaining(sparse));
    expect(sent.slice(1).every((p, i) => distanceM(sent[i] as LngLat, p) < 2000)).toBe(true);
  });

  it("rejects a successful match that dropped an isolated start or destination", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ trip: trip(0) }));
    const matched = points.slice(0, 2);
    const follow = (track: LngLat[]) => fetchTrackRoute(track, "auto", DEFAULT_ROUTE_OPTIONS);
    // A small snap is fine. A missing end can also be too close to split the trace.
    await expect(follow([...matched, [7.0013, 51]])).resolves.toMatchObject({ shape: matched });
    for (const lon of [7.01, 7.3]) {
      await expect(follow([[lon, 51], ...matched])).rejects.toMatchObject({ noRoute: true });
      await expect(follow([...matched, [lon, 51]])).rejects.toMatchObject({ noRoute: true });
    }
  });

  it("accepts a straight road over 2 km only when the router follows the same segment", async () => {
    const from: LngLat = [7.001, 51];
    const to: LngLat = [7.034, 51];
    const line: LngLat[] = [[7, 51], from, to, [7.035, 51]];
    const parts = { trip: piece(line.slice(0, 2)), alternates: [{ trip: piece(line.slice(2)) }] };
    let link = piece([from, to], 2.32);
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json(url.endsWith("/trace_route") ? parts : { trip: link }),
    );
    const follow = (track = line) => fetchTrackRoute(track, "auto", DEFAULT_ROUTE_OPTIONS);
    expect((await follow()).shape).toEqual(line);
    // Valhalla can round one end differently or repeat the other.
    const rounded: LngLat = [7.001001, 51];
    link = piece([rounded, to, to], 2.32);
    expect((await follow([[7, 51], rounded, to, [7.035, 51]])).lengthM).toBeCloseTo(2460);
    const bend: LngLat = [7.02, 51.001];
    // The match skipped a bend in the file, or the link adds a detour or moves a matched end.
    await expect(follow([...line.slice(0, 2), bend, ...line.slice(2)])).rejects.toMatchObject({
      noRoute: true,
    });
    link = piece([from, bend, to], 2.4);
    await expect(follow()).rejects.toMatchObject({ noRoute: true });
    link = piece([[7.0011, 51], to], 2.31);
    await expect(follow()).rejects.toMatchObject({ noRoute: true });
  });

  it("routes the gap without adding a stop or losing the destination", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/trace_route")) return Response.json(split);
      expect(JSON.parse(String(init.body))).toMatchObject({
        costing: "bicycle",
        locations: [
          { lon: 7.001, lat: 51 },
          { lon: 7.002, lat: 51 },
        ],
      });
      return Response.json({ trip: trip(1) });
    });
    const route = await fetchTrackRoute(points, "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect(route.shape).toEqual(points);
    expect(route.lengthM).toBeCloseTo(210);
    expect(route.legTimesS).toEqual([45]);
    expect(route.maneuvers).toHaveLength(1);
    expect(route.maneuvers[0]?.stop).toBeUndefined();
  });

  it("refuses a partial route when the gap cannot be routed", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/trace_route")
        ? Response.json(split)
        : Response.json({ error_code: 442 }, { status: 400 }),
    );
    await expect(fetchTrackRoute(points, "bicycle", DEFAULT_ROUTE_OPTIONS)).rejects.toMatchObject({
      noRoute: true,
    });
  });
});

describe("walking along a busy road", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("goes round the section without a sidewalk and keeps a way through if necessary", async () => {
    const from: [number, number] = [9, 48];
    const to: [number, number] = [9.004, 48];
    const trip = (time: number, lat = 48) => ({
      summary: { length: 0.3, time },
      legs: [
        {
          shape: encodePolyline([from, [9.002, lat], to], 6),
          maneuvers: [{ type: 1, street_names: ["Rue du Moulin"] }],
        },
      ],
    });
    const road = trip(200);
    const path = (time: number) => trip(time, 48.001);
    let edge: Record<string, unknown> = { road_class: "secondary", speed_limit: 90 };
    let detour = path(225);
    let alternative = road;
    const asks: Array<{ exclude_locations?: { lon: number }[] }> = [];
    let checks = 0;
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      if (input.endsWith("/trace_attributes")) {
        checks++;
        const at = { use: "road", length: 0.15, ...edge };
        return Response.json({
          edges:
            body.encoded_polyline === road.legs[0]?.shape
              ? [
                  { ...at, sidewalk: "left", begin_shape_index: 0, end_shape_index: 1 },
                  { ...at, sidewalk: "none", begin_shape_index: 1, end_shape_index: 2 },
                ]
              : [{ use: "footway", length: 0.3 }],
        });
      }
      asks.push(body);
      return Response.json(
        body.exclude_locations
          ? { trip: detour, alternates: [{ trip: alternative }] }
          : { trip: road },
      );
    });
    const walk = async () =>
      (await fetchRoutes([from, to], "pedestrian", DEFAULT_ROUTE_OPTIONS)).map((r) => r.timeS);
    expect(await walk()).toEqual([225]);
    expect(asks[1]?.exclude_locations).toHaveLength(1);
    expect(asks[1]?.exclude_locations?.[0]?.lon).toBeCloseTo(9.003, 6);
    // the road, the way round and its alternative: the labels take no request of their own
    expect(checks).toBe(3);
    detour = road;
    expect(await walk()).toEqual([200]);
    expect(asks).toHaveLength(4);
    alternative = path(240);
    expect(await walk()).toEqual([240]);
    // a town street without the tag, and a quiet lane, are no reason to go round
    for (const quiet of [
      { road_class: "primary", speed_limit: 50 },
      { road_class: "unclassified", speed_limit: 100 },
    ]) {
      edge = quiet;
      asks.length = 0;
      expect(await walk()).toEqual([200]);
      expect(asks).toHaveLength(1);
    }
  });
});

describe("maneuverIcon", () => {
  it("maps u-turns and forks to the correct side (Valhalla: 12 = right, 13 = left)", async () => {
    const { maneuverIcon } = await import("./maneuvers.ts");
    expect(maneuverIcon({ type: 12 })).toBe("uturn-right");
    expect(maneuverIcon({ type: 13 })).toBe("uturn-left");
    expect(maneuverIcon({ type: 23 })).toBe("keep-right");
    expect(maneuverIcon({ type: 24 })).toBe("keep-left");
    expect(maneuverIcon({ type: 26 })).toBe("roundabout-enter");
    expect(maneuverIcon({ type: 27 })).toBe("roundabout-exit");
    expect(maneuverIcon({ type: 26, driveOnLeft: true })).toBe("roundabout-enter-clockwise");
    expect(maneuverIcon({ type: 27, driveOnLeft: true })).toBe("roundabout-exit-clockwise");
  });
});

describe("climb", () => {
  it("ignores small noise but counts real climbs and descents", () => {
    expect(climb([100, 101, 100, 101, 100, 101])).toEqual({ ascentM: 0, descentM: 0 });
    expect(climb([100, 110, 120, 115, 105, 130])).toEqual({ ascentM: 45, descentM: 15 });
  });
});

describe("valhallaDateTime", () => {
  it("gives local time in the region, in winter and summer", () => {
    expect(valhallaDateTime(Date.parse("2026-12-01T07:00:00Z"), "Europe/Berlin")).toBe(
      "2026-12-01T08:00",
    );
    expect(valhallaDateTime(Date.parse("2026-07-01T07:00:00Z"), "Europe/Berlin")).toBe(
      "2026-07-01T09:00",
    );
  });
  it("gives the time on the clocks of another zone, also on the days they change", () => {
    const at = Date.parse("2026-12-01T07:00:00Z");
    expect(valhallaDateTime(at, "Europe/Lisbon")).toBe("2026-12-01T07:00");
    expect(valhallaDateTime(at, "Europe/Helsinki")).toBe("2026-12-01T09:00");
    expect(valhallaDateTime(Date.parse("2027-03-28T00:59Z"), "Europe/Lisbon")).toBe(
      "2027-03-28T00:59",
    );
    expect(valhallaDateTime(Date.parse("2027-03-28T01:00Z"), "Europe/Lisbon")).toBe(
      "2027-03-28T02:00",
    );
  });
  it("writes midnight as 00:00 and rolls over the date", () => {
    expect(valhallaDateTime(Date.parse("2026-12-31T23:00:00Z"), "Europe/Berlin")).toBe(
      "2027-01-01T00:00",
    );
  });
});

describe("closureSpots", () => {
  it("takes spots along a closed stretch with its driving direction", () => {
    const spots = closureSpots({
      geometry: {
        type: "LineString",
        coordinates: [
          [7, 51],
          [7.001, 51],
          [7.002, 51],
          [7.003, 51],
          [7.004, 51],
        ],
      },
    });
    expect(spots.map((s) => s.lon)).toEqual([7.001, 7.002, 7.003]);
    expect(spots.every((s) => s.heading === 90 && s.heading_tolerance === 45)).toBe(true);
  });
  it("uses a point as it is, for both directions", () => {
    expect(closureSpots({ geometry: { type: "Point", coordinates: [7, 51] } })).toEqual([
      { lon: 7, lat: 51 },
    ]);
  });
  it("handles a two-point line", () => {
    expect(
      closureSpots({
        geometry: {
          type: "LineString",
          coordinates: [
            [7, 51],
            [7.001, 51],
          ],
        },
      }),
    ).toHaveLength(1);
  });
});

describe("routes around planned closures", () => {
  afterEach(() => vi.unstubAllGlobals());
  const points: [number, number][] = [
    [7, 51],
    [7.1, 51],
  ];
  const options = { ...DEFAULT_ROUTE_OPTIONS, avoidPlanned: true };
  const when = { time: Date.parse("2026-12-10T09:00:00Z"), arriveBy: true };
  const route = (chosen: RouteOptions = options) =>
    fetchRoutes(points, "auto", chosen, undefined, when);

  it.each([false, true])(
    "checks the second leg after a stay and again after a detour (arriveBy=%s)",
    async (arriveBy) => {
      const stops: [number, number][] = [
        [7, 51],
        [7.1, 51],
        [7.2, 51],
      ];
      const excluded: number[][] = [];
      const site = (lon: number, from: string, to: string) => ({
        properties: {
          id: String(lon),
          kind: "closure",
          routable: true,
          active: false,
          startsAt: `2026-12-10T${from}:00Z`,
          endsAt: `2026-12-10T${to}:00Z`,
        },
        geometry: { type: "Point", coordinates: [lon, 51] },
      });
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (url.includes("/events/along?")) {
          const at = new URL(url, "https://example.org").searchParams.get("at");
          // 09:00 + 10 min driving + 60 min at the stop. Halfway along leg two at 10:20.
          const features = [
            site(7.14, "08:00", "10:11"),
            site(7.15, "10:19", "10:21"),
            // Three quarters along at 10:25. The detour moves that to 10:32:30 or 10:22:30.
            arriveBy ? site(7.175, "10:22", "10:23") : site(7.175, "10:32", "10:33"),
          ].filter(({ properties: p }) => !at || (at >= p.startsAt && at <= p.endsAt));
          return Response.json({ features });
        }
        if (!url.endsWith("/route")) return Response.json({});
        const body = JSON.parse(String(init.body));
        const spots = body.exclude_locations ?? [];
        excluded.push(spots.map(({ lon }: { lon: number }) => lon));
        const second = spots.length ? 1800 : 1200;
        const legs = [600, second].map((time, i) => ({
          summary: { length: 7, time },
          shape: encodePolyline(stops.slice(i, i + 2), 6),
          maneuvers: [],
        }));
        return Response.json({ trip: { legs, summary: { length: 14, time: 600 + second } } });
      });
      const [found] = await fetchRoutes(stops, "auto", options, undefined, {
        time: when.time + (arriveBy ? 90 * 60_000 : 0),
        arriveBy,
        visits: [null, { stayMin: 60 }, null],
      });
      expect(excluded).toEqual([[], [7.15], [7.15, 7.175]]);
      expect(found?.plannedAvoided).toBe(2);
      expect(found?.departAt).toBe(when.time - (arriveBy ? 600_000 : 0));
    },
  );

  it("keeps a detour from coming back onto the closure from its other end", async () => {
    // the stop is on the closed road, the way round reaches it from the east
    const stops: [number, number][] = [
      [7, 51],
      [7.05, 51],
    ];
    const round: [number, number][] = [
      [7, 51],
      [7, 51.01],
      [7.09, 51.01],
      [7.09, 51],
      [7.05, 51],
    ];
    const closed: [number, number][] = [
      [7.02, 51],
      [7.08, 51],
    ];
    const headings: number[][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/events/along?")) {
        const properties = {
          id: "both",
          kind: "closure",
          active: true,
          routable: true,
          closedRoads: [closed, closed.toReversed()].map((r) => encodePolyline(r, 6)),
        };
        const geometry = { type: "LineString", coordinates: closed };
        return Response.json({ features: [{ properties, geometry }] });
      }
      if (!url.endsWith("/route")) return Response.json({});
      const spots = JSON.parse(String(init.body)).exclude_locations ?? [];
      headings.push(spots.map(({ heading }: { heading: number }) => heading));
      if (spots.length > 3) return Response.json({ error_code: 442 }, { status: 400 });
      const summary = { length: 7, time: 600 };
      const shape = encodePolyline(spots.length ? round : stops, 6);
      return Response.json({ trip: { legs: [{ summary, shape, maneuvers: [] }], summary } });
    });
    const [found] = await fetchRoutes(stops, "auto", options, undefined, when);
    expect(headings.slice(0, 3)).toEqual([[], [90, 90, 90], [90, 90, 90, 270, 270, 270]]);
    expect(found?.plannedAvoided).toBe("impossible");
  });

  // Each number is the new closures along that pass. The detours take one minute
  // longer per spot, so the timetable lookup must move with the departure.
  function answer(closures: number[], failure?: "lookup" | "untimed" | "speed" | "no path") {
    const calls: string[] = [];
    let lookups = 0;
    let id = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/events/along?")) {
        lookups++;
        if (failure === "lookup" && lookups === 2) return new Response(null, { status: 503 });
        const features = Array.from({ length: closures.shift() ?? 0 }, () => ({
          properties: { id: ++id, kind: "closure", active: true, routable: true },
          geometry: { type: "Point", coordinates: [7 + id / 1000, 51] },
        }));
        return Response.json({ features });
      }
      if (url.endsWith("/trace_attributes") && failure === "speed")
        return new Response(null, { status: 503 });
      if (url.endsWith("/trace_attributes"))
        return Response.json({ edges: [{ names: ["A 57"], length: 7 }] });
      const body = JSON.parse(String(init.body));
      const n = body.exclude_locations?.length ?? 0;
      const full = body.alternates ? "alternates" : `single ${n}`;
      calls.push(body.directions_type === "none" ? "summary" : full);
      if (n && failure === "no path") return Response.json({ error_code: 171 }, { status: 400 });
      if (calls.length === 2 && failure === "untimed")
        return Response.json({ error_code: 442 }, { status: 400 });
      const summary = { length: 7, time: 1200 + n * 60, has_highway: failure === "speed" };
      const turn = {
        ...summary,
        type: 1,
        instruction: `Drive ${calls.length}`,
        begin_shape_index: 0,
        end_shape_index: 1,
      };
      const leg = {
        shape: encodePolyline(points, 6),
        maneuvers: body.directions_type ? undefined : [turn],
      };
      return Response.json({ trip: { legs: [leg], summary } });
    });
    return { calls, lookups: () => lookups };
  }

  it("checks each detour at its own departure and keeps the last directions and labels", async () => {
    const { calls, lookups } = answer([3, 3, 0]);
    const [found] = await route();
    expect(calls).toEqual(["summary", "single 3", "single 6"]);
    expect(lookups()).toBe(3);
    expect(found).toMatchObject({
      departAt: when.time - 1_560_000,
      plannedAvoided: 6,
      maneuvers: [{ instruction: "Drive 3" }],
      via: ["A57"],
    });
  });

  it.each([
    { reports: [0], expected: ["summary", "alternates"] },
    { reports: [1, 1, 1], expected: ["summary", "single 1", "single 2", "single 3"] },
    { reports: [1, 20], expected: ["summary", "single 1", "single 20"] },
  ])("still asks for the final route with $reports new closures", async ({ reports, expected }) => {
    const { calls } = answer(reports);
    await route();
    expect(calls).toEqual(expected);
  });

  it.each(["lookup", "speed", "untimed", "no path"] as const)(
    "keeps the normal retry and warnings after a detour problem (%s)",
    async (failure) => {
      const { calls } = answer([1, 0], failure);
      const speeds = failure === "speed" ? { auto: 180 } : {};
      const [found] = await route({ ...options, speeds });
      expect(calls).toHaveLength(failure === "untimed" || failure === "no path" ? 4 : 3);
      expect(found?.maneuvers[0]?.instruction).toBe(`Drive ${calls.length}`);
      expect(found?.plannedAvoided).toBe(failure === "no path" ? "impossible" : 1);
      expect(!!found?.plannedLookupFailed).toBe(failure === "lookup");
      expect(found?.timeRestricted).toBeFalsy();
    },
  );
});

describe("smoothHeights", () => {
  it("removes a bridge spike on flat land", () => {
    const flat = [2, 2, 3, 2, 2, -8, -9, 2, 3, 2, 2, 2];
    expect(climb(smoothHeights(flat), 5)).toEqual({ ascentM: 0, descentM: 0 });
    // without smoothing the dip counts as 11 m down and 11 m up
    expect(climb(flat, 5).ascentM).toBeGreaterThan(5);
  });
  it("keeps a real hill", () => {
    const hill = [0, 10, 20, 30, 40, 50, 60, 50, 40, 30, 20, 10, 0];
    const { ascentM, descentM } = climb(smoothHeights(hill), 5);
    expect(ascentM).toBeGreaterThanOrEqual(40);
    expect(descentM).toBeGreaterThanOrEqual(40);
  });
});

describe("climb with smoothing on a long flat route", () => {
  it("stays small for DEM noise of a couple of metres", () => {
    // ±2 m noise over 40 km at 30 m spacing
    const noisy = Array.from(
      { length: 1300 },
      (_, i) => 5 + 2 * Math.sin(i * 1.7) + (i % 7 === 0 ? 2 : 0),
    );
    expect(climb(smoothHeights(noisy), 5).ascentM).toBeLessThan(10);
  });
});

describe("fetchRoutes: national borders", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("checks all countries, including intermediate ones and stops, but ignores state changes", async () => {
    const leg = (...codes: string[]) => ({
      shape: "??okhB?",
      maneuvers: [],
      summary: { admins: codes.map((country_code) => ({ country_code })) },
    });
    const trip = (...legs: ReturnType<typeof leg>[]) => ({
      legs,
      summary: { length: 10, time: 600 },
    });
    vi.stubGlobal("fetch", async () =>
      Response.json(
        {
          trip: trip(leg("CH", "CH")),
          alternates: [{ trip: trip(leg("CH", "DE", "CH")) }, { trip: trip(leg("CH"), leg("DE")) }],
        },
        { headers: { "X-Owm-Traffic-Missing": "de" } },
      ),
    );
    const routes = await fetchRoutes(
      [
        [8.54, 47.38],
        [8.63, 47.7],
      ],
      "auto",
      DEFAULT_ROUTE_OPTIONS,
    );
    expect(routes.map((r) => r.crossesBorder)).toEqual([false, true, true]);
    expect(routes.map((r) => !!r.trafficIncomplete)).toEqual([false, true, true]);
  });

  it("checks only unnamed stretches against the outline, even close to the border", async () => {
    // Simbach to Braunau am Inn. The deployed graph leaves Austria blank.
    const simbach: [number, number] = [13.022896, 48.265955];
    const braunau: [number, number] = [13.03513, 48.256019];
    const summary = {
      admins: [{ country_code: "DE" }, { country_code: "" }],
      admin_crossings: [
        { from_admin_index: 0, to_admin_index: 1, begin_shape_index: 0, end_shape_index: 1 },
      ],
    };
    const trip = (points: [number, number][], admins = summary.admins) => ({
      legs: [{ shape: encodePolyline(points, 6), maneuvers: [], summary: { ...summary, admins } }],
      summary: { length: 2.5, time: 300 },
    });
    vi.stubGlobal("fetch", async () =>
      Response.json({
        trip: trip([simbach, braunau]),
        alternates: [
          { trip: trip([braunau, simbach]) },
          { trip: trip([braunau, simbach], [{ country_code: "" }, { country_code: "DE" }]) },
        ],
      }),
    );
    const routes = await fetchRoutes([simbach, braunau], "auto", DEFAULT_ROUTE_OPTIONS);
    // A named stretch on the wrong side of a simplified outline is not a crossing.
    expect(routes.map((r) => r.crossesBorder)).toEqual([true, false, true]);
    // the country of the start comes first, also where the graph leaves it blank
    expect(routes[2]?.countries).toEqual(["at", "de"]);
  });

  it("knows on which side of the road people drive at each turn", async () => {
    // Calais to Dover: a roundabout on either side of the ferry, then a leg in Kent alone. The
    // other graph leaves the United Kingdom blank.
    const calais: [number, number][] = [
      [1.85, 50.95],
      [1.86, 50.96],
      [1.87, 50.965],
    ];
    const kent: [number, number][] = [
      [1.33, 51.13],
      [1.3, 51.14],
      [1.2, 51.2],
    ];
    const leg = (points: [number, number][], summary: object, turns: [number, number][]) => ({
      shape: encodePolyline(points, 6),
      maneuvers: turns.map(([type, at]) => ({
        ...{ type, instruction: "", length: 1, time: 60 },
        ...{ begin_shape_index: at, end_shape_index: at + 1 },
      })),
      summary,
    });
    const crossing = {
      ...{ from_admin_index: 0, to_admin_index: 1 },
      ...{ begin_shape_index: 2, end_shape_index: 3 },
    };
    const trip = (country_code: string) => ({
      legs: [
        leg(
          [...calais, ...kent],
          { admins: [{ country_code: "FR" }, { country_code }], admin_crossings: [crossing] },
          [
            [26, 1],
            [28, 2],
            [26, 3],
            [4, 5],
          ],
        ),
        leg(kent.toReversed(), { admins: [{ country_code }] }, [
          [26, 0],
          [4, 2],
        ]),
      ],
      summary: { length: 80, time: 7200 },
    });
    vi.stubGlobal("fetch", async () =>
      Response.json({ trip: trip("GB"), alternates: [{ trip: trip("") }] }),
    );
    const [calaisAt] = calais;
    const [dover] = kent;
    if (!calaisAt || !dover) throw new Error("two ends");
    const routes = await fetchRoutes([calaisAt, dover], "auto", DEFAULT_ROUTE_OPTIONS);
    expect(routes).toHaveLength(2);
    for (const { maneuvers, countries, mph } of routes) {
      expect(maneuvers.map((m) => !!m.driveOnLeft)).toEqual([false, false, true, true, true, true]);
      expect(countries).toEqual(["fr", "gb"]);
      // the signs in Kent, on both legs
      expect([0, 2, 3, 4, 5, 6].map((i) => mphAt(mph, i))).toEqual([
        ...[false, false],
        ...[true, true, true, true],
      ]);
    }
  });

  it("shows names in both scripts and says them in Latin letters, as the country writes them", async () => {
    // Niš to Sofia: "ц" is c in Serbia, ts in Bulgaria
    const points: [number, number][] = [
      [21.9, 43.32],
      [22.7, 43],
      [22.8, 43],
      [23.32, 42.69],
    ];
    const turn = (name: string, at: number) => ({
      ...{ type: 10, length: 1, time: 60, begin_shape_index: at, end_shape_index: at + 1 },
      instruction: `Rechts auf ${name} abbiegen.`,
      verbal_pre_transition_instruction: `Rechts auf ${name} abbiegen.`,
      verbal_transition_alert_instruction: `Rechts auf ${name} abbiegen.`,
      street_names: [name],
      sign: { exit_branch_elements: [{ text: "А1" }], exit_toward_elements: [{ text: name }] },
    });
    const leg = {
      shape: encodePolyline(points, 6),
      maneuvers: [turn("Цара Душана", 0), turn("Царица Йоанна", 2)],
      summary: {
        admins: [{ country_code: "RS" }, { country_code: "BG" }],
        admin_crossings: [
          { from_admin_index: 0, to_admin_index: 1, begin_shape_index: 1, end_shape_index: 2 },
        ],
      },
    };
    vi.stubGlobal("fetch", async () =>
      Response.json({ trip: { legs: [leg], summary: { length: 160, time: 7200 } } }),
    );
    const [nis, , , sofia] = points;
    if (!nis || !sofia) throw new Error("two ends");
    const [route] = await fetchRoutes([nis, sofia], "auto", DEFAULT_ROUTE_OPTIONS);
    const [serbia, bulgaria] = route?.maneuvers ?? [];
    expect(serbia?.instruction).toBe("Rechts auf Цара Душана (Cara Dušana) abbiegen.");
    expect(serbia?.streetNames).toEqual(["Цара Душана (Cara Dušana)"]);
    expect(serbia?.sign).toEqual({ branch: ["А1"], toward: ["Цара Душана (Cara Dušana)"] });
    expect(serbia?.verbalPre).toBe("Rechts auf Cara Dušana abbiegen.");
    expect(bulgaria?.instruction).toBe("Rechts auf Царица Йоанна (Tsaritsa Yoanna) abbiegen.");
    expect(bulgaria?.verbalAlert).toBe("Rechts auf Tsaritsa Yoanna abbiegen.");
    expect(route?.roadCountries).toEqual({ "Цара Душана": "rs", "Царица Йоанна": "bg" });

    // the router names the street that begins at the turn, and the next one, and may leave out the
    // voice's text
    const first = {
      ...{ type: 10, length: 2, time: 60, begin_shape_index: 0, end_shape_index: 1 },
      instruction: "Rechts auf Ниш/Леофорос abbiegen. Dann auf Царица Йоанна.",
      ...{ street_names: ["А1"], begin_street_names: ["Ниш"] },
      sign: { exit_branch_elements: [{ text: "Леофорос" }] },
    };
    leg.maneuvers.splice(0, 1, first as unknown as (typeof leg.maneuvers)[0]);
    const [again] = await fetchRoutes([nis, sofia], "auto", DEFAULT_ROUTE_OPTIONS);
    const [m] = again?.maneuvers ?? [];
    expect(m?.instruction).toBe(
      "Rechts auf Ниш (Niš)/Леофорос (Leoforos) abbiegen. Dann auf Царица Йоанна (Carica Yoanna).",
    );
    expect(m?.verbalPre).toBe("Rechts auf Niš/Leoforos abbiegen. Dann auf Carica Yoanna.");
    expect(m?.sign?.branch).toEqual(["Леофорос (Leoforos)"]);
  });

  it("keeps to the side of the road where nobody knows the country", async () => {
    // Limassol to Akrotiri: a British base, blank in the graph and in no country's borders
    const points: [number, number][] = [
      [33.0, 34.68],
      [32.97, 34.67],
      [32.97, 34.6],
      [32.965, 34.59],
    ];
    const crossing = {
      ...{ from_admin_index: 0, to_admin_index: 1 },
      ...{ begin_shape_index: 1, end_shape_index: 2 },
    };
    const roundabout = { type: 26, instruction: "", length: 1, time: 60 };
    const leg = {
      shape: encodePolyline(points, 6),
      maneuvers: [{ ...roundabout, begin_shape_index: 2, end_shape_index: 3 }],
      summary: {
        admins: [{ country_code: "CY" }, { country_code: "" }],
        admin_crossings: [crossing],
      },
    };
    vi.stubGlobal("fetch", async () =>
      Response.json({ trip: { legs: [leg], summary: { length: 10, time: 600 } } }),
    );
    const [limassol, , , akrotiri] = points;
    if (!limassol || !akrotiri) throw new Error("two ends");
    const [route] = await fetchRoutes([limassol, akrotiri], "auto", DEFAULT_ROUTE_OPTIONS);
    expect(route?.maneuvers.map((m) => m.driveOnLeft)).toEqual([true]);
    expect(route?.countries).toEqual(["cy"]);
    expect(route?.mph).toBeUndefined();
  });
});

describe("fetchRoutes: elevation distances", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ends partial intervals at the stop and at the route card's total distance", async () => {
    const leg = {
      shape: "",
      maneuvers: [],
      elevation_interval: 30,
      elevation: [20, 21, 20],
      summary: { length: 0.035 },
    };
    // Leg lengths and the trip total can round independently to the nearest metre.
    const trip = {
      legs: [leg, leg],
      summary: { length: 0.069, time: 50 },
    };
    vi.stubGlobal("fetch", async () => Response.json({ trip }));
    const [route] = await fetchRoutes(
      [
        [13.4, 52.52],
        [13.4005, 52.52],
        [13.401, 52.52],
      ],
      "pedestrian",
      DEFAULT_ROUTE_OPTIONS,
    );
    expect(route?.elevation?.distancesM).toEqual([0, 30, 35, 35, 65, route?.lengthM]);
  });
});

describe("fetchRoutes: the car's direction of travel", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes with the first point only, in the comparison without traffic too", async () => {
    const asked: Array<{ locations: Array<{ heading?: number; heading_tolerance?: number }> }> = [];
    const trip = { legs: [{ shape: "", maneuvers: [] }], summary: { length: 1, time: 60 } };
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (input.endsWith("/route")) asked.push(JSON.parse(init.body as string));
      return Response.json({ trip });
    });
    const ask = (headingDeg?: number) =>
      fetchRoutes(
        [
          [13.4, 52.52],
          [13.41, 52.52],
        ],
        "auto",
        DEFAULT_ROUTE_OPTIONS,
        undefined,
        undefined,
        { findMore: false, headingDeg },
      );
    await ask(359.7);
    expect(asked.length).toBeGreaterThan(1);
    for (const { locations } of asked) {
      expect(locations[0]).toMatchObject({ heading: 0, heading_tolerance: 60 });
      expect(locations[1]).not.toHaveProperty("heading");
    }
    asked.length = 0;
    await ask();
    expect(asked[0]?.locations[0]).not.toHaveProperty("heading");
  });
});

describe("fetchRoutes: our own alternatives", () => {
  afterEach(() => vi.unstubAllGlobals());
  const geisingen: [number, number] = [9.402225, 48.234986];
  const reutlingen: [number, number] = [9.211414, 48.491951];

  it("requests instructions only for the route shown and joins all legs of its comparison", async () => {
    const stop: [number, number] = [9.3, 48.3];
    const legs = [
      [geisingen, stop],
      [stop, reutlingen],
    ].map((points) => ({
      shape: encodePolyline(points, 6),
    }));
    const requests: Array<{ directions_type?: string; admin_crossings?: boolean }> = [];
    vi.stubGlobal("fetch", async (_input: string, init: RequestInit) => {
      const body = init.body as string;
      requests.push(JSON.parse(body));
      const live = body.includes('"current"');
      return Response.json({
        trip: {
          legs: live ? legs.map((leg) => ({ ...leg, maneuvers: [] })) : legs,
          summary: { length: 40, time: live ? 2500 : 2400 },
        },
      });
    });
    const trip = [geisingen, stop, reutlingen];
    const [route] = await fetchRoutes(trip, "auto", DEFAULT_ROUTE_OPTIONS);
    expect(requests.map((r) => r.directions_type)).toEqual([undefined, "none"]);
    expect(requests.map((r) => r.admin_crossings)).toEqual([true, undefined]);
    expect(route?.baselineTimeS).toBe(2400);
    expect(route?.baselineShape).toEqual(trip);
  });

  /**
   * Answers Geisingen → Reutlingen as recorded. `broken`: the probe with that spot answers
   * nonsense; `noTime`: it answers its route without a time; `badBaseline`: the request
   * without live traffic answers a route without legs.
   */
  function answer(
    opts: {
      broken?: keyof typeof recorded;
      noTime?: keyof typeof recorded;
      badBaseline?: boolean;
      baselineGate?: Promise<void>;
    } = {},
  ) {
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (!input.endsWith("/route")) return new Response("{}", { status: 500 }); // road labels
      const text = init.body as string;
      const body = JSON.parse(text) as { exclude_locations?: Array<{ lon: number }> };
      const spot = body.exclude_locations?.[0];
      if (!spot) {
        const live = text.includes('"current"');
        if (!live && opts.baselineGate) await opts.baselineGate;
        if (!live && opts.badBaseline)
          return new Response(JSON.stringify({ trip: { summary: { time: 2900, length: 38 } } }));
        return new Response(JSON.stringify({ trip: recorded.trip }));
      }
      const [name, entry] =
        Object.entries(recorded).find(
          ([, e]) => "exclude_locations" in e && e.exclude_locations[0]?.lon === spot.lon,
        ) ?? [];
      if (name === opts.broken) return new Response(JSON.stringify({ trip: { summary: {} } }));
      const trip = entry && "trip" in entry ? entry.trip : undefined;
      if (trip && name === opts.noTime) {
        const { time: _, ...summary } = trip.summary;
        return new Response(JSON.stringify({ trip: { ...trip, summary } }));
      }
      return new Response(JSON.stringify(trip ? { trip } : {}));
    });
  }
  const routes = () =>
    fetchRoutes([geisingen, reutlingen], "auto", DEFAULT_ROUTE_OPTIONS, undefined, undefined, {
      findMore: true,
    });

  it("adds the Holzelfinger Steige and the way over Trochtelfingen", async () => {
    answer();
    expect((await routes()).map((r) => r.id)).toEqual(["r0", "r1", "r2"]);
  });

  it("shows ready alternatives while the comparison is pending and keeps their order", async () => {
    let release!: () => void;
    answer({
      baselineGate: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    const updates: Awaited<ReturnType<typeof fetchRoutes>>[] = [];
    const first = await fetchRoutes(
      [geisingen, reutlingen],
      "auto",
      DEFAULT_ROUTE_OPTIONS,
      undefined,
      undefined,
      { onEnriched: (next) => updates.push(next), findMore: true },
    );
    expect(first).toHaveLength(1);
    try {
      await vi.waitFor(() => expect(updates.at(-1)).toHaveLength(3));
      expect(updates.at(-1)?.[0]?.baselineTimeS).toBeUndefined();
    } finally {
      release();
    }
    await vi.waitFor(() => expect(updates.at(-1)?.[0]?.baselineTimeS).toBeDefined());
    expect(updates.at(-1)?.map((r) => r.id)).toEqual(["r0", "r1", "r2"]);
    const early = updates[0];
    for (const [i, route] of (updates.at(-1) ?? []).entries())
      expect(route.shape).toBe(early?.[i]?.shape);
    expect(updates.at(-1)).toEqual(await routes());
  });

  it("keeps the other alternatives when one answer can't be read", async () => {
    answer({ broken: "holzelfingen" });
    expect(await routes()).toHaveLength(2);
  });

  it("drops an answer without a time", async () => {
    answer({ noTime: "holzelfingen" });
    const found = await routes();
    expect(found).toHaveLength(2);
    expect(found.every((r) => Number.isFinite(r.timeS))).toBe(true);
  });

  it("still adds the alternatives when the time without traffic can't be read", async () => {
    answer({ badBaseline: true });
    const calls: number[] = [];
    await new Promise<void>((done) => {
      void fetchRoutes(
        [geisingen, reutlingen],
        "auto",
        DEFAULT_ROUTE_OPTIONS,
        undefined,
        undefined,
        {
          onEnriched: (enriched) => {
            calls.push(enriched.length);
            if (enriched.length === 3) done();
          },
          findMore: true,
        },
      );
    });
    expect(calls.at(-1)).toBe(3);
    expect(await routes()).toHaveLength(3);
  });
});

describe("fetchRoutes: bike alternatives", () => {
  afterEach(() => vi.unstubAllGlobals());
  const [from, to] = muenster.locations as [[number, number], [number, number]];

  /** Answers Münster Hbf → Schloss by bike as recorded; collects the requests. */
  function answer(opts: { failExtra?: boolean } = {}) {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (!input.endsWith("/route")) return new Response("{}", { status: 500 }); // road labels
      const body = JSON.parse(init.body as string) as {
        exclude_locations?: Array<{ lon: number }>;
        costing_options: { bicycle: { use_roads?: number } };
      };
      bodies.push(body);
      const spot = body.exclude_locations?.[0];
      const useRoads = body.costing_options.bicycle.use_roads;
      if ((spot || useRoads !== undefined) && opts.failExtra)
        return new Response("{}", { status: 500 });
      if (spot) {
        const entry = muenster.spots.find((s) => s.exclude_locations[0]?.lon === spot.lon);
        return new Response(JSON.stringify(entry ? { trip: entry.trip } : {}));
      }
      if (useRoads !== undefined) {
        const entry = muenster.weighed.find((w) => w.weights.use_roads === useRoads);
        return new Response(JSON.stringify(entry ? { trip: entry.trip } : {}));
      }
      return new Response(JSON.stringify({ trip: muenster.trip }));
    });
    return bodies;
  }
  const routes = () =>
    fetchRoutes([from, to], "bicycle", DEFAULT_ROUTE_OPTIONS, undefined, undefined, {
      findMore: true,
    });

  it("adds the way along main roads and the quiet one", async () => {
    const bodies = answer();
    const found = await routes();
    expect(found.map((r) => r.id)).toEqual(["r0", "r1", "r2"]);
    expect(found[1]?.lengthM).toBeCloseTo(
      (muenster.weighed[0]?.trip.summary.length ?? 0) * 1000,
      0,
    );
    // the main request, 3 spots and 2 weighings; all with the heights, none with a time
    expect(bodies).toHaveLength(6);
    expect(bodies.every((b) => b.elevation_interval && !b.date_time)).toBe(true);
    // the bike chosen stays: a city bike along main roads
    expect(
      bodies.find((b) => JSON.stringify(b).includes('"use_roads":1'))?.costing_options,
    ).toEqual({
      bicycle: { use_ferry: 0.5, bicycle_type: "Hybrid", use_roads: 1 },
    });
  });

  it("keeps the route when the extra requests fail", async () => {
    answer({ failExtra: true });
    expect(await routes()).toHaveLength(1);
  });

  it("looks for none while navigating", async () => {
    const bodies = answer();
    const found = await fetchRoutes([from, to], "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect(found).toHaveLength(1);
    expect(bodies).toHaveLength(1);
  });
});

describe("long bike and walking searches nobody is waiting for", () => {
  afterEach(() => vi.unstubAllGlobals());
  const near: [[number, number], [number, number]] = [
    [6.9583, 50.9413],
    [6.7735, 51.2277],
  ]; // Köln → Düsseldorf, 34 km
  const far: [[number, number], [number, number]] = [
    [11.0767, 49.4521],
    [9.99, 48.4],
  ]; // Nürnberg → Ulm, 141 km
  const between: [[number, number], [number, number]] = [
    [6.9583, 50.9413],
    [7.6, 50.36],
  ]; // Köln → Koblenz, 78 km

  /** Answers every route with a short recorded one; says which requests went to the gateway's queue. */
  function answer() {
    const asked: Array<{ costing: string; extra: boolean; lane: string | null }> = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (!input.endsWith("/route")) return new Response("{}", { status: 500 }); // road labels
      if (asksThroughClosures(init)) return new Response("{}", { status: 500 });
      const body = JSON.parse(init.body as string) as { costing: string; alternates?: number };
      const extra = !body.alternates;
      asked.push({
        costing: body.costing,
        extra,
        lane: new Headers(init.headers).get("x-owm-lane"),
      });
      return new Response(JSON.stringify({ trip: muenster.trip }));
    });
    return asked;
  }
  const times = (points: [[number, number], [number, number]]) =>
    Promise.all(
      (["auto", "bicycle", "pedestrian"] as const).map((mode) =>
        fetchModeDuration(points, mode, DEFAULT_ROUTE_OPTIONS),
      ),
    );
  const routes = (points: [[number, number], [number, number]], mode: "auto" | "bicycle") =>
    fetchRoutes(points, mode, DEFAULT_ROUTE_OPTIONS, undefined, undefined, { findMore: true });

  it("queues the bike and walking tabs' times on a long trip, never the car's", async () => {
    const asked = answer();
    expect((await times(far)).every((t) => t?.seconds === muenster.trip.summary.time)).toBe(true);
    expect(asked.map((a) => [a.costing, a.lane])).toEqual([
      ["auto", null],
      ["bicycle", "background-far"],
      ["pedestrian", "background-far"],
    ]);
    asked.length = 0;
    await times(between);
    expect(asked.map((a) => a.lane)).toEqual([null, "background", "background"]);
  });

  it("queues nothing on a short trip", async () => {
    const asked = answer();
    await times(near);
    await routes(near, "bicycle");
    expect(asked).toHaveLength(9);
    expect(asked.every((a) => a.lane === null)).toBe(true);
  });

  it("queues the extra searches of a long ride, not the ride itself", async () => {
    const asked = answer();
    await routes(far, "bicycle");
    expect(asked).toHaveLength(6);
    expect(asked.every((a) => a.lane === (a.extra ? "background-far" : null))).toBe(true);
  });

  it("queues no long ride somebody waits for: a place card's time, a new route on the way", async () => {
    const asked = answer();
    await fetchPlaceDuration(
      ...far,
      "bicycle",
      DEFAULT_ROUTE_OPTIONS,
      new AbortController().signal,
    );
    await fetchLiveRoute(far, "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect(asked.map((a) => a.lane)).toEqual([null, null]);
  });

  it("queues nothing for a long drive: not its alternatives, not the time without traffic", async () => {
    const asked = answer();
    await routes(far, "auto");
    expect(asked.length).toBeGreaterThan(2);
    expect(asked.every((a) => a.lane === null)).toBe(true);
  });
});

describe("fetchRoutes: returning to a mode", () => {
  afterEach(() => vi.unstubAllGlobals());
  const points = muenster.locations as [[number, number], [number, number]];
  // The recorded fixture leaves out the heights and instruction text.
  function directions(trip: typeof muenster.trip) {
    return {
      ...trip,
      legs: trip.legs.map((leg) => ({
        ...leg,
        elevation: [42, 48, 45],
        maneuvers: leg.maneuvers.map((m) => ({ ...m, instruction: `Turn ${m.type}` })),
      })),
    };
  }
  const main = directions(muenster.trip);
  const other = directions(muenster.weighed[0]?.trip as typeof muenster.trip);

  it("only keeps the final labelled list, even when the extra route arrives first", async () => {
    let release!: () => void;
    const wait = new Promise<void>((done) => {
      release = done;
    });
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (input.endsWith("/route")) return Response.json({ trip: body.alternates ? main : other });
      const first = body.encoded_polyline === main.legs[0]?.shape;
      if (first) await wait;
      const { length } = (first ? main : other).summary;
      return Response.json({ edges: [{ names: [first ? "Canal" : "Park"], length }] });
    });
    const updates: Route[][] = [];
    const saved: Route[][] = [];
    const initial = await fetchRoutes(
      points,
      "bicycle",
      DEFAULT_ROUTE_OPTIONS,
      undefined,
      undefined,
      {
        findMore: true,
        onEnriched: (routes) => updates.push(routes),
        onReusable: (routes) => saved.push(routes),
      },
    );
    try {
      expect(initial).toHaveLength(1);
      await vi.waitFor(() => expect(updates.at(-1)).toHaveLength(2));
      expect(saved).toHaveLength(0);
    } finally {
      release();
    }
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toBe(updates.at(-1));
    expect(saved[0]?.map((r) => r.via)).toEqual([["Canal"], ["Park"]]);
    expect(saved[0]?.[0]?.shape).toBe(initial[0]?.shape);
  });

  const valid = ["complete", "unnamed", "no other path"];
  const missing = ["labels", "partial", "probe", "shared code", "elevation", "instruction"];
  it.each([...valid, ...missing, "aborted", "driving"])(
    "only keeps a complete result after probing for other ways (%s)",
    async (problem) => {
      const controller = new AbortController();
      const trip = structuredClone(main);
      if (problem === "elevation") trip.legs[0]?.elevation.splice(0);
      if (problem === "instruction") {
        const turn = trip.legs[0]?.maneuvers[0];
        if (turn) turn.instruction = "";
      }
      vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
        if (input.endsWith("/route")) {
          if (!JSON.parse(String(init.body)).alternates) {
            if (problem === "probe") throw new TypeError("offline");
            if (problem === "no other path")
              return Response.json({ error_code: 442 }, { status: 400 });
          }
          return Response.json({ trip });
        }
        if (problem === "aborted") controller.abort();
        if (problem === "labels") return new Response(null, { status: 503 });
        const length = problem === "partial" ? 0.1 : main.summary.length;
        const names = problem === "unnamed" ? undefined : ["Canal"];
        return Response.json({ edges: [{ names, length }] });
      });
      const onReusable = vi.fn();
      if (problem === "shared code") vi.mocked(loadPlan).mockRejectedValueOnce(new TypeError());
      const shown = await fetchRoutes(
        points,
        problem === "driving" ? "auto" : problem === "aborted" ? "bicycle" : "pedestrian",
        DEFAULT_ROUTE_OPTIONS,
        controller.signal,
        undefined,
        { findMore: true, onReusable },
      );
      expect(shown).toHaveLength(1);
      expect(onReusable).toHaveBeenCalledTimes(valid.includes(problem) ? 1 : 0);
    },
  );
});

describe("opening the Bike tab after its time", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    forgetTabRide();
  });
  const cologne: [number, number] = [6.9583, 50.9413];
  const bonn: [number, number] = [7.0982, 50.7374];
  const trip = recorded.trip;
  /** Answers every request once `release` is called; returns the route requests' bodies. */
  function router(answer = () => Response.json({ trip, alternates: [{ trip }] })) {
    const sent: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>((done) => {
      release = done;
    });
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      init.signal?.throwIfAborted();
      if (!input.endsWith("/route")) return new Response(null, { status: 503 });
      sent.push(String(init.body));
      await wait;
      init.signal?.throwIfAborted();
      return answer();
    });
    return { sent, release };
  }
  const time = (selected: TravelMode = "auto", to = bonn) =>
    fetchModeDuration(
      [cologne, to],
      "bicycle",
      DEFAULT_ROUTE_OPTIONS,
      undefined,
      undefined,
      selected,
    );
  const open = (options = DEFAULT_ROUTE_OPTIONS, openTab = true) =>
    fetchRoutes([cologne, bonn], "bicycle", options, undefined, undefined, { openTab });
  /** A shared link's options went through JSON, and the request key leaves out the battery. */
  const {
    evRangeKm: _,
    evStartPct: _s,
    evReservePct: _r,
    evPlugs: _p,
    ownVehicle: _o,
    ...fromKey
  } = DEFAULT_ROUTE_OPTIONS;

  it("shows the route of the tab's time, the same as a new request's", async () => {
    const { sent, release } = router();
    release();
    expect((await time())?.seconds).toBe(trip.summary.time);
    const opened = await open(fromKey as RouteOptions);
    expect(sent).toHaveLength(1);
    forgetTabRide();
    const asked = await open();
    expect(sent).toHaveLength(2);
    // the very same question, so the same answer
    expect(sent[0]).toBe(sent[1]);
    expect(opened).toEqual(asked);
    expect(opened).toHaveLength(2);
  });

  it("asks again when the search it joined fails, but not after 'no route'", async () => {
    const failing = router(() => new Response("busy", { status: 503 }));
    const failed = time().catch((e) => e.name);
    const opened = open().catch((e) => e.noRoute);
    failing.release();
    expect([await failed, await opened]).toEqual(["Error", false]);
    expect(failing.sent).toHaveLength(2);

    const none = router(() => Response.json({ error_code: 442 }, { status: 400 }));
    const noTime = time().catch((e) => e.noRoute);
    const noRoute = open().catch((e) => e.noRoute);
    none.release();
    expect([await noTime, await noRoute]).toEqual([true, true]);
    expect(none.sent).toHaveLength(1);
  });

  it.each(["queued", "running", "failing", "done"])(
    "a long ride's hidden search that is %s doesn't hold up the tap",
    async (hidden) => {
      const far: [[number, number], [number, number]] = [cologne, [8.6821, 50.1109]]; // Frankfurt
      const sent: Array<{ lane: string | null; signal: AbortSignal }> = [];
      const answer = () => Response.json({ trip, alternates: [{ trip }] });
      vi.stubGlobal(
        "fetch",
        (input: string, init: { headers: HeadersInit; signal: AbortSignal }) => {
          if (!input.endsWith("/route"))
            return Promise.resolve(new Response(null, { status: 503 }));
          const lane = new Headers(init.headers).get("x-owm-lane");
          sent.push({ lane, signal: init.signal });
          // the one that has to win answers once both had to be sent, the other never does
          return new Promise<Response>((resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(init.signal.reason));
            if (hidden === "done") resolve(answer());
            else if (lane === (hidden === "running" ? "background-far" : null))
              setTimeout(resolve, 0, answer());
            else if (hidden === "failing") resolve(new Response("busy", { status: 503 }));
          });
        },
      );
      const tab = new AbortController();
      const timed = fetchModeDuration(
        far,
        "bicycle",
        DEFAULT_ROUTE_OPTIONS,
        tab.signal,
        undefined,
        "auto",
      ).catch(() => null);
      if (hidden === "done") await timed;
      tab.abort();
      const routes = await fetchRoutes(
        far,
        "bicycle",
        DEFAULT_ROUTE_OPTIONS,
        undefined,
        undefined,
        { openTab: true },
      );
      expect(routes).toHaveLength(2);
      expect(sent.map((s) => s.lane)).toEqual(
        hidden === "done" ? ["background-far"] : ["background-far", null],
      );
      // whichever is still running is cancelled
      const loser = { queued: 0, running: 1 }[hidden];
      if (loser !== undefined) expect(sent[loser]?.signal.aborted).toBe(true);
    },
  );

  it.each(["refreshed or changed trip", "other bike", "rerouting"])(
    "asks again: %s",
    async (why) => {
      const { sent, release } = router();
      release();
      await time();
      if (why === "refreshed or changed trip") forgetTabRide();
      await open(
        { ...DEFAULT_ROUTE_OPTIONS, ...(why === "other bike" && { bikeType: "road" }) },
        why !== "rerouting",
      );
      expect(sent).toHaveLength(2);
    },
  );

  it("keeps the ride as long as its time: later, after a change for the car, opened again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { sent, release } = router();
    release();
    await time();
    vi.setSystemTime(Date.now() + 3_600_000);
    const first = await open();
    const forCar = { avoidTolls: true, avoidHighways: true, eco: true, vehicle: "truck" } as const;
    expect(await open({ ...DEFAULT_ROUTE_OPTIONS, ...forCar })).toEqual(first);
    expect(sent).toHaveLength(1);
  });

  // A ride that depends on the time or on live traffic could get old while its tab shows it.
  it("asks for a ride without anything live", async () => {
    const { sent, release } = router();
    release();
    await time();
    const body = JSON.parse(sent[0] as string);
    expect(body).not.toHaveProperty("date_time");
    expect(body.costing_options.bicycle).not.toHaveProperty("speed_types");
  });

  it.each([
    ["a short ride", "auto", [6.92, 50.95]],
    ["a walk is shown", "pedestrian", bonn],
    ["a train is shown", "transit", bonn],
    ["the browser saves data", "auto", bonn],
    ["a slow connection", "auto", bonn],
  ] as Array<[string, TravelMode, [number, number]]>)(
    "only asks for the time: %s",
    async (why, selected, to) => {
      if (why === "the browser saves data")
        vi.stubGlobal("navigator", { connection: { saveData: true, effectiveType: "4g" } });
      if (why === "a slow connection")
        vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "3g" } });
      const { sent, release } = router();
      release();
      await time(selected, to);
      expect(JSON.parse(sent[0] as string)).toMatchObject({ directions_type: "none" });
    },
  );
});

describe("fetchRoutes: wheelchair alternatives", () => {
  afterEach(() => vi.unstubAllGlobals());
  const [from, to] = muenster.locations as [[number, number], [number, number]];
  type Trip = typeof muenster.trip;
  /** The trip with steps on its second maneuver. */
  const stepped = (trip: Trip): Trip => {
    const copy = structuredClone(trip);
    const m = copy.legs[0]?.maneuvers[1];
    if (m) m.type = 40;
    return copy;
  };
  type Body = {
    exclude_locations?: unknown[];
    elevation_interval?: number;
    costing_options: { pedestrian: Record<string, unknown> };
  };
  /** The recorded Münster trips as walks; `main` answers the request without extras. */
  function answer(main: Trip) {
    const bodies: Body[] = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (!input.endsWith("/route")) return new Response("{}", { status: 500 }); // road labels
      const body = JSON.parse(init.body as string) as Body;
      bodies.push(body);
      const factor = body.costing_options.pedestrian.walkway_factor;
      // favouring footpaths: step-free; favouring sidewalks: over steps
      if (factor === 0.6) return new Response(JSON.stringify({ trip: muenster.weighed[0]?.trip }));
      if (body.costing_options.pedestrian.sidewalk_factor === 0.6)
        return new Response(JSON.stringify({ trip: stepped(muenster.weighed[1]?.trip as Trip) }));
      // a spot left out (the route has no steps to go round): an answer that can't be read
      if (body.exclude_locations?.length && main === muenster.trip)
        return new Response(JSON.stringify({ trip: {} }));
      return new Response(JSON.stringify({ trip: main }));
    });
    return bodies;
  }
  const routes = () =>
    fetchRoutes(
      [from, to],
      "pedestrian",
      { ...DEFAULT_ROUTE_OPTIONS, wheelchair: true },
      undefined,
      undefined,
      { findMore: true },
    );

  it("only quotes a step-free trip reaching the place for a wheelchair", async () => {
    const options = { ...DEFAULT_ROUTE_OPTIONS, wheelchair: true };
    const time = (end = to) =>
      fetchPlaceDuration(from, end, "pedestrian", options, new AbortController().signal);
    answer(muenster.trip);
    expect(await time()).toBe(muenster.trip.summary.time);
    expect(await time([to[0] + 0.02, to[1]])).toBeNull();
    answer(stepped(muenster.trip));
    expect(await time()).toBeNull();
  });

  it("drops alternatives over steps, and answers that can't be read leave the others", async () => {
    const bodies = answer(muenster.trip);
    const found = await routes();
    expect(found.map((r) => r.id)).toEqual(["r0", "r1"]);
    expect(found[1]?.lengthM).toBeCloseTo(
      (muenster.weighed[0]?.trip.summary.length ?? 0) * 1000,
      0,
    );
    // weighed another way, still in a wheelchair, with the heights
    const footpaths = bodies.find((b) => b.costing_options.pedestrian.walkway_factor === 0.6);
    expect(footpaths?.costing_options.pedestrian).toMatchObject({ type: "wheelchair" });
    expect(bodies.slice(1).every((b) => b.elevation_interval)).toBe(true);
  });

  it("asks for none when the route can't go round its steps", async () => {
    const bodies = answer(stepped(muenster.trip));
    const found = await routes();
    expect(found).toHaveLength(1);
    // only the three tries round the steps (withoutSteps), with the heights of the route shown
    // instead: no spot left out, no weighing
    const rest = bodies.slice(1);
    expect(rest).toHaveLength(3);
    expect(rest.every((b) => b.exclude_locations?.length && b.elevation_interval)).toBe(true);
    expect(rest.some((b) => b.costing_options.pedestrian.walkway_factor !== undefined)).toBe(false);
  });

  it("keeps the steps warning if the adjacent path misses a stop or still has a barrier", async () => {
    const walk = (lat: number, type: number, destination = to) => ({
      summary: { length: 2, time: 1800 },
      legs: [
        {
          shape: encodePolyline([[from[0], lat], [7.63, 51.96], destination], 6),
          maneuvers: [
            { type, instruction: "Change floors.", begin_shape_index: 0, end_shape_index: 1 },
            { type: 8, instruction: "Continue.", begin_shape_index: 1, end_shape_index: 2 },
            { type: 4, instruction: "Arrive.", begin_shape_index: 2, end_shape_index: 2 },
          ],
        },
      ],
    });
    const start = from[1] - 0.00003;
    const steps = walk(start, 40);
    const lift = start - 0.00001;
    for (const candidate of [
      walk(lift, 41),
      walk(start - 0.00003, 39), // close to the original start but over 5 m from the pin
      walk(from[1] + 0.00003, 39), // close to the pin but over 5 m from the original start
      walk(lift, 39, [to[0] + 0.001, to[1]]),
      { ...steps, legs: steps.legs.map(({ shape }) => ({ shape })) },
      undefined,
    ]) {
      let calls = 0;
      vi.stubGlobal("fetch", async (input: string) => {
        if (!input.endsWith("/route")) return Response.json({ edges: [] });
        if (++calls === 1) return Response.json({ trip: steps });
        if (calls === 2) {
          if (!candidate) throw new TypeError("Failed to fetch");
          return Response.json({ error_code: 442 }, { status: 400 });
        }
        return Response.json({ trip: candidate });
      });
      const found = await routes();
      expect(found.map(hasSteps)).toEqual([true]);
      expect(found[0]?.wheelchairEnds).toBeUndefined();
      expect(found[0]?.shape[0]?.[1]).toBeCloseTo(start, 6);
      expect(calls).toBe(candidate ? 3 : 2);
    }
  });
});

describe("fetchModeDuration: the router's distance limits", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Asks for the tabs' times and answers every request; returns the costings asked for. */
  async function asked(to: [number, number]) {
    const costings: string[] = [];
    const directions: Array<string | undefined> = [];
    vi.stubGlobal("fetch", async (_input: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { costing: string; directions_type?: string };
      costings.push(body.costing);
      directions.push(body.directions_type);
      return Response.json({ trip: { legs: [], summary: { time: 3600, length: 1 } } });
    });
    const times = Object.fromEntries(
      await Promise.all(
        (["auto", "bicycle", "pedestrian"] as const).map(async (mode) => [
          mode,
          await fetchModeDuration([[9.1829, 48.7758], to], mode, DEFAULT_ROUTE_OPTIONS),
        ]),
      ),
    );
    expect(directions.every((d) => d === "none")).toBe(true);
    return { costings: costings.sort(), times };
  }

  it("asks for a walk of 150 km in a straight line (Stuttgart → Frankfurt)", async () => {
    const { costings, times } = await asked([8.6821, 50.1109]);
    expect(costings).toEqual(["auto", "bicycle", "pedestrian"]);
    expect(times.pedestrian?.seconds).toBe(3600);
  });

  it("doesn't ask for a walk or a ride of 400 km, which the Bike tab itself would (Stuttgart → Hannover)", async () => {
    const { costings, times } = await asked([9.732, 52.3759]);
    expect(costings).toEqual(["auto"]);
    expect(times).toEqual({ auto: { seconds: 3600, missed: [] }, bicycle: null, pedestrian: null });
  });

  it("names the limit of each vehicle (valhalla-limits.sh)", () => {
    const o = DEFAULT_ROUTE_OPTIONS;
    expect(routeLimitM("pedestrian", o)).toBe(300_000);
    expect(routeLimitM("bicycle", o)).toBe(450_000);
    for (const vehicle of ["car", "truck", "motorcycle"] as const)
      expect(routeLimitM("auto", { ...o, vehicle })).toBe(ROAD_ROUTE_LIMIT_M);
    expect(routeLimitM("auto", { ...o, vehicle: "scooter" })).toBe(300_000);
    // a rider's own speed: far from the bike's usual one the router has no lower bounds
    const ride = (bikeType: RouteOptions["bikeType"], bicycle: number) =>
      routeLimitM("bicycle", { ...o, bikeType, speeds: { bicycle } });
    expect([ride("road", 28), ride("city", 16), ride("city", 25)]).toEqual(Array(3).fill(450_000));
    expect([ride("road", 40), ride("city", 15), ride("mountain", 25)]).toEqual(
      Array(3).fill(300_000),
    );
  });
});

describe("the deadline of a far ride or walk", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    forgetTabRide();
  });
  const stuttgart: [number, number] = [9.1829, 48.7758];
  // 150 km and 11 km in a straight line
  const frankfurt: [number, number] = [8.6821, 50.1109];
  const esslingen: [number, number] = [9.3108, 48.7395];
  /** Answers every request; returns the deadline each route request was sent with, by costing. */
  function router() {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const deadlines: Array<[string, number | undefined]> = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (!input.endsWith("/route") || asksThroughClosures(init))
        return new Response(null, { status: 503 });
      const { costing } = JSON.parse(init.body as string) as { costing: string };
      // the request's deadline is made right before it is sent
      deadlines.push([costing, timeout.mock.calls.at(-1)?.[0]]);
      return Response.json({ trip: recorded.trip, alternates: [{ trip: recorded.trip }] });
    });
    return deadlines;
  }
  const times = (to: [number, number]) =>
    Promise.all(
      (["auto", "bicycle", "pedestrian"] as const).map((mode) =>
        fetchModeDuration(
          [stuttgart, to],
          mode,
          DEFAULT_ROUTE_OPTIONS,
          undefined,
          undefined,
          "auto",
        ),
      ),
    );

  it("gives the tabs' times of a far trip 45 s by bike and on foot, 15 s by car", async () => {
    const deadlines = router();
    expect((await times(frankfurt)).map((t) => t?.seconds)).toEqual(
      Array(3).fill(recorded.trip.summary.time),
    );
    expect(deadlines.sort()).toEqual([
      ["auto", 15_000],
      ["bicycle", 45_000],
      ["pedestrian", 45_000],
    ]);
  });

  it("gives them 45 s from 40 km on too, as they may queue at the gateway, but not the opened route", async () => {
    const deadlines = router();
    const karlsruhe: [number, number] = [8.4037, 49.0069]; // 62 km
    await times(karlsruhe);
    expect(deadlines.splice(0).sort()).toEqual([
      ["auto", 15_000],
      ["bicycle", 45_000],
      ["pedestrian", 45_000],
    ]);
    await fetchRoutes([stuttgart, karlsruhe], "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect(deadlines).toEqual([["bicycle", 15_000]]);
  });

  it("gives the opened route of a far ride 45 s", async () => {
    const deadlines = router();
    await fetchRoutes([stuttgart, frankfurt], "bicycle", DEFAULT_ROUTE_OPTIONS);
    expect(deadlines).toEqual([["bicycle", 45_000]]);
  });

  it("keeps 15 s for a trip nearby, so a lost connection shows soon", async () => {
    const deadlines = router();
    await times(esslingen);
    await fetchRoutes([stuttgart, esslingen], "pedestrian", DEFAULT_ROUTE_OPTIONS);
    expect(new Set(deadlines.map(([, ms]) => ms))).toEqual(new Set([15_000]));
    expect(deadlines).toHaveLength(4);
  });

  it("starts at 100 km in a straight line", () => {
    // one degree of latitude is 111 km
    const north = (deg: number): [number, number][] => [stuttgart, [9.1829, 48.7758 + deg]];
    expect(routeTimeoutMs("bicycle", north(0.89))).toBe(15_000);
    expect(routeTimeoutMs("bicycle", north(0.91))).toBe(45_000);
    expect(routeTimeoutMs("pedestrian", north(0.91))).toBe(45_000);
    expect(routeTimeoutMs("auto", north(5))).toBe(15_000);
  });
});

describe("fetchRoutes: no path to a stop", () => {
  afterEach(() => vi.unstubAllGlobals());
  // Berlin Hbf snaps to its car park (2 m high) and a closed forecourt: no way out for a truck
  const berlinHbf: [number, number] = [13.369545, 52.525083];
  const potsdamHbf: [number, number] = [13.066642, 52.39167];
  const truck = { ...DEFAULT_ROUTE_OPTIONS, vehicle: "truck" as const };
  type Asked = { timed: boolean; nearby: number[]; through?: true; excluded?: true };

  /**
   * Answers "no path" unless `finds` says the request finds one; returns the requests with
   * live traffic (the route; those without are the comparison, and the search for the stops to
   * put on a road nearby). `nearby` has the indexes of those stops.
   */
  function answer(finds: (asked: Asked) => boolean, live = true) {
    const asked: Asked[] = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (input.includes("/events/along")) return Response.json(closureOnRoute);
      if (!input.endsWith("/route")) return new Response("{}", { status: 500 }); // road labels
      const text = init.body as string;
      const body = JSON.parse(text) as {
        date_time?: unknown;
        exclude_locations?: unknown[];
        directions_type?: string;
        locations: Array<{ radius?: number; search_filter?: unknown }>;
      };
      const request: Asked = {
        timed: !!body.date_time,
        nearby: body.locations.flatMap((l, i) => (l.radius === 150 ? [i] : [])),
        ...(text.includes('"ignore_closures":true') && { through: true }),
        ...(body.exclude_locations && { excluded: true }),
      };
      // never in a tunnel under the place or on a motorway beside it
      for (const l of body.locations)
        expect(l.search_filter).toEqual({
          exclude_ferry: true,
          ...(l.radius && {
            exclude_tunnel: true,
            exclude_ramp: true,
            max_road_class: "primary",
          }),
        });
      if (text.includes('"current"') === live && (live || !body.directions_type))
        asked.push(request);
      if (finds(request)) return Response.json({ trip: recorded.trip });
      const noPath = { error_code: 442, error: "No path could be found for input" };
      return Response.json(noPath, { status: 400 });
    });
    return asked;
  }
  /** A closure scheduled on the recorded route (only a trip that avoids them asks). */
  const line = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6);
  const closureOnRoute = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "LineString", coordinates: line.slice(40, 60) },
        properties: { id: "works", kind: "closure", active: true, routable: true },
      },
    ],
  };

  it("doesn't quote a place time by moving the truck stop or ignoring restrictions", async () => {
    const asked = answer((r) => r.nearby.length > 0 || !!r.through || !r.timed);
    await expect(
      fetchPlaceDuration(berlinHbf, potsdamHbf, "auto", truck, new AbortController().signal),
    ).rejects.toMatchObject({ noRoute: true });
    expect(asked).toEqual([{ timed: true, nearby: [] }]);
  });

  it("a truck starts and ends on a road nearby it may use", async () => {
    const asked = answer((r) => r.nearby.length === 2);
    const routes = await fetchRoutes([berlinHbf, potsdamHbf], "auto", truck);
    expect(routes).toHaveLength(1);
    expect(routes[0]?.timeRestricted).toBeFalsy();
    expect(asked).toEqual([
      { timed: true, nearby: [] },
      { timed: true, nearby: [0, 1] },
    ]);
  });

  it("a truck tries nearby before the route outside a pedestrian zone's hours, then both", async () => {
    const asked = answer((r) => r.nearby.length === 2 && !r.timed);
    const routes = await fetchRoutes([berlinHbf, potsdamHbf], "auto", truck);
    expect(routes[0]?.timeRestricted).toBe(true);
    expect(routes[0]?.passesClosure).toBeFalsy();
    expect(asked).toEqual([
      { timed: true, nearby: [] },
      { timed: true, nearby: [0, 1] },
      { timed: false, nearby: [] },
      { timed: false, nearby: [0, 1] },
      { timed: true, nearby: [], through: true },
      { timed: true, nearby: [0, 1], through: true },
    ]);
  });

  // The car's only road to the Stephansdom in Vienna is a driveway 1.5 m high
  const suedtiroler: [number, number] = [16.376, 48.185];
  const stephansdom: [number, number] = [16.37385, 48.20817];
  const westbahnhof: [number, number] = [16.3371, 48.1966];

  it("a car goes to a road nearby where no car ever gets to the stop, and only there", async () => {
    for (const [stops, unreachable] of [
      [[suedtiroler, stephansdom], [1]],
      [[stephansdom, suedtiroler], [0]],
      [[suedtiroler, stephansdom, westbahnhof], [1]],
      [
        [stephansdom, suedtiroler, stephansdom],
        [0, 2],
      ],
    ] as Array<[Array<[number, number]>, number[]]>) {
      const asked = answer((r) => unreachable.every((i) => r.nearby.includes(i)));
      const [route] = await fetchRoutes(stops, "auto", DEFAULT_ROUTE_OPTIONS);
      expect(route?.timeRestricted).toBeFalsy();
      expect(route?.passesClosure).toBeFalsy();
      expect(asked.filter((r) => !r.through)).toEqual([
        { timed: true, nearby: [] },
        { timed: false, nearby: [] },
        { timed: true, nearby: unreachable },
      ]);
    }
  });

  it("finds no route for a car when no road nearby has a way either", async () => {
    const asked = answer(() => false);
    await expect(
      fetchRoutes([suedtiroler, stephansdom], "auto", DEFAULT_ROUTE_OPTIONS),
    ).rejects.toMatchObject({ noRoute: true });
    expect(asked).toEqual([
      { timed: true, nearby: [] },
      { timed: false, nearby: [] },
    ]);
  });

  it("a stop that is only closed now stays, with its note, also beside one no car gets to", async () => {
    // the start in a pedestrian zone closed at this hour
    const now = answer((r) => r.nearby.includes(1) && (!r.timed || r.nearby.includes(0)));
    const [route] = await fetchRoutes([suedtiroler, stephansdom], "auto", DEFAULT_ROUTE_OPTIONS);
    expect(route?.timeRestricted).toBe(true);
    expect(now.some((r) => r.nearby.includes(0))).toBe(false);
    // the start behind a live closure
    answer((r) => r.nearby.includes(1) && (!r.timed || !!r.through || r.nearby.includes(0)));
    const [closed] = await fetchRoutes([suedtiroler, stephansdom], "auto", DEFAULT_ROUTE_OPTIONS);
    expect(closed?.passesClosure).toBe(true);
  });

  it("a lost connection while asking again moves no stop and is not 'no route'", async () => {
    const asked = answer((r) => {
      if (!r.timed && !r.nearby.length) throw new TypeError("Failed to fetch");
      return r.nearby.length > 0;
    });
    const trip = fetchRoutes([suedtiroler, stephansdom], "auto", DEFAULT_ROUTE_OPTIONS);
    await expect(trip).rejects.toThrow("Failed to fetch");
    expect(asked.every((r) => !r.nearby.length)).toBe(true);
  });

  it("a stop behind a planned closure stays, and the route says it can't be avoided", async () => {
    const when = { time: Date.UTC(2026, 11, 20, 9), arriveBy: false };
    const avoiding = { ...DEFAULT_ROUTE_OPTIONS, avoidPlanned: true };
    const stops = [suedtiroler, stephansdom];
    const asked = answer((r) => !r.excluded || r.nearby.length > 0, false);
    const [route] = await fetchRoutes(stops, "auto", avoiding, undefined, when);
    expect(route?.plannedAvoided).toBe("impossible");
    expect(asked.some((r) => r.excluded)).toBe(true);
    expect(asked.every((r) => !r.nearby.length)).toBe(true);
    // where no car gets to the stop, the way round the closure goes to the road nearby too
    const moved = answer((r) => r.nearby.includes(1), false);
    const [round] = await fetchRoutes(stops, "auto", avoiding, undefined, when);
    expect(round?.plannedAvoided).toBe(1);
    expect(moved).toEqual([{ timed: true, nearby: [1], excluded: true }]);
  });

  it("compares later departures from and to the same roads nearby, without retrying", async () => {
    const asked: Asked[] = [];
    const later = Date.parse("2030-07-12T08:30:00Z");
    answer((r) => {
      asked.push(r);
      return r.nearby.includes(1);
    });
    const stops = [suedtiroler, stephansdom];
    const [route] = await fetchRoutes(stops, "auto", DEFAULT_ROUTE_OPTIONS);
    expect(route?.nearbyStops).toEqual([1]);
    asked.length = 0;
    const { signal } = new AbortController();
    const time = (nearby?: number[]) =>
      fetchDepartureDuration(stops, DEFAULT_ROUTE_OPTIONS, later, signal, nearby);
    expect(await time(route?.nearbyStops)).toBe(recorded.trip.summary.time);
    await expect(time()).rejects.toThrow("No path");
    expect(asked).toEqual([
      { timed: true, nearby: [1] },
      { timed: true, nearby: [] },
    ]);
  });

  it("looks for alternatives from and to the same roads nearby", async () => {
    const asked = answer((r) => r.nearby.includes(1));
    await fetchRoutes(
      [suedtiroler, stephansdom],
      "auto",
      DEFAULT_ROUTE_OPTIONS,
      undefined,
      undefined,
      { findMore: true },
    );
    const alternatives = asked.filter((r) => r.excluded);
    expect(alternatives.length).toBeGreaterThan(0);
    expect(alternatives.every((r) => r.timed && r.nearby.join() === "1")).toBe(true);
  });

  it("passes a closure that is the only way, timed, before trying without the time", async () => {
    const asked = answer((r) => !!r.through || !r.timed);
    const routes = await fetchRoutes([berlinHbf, potsdamHbf], "auto", DEFAULT_ROUTE_OPTIONS);
    expect(routes).toHaveLength(1);
    expect(routes[0]?.passesClosure).toBe(true);
    expect(routes[0]?.timeRestricted).toBeFalsy();
    expect(asked).toEqual([
      { timed: true, nearby: [] },
      { timed: false, nearby: [] },
      { timed: true, nearby: [], through: true },
    ]);
  });

  it("a planned trip has no live closures to pass", async () => {
    const asked = answer((r) => !r.timed);
    const later = { time: Date.UTC(2026, 11, 20, 9), arriveBy: false };
    const routes = await fetchRoutes(
      [berlinHbf, potsdamHbf],
      "auto",
      DEFAULT_ROUTE_OPTIONS,
      undefined,
      later,
    );
    expect(routes[0]?.passesClosure).toBeFalsy();
    expect(routes[0]?.timeRestricted).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe("a stop the router moved away from a live closure", () => {
  afterEach(() => vi.unstubAllGlobals());
  const village: [number, number] = [7, 51];
  const town: [number, number] = [7.2, 51];
  const between: [number, number] = [7.1, 51];
  const north = ([lon, lat]: [number, number], m: number): [number, number] => [
    lon,
    lat + m / 111_195,
  ];

  it.each(["no path", "moved stop"])("keeps a second closure closed after %s", async (failure) => {
    const direct = [village, town];
    const detour: [number, number][] = [village, [7.05, 51], [7.19, 51.01], town];
    const answer = (points: [number, number][]) => {
      const summary = { length: 14, time: 900 };
      return Response.json({
        trip: { summary, legs: [{ shape: encodePolyline(points, 6), summary, maneuvers: [] }] },
      });
    };
    let calls = 0;
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (input.includes("/events/along"))
        return Response.json({
          features: [
            {
              properties: {
                id: "b",
                kind: "closure",
                active: true,
                blocking: true,
                closedRoads: [
                  encodePolyline(
                    [
                      [7.19, 51],
                      [7.192, 51],
                    ],
                    6,
                  ),
                ],
              },
              geometry: {
                type: "LineString",
                coordinates: [
                  [7.192, 51],
                  [7.19, 51],
                ],
              },
            },
            {
              properties: { id: "a", kind: "closure", active: true, blocking: true },
              geometry: { type: "Point", coordinates: [7.02, 51] },
            },
          ],
        });
      if (!input.endsWith("/route")) return new Response("{}", { status: 500 });
      calls++;
      const body = JSON.parse(String(init.body)) as {
        date_time?: unknown;
        exclude_locations?: { lon: number }[];
      };
      if (!body.date_time) return answer(direct);
      const spots = body.exclude_locations?.map((s) => s.lon) ?? [];
      if (!asksThroughClosures(init) || spots.includes(7.02)) {
        if (failure === "moved stop") return answer([[7.04, 51], town]);
        return Response.json({ error_code: 442 }, { status: 400 });
      }
      return answer(
        spots.length && spots.every((lon) => lon > 7.19 && lon < 7.192) ? detour : direct,
      );
    });
    const route = await fetchLiveRoute(direct, "auto", DEFAULT_ROUTE_OPTIONS);
    expect(route.shape).toEqual(detour);
    expect(route.passesClosure).toBe(true);
    expect(route.timeRestricted).toBeFalsy();
    expect(calls).toBe(failure === "moved stop" ? 4 : 5);
  });

  /**
   * The router moves the stops by `live` metres, and by `through` when closures are ignored
   * (undefined: no answer). Returns how often that was asked.
   */
  function router(live: number[], through?: number[]) {
    const asked = { through: 0 };
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (!input.endsWith("/route")) return new Response("{}", { status: 500 }); // road labels
      const ignoring = asksThroughClosures(init);
      if (ignoring) asked.through++;
      const off = ignoring ? through : live;
      if (!off) return new Response("{}", { status: 503 });
      const body = JSON.parse(init.body as string) as { locations: { lon: number; lat: number }[] };
      const stops = body.locations.map(({ lon, lat }, i) => north([lon, lat], off[i] ?? 0));
      const summary = { length: 14, time: 900 };
      const legs = stops.slice(1).map((to, i) => ({
        shape: encodePolyline([stops[i] as [number, number], to], 6),
        summary,
        maneuvers: [
          { type: 1, instruction: "", begin_shape_index: 0, end_shape_index: 1, ...summary },
        ],
      }));
      return Response.json({ trip: { legs, summary } });
    });
    return asked;
  }
  const first = async (stops: [number, number][], when?: { time: number; arriveBy: boolean }) =>
    (await fetchRoutes(stops, "auto", DEFAULT_ROUTE_OPTIONS, undefined, when))[0];

  it("is reached through the closure, and the route says so", async () => {
    for (const [stops, live, through] of [
      [[village, town], [1246, 0], []],
      [[town, village], [0, 3861], []],
      [[town, between, village], [0, 900, 0], []],
      // a hut 1 km from the road, which is closed
      [
        [town, village],
        [0, 4000],
        [0, 1000],
      ],
    ] as Array<[[number, number][], number[], number[]]>) {
      const asked = router(live, through);
      const route = await first(stops);
      expect(route?.passesClosure).toBe(true);
      expect(distanceM(route?.shape[0] as [number, number], stops[0] as [number, number])).toBe(0);
      expect(asked.through).toBe(1);
      // a reroute as well
      const reroute = await fetchLiveRoute(stops, "auto", DEFAULT_ROUTE_OPTIONS);
      expect(reroute.passesClosure).toBe(true);
    }
  });

  it("stays where a car can get to when no closure is why, or another road is about as near", async () => {
    for (const through of [
      [0, 1200],
      [0, 700],
      undefined, // the router didn't answer
    ]) {
      const asked = router([0, 1200], through);
      const route = await first([town, village]);
      expect(route?.passesClosure).toBeFalsy();
      expect(route?.shape.at(-1)?.[1]).toBeCloseTo(north(village, 1200)[1], 5);
      expect(asked.through).toBe(1);
    }
  });

  it("isn't asked about for the last metres on foot, nor for a trip planned ahead", async () => {
    const near = router([0, 450], []);
    expect((await first([town, village]))?.passesClosure).toBeFalsy();
    expect(near.through).toBe(0);
    const planned = router([0, 3000], []);
    const later = { time: Date.UTC(2030, 6, 12, 9), arriveBy: false };
    expect((await first([town, village], later))?.passesClosure).toBeFalsy();
    expect(planned.through).toBe(0);
  });

  it("has no time on the place card, which can't show the warning", async () => {
    const time = () =>
      fetchPlaceDuration(
        town,
        village,
        "auto",
        DEFAULT_ROUTE_OPTIONS,
        new AbortController().signal,
      );
    router([0, 3000], []);
    await expect(time()).rejects.toMatchObject({ noRoute: true });
    router([0, 3000], [0, 3000]);
    expect(await time()).toBeGreaterThan(0);
  });
});

describe("personal route speeds", () => {
  afterEach(() => vi.unstubAllGlobals());
  const options = { ...DEFAULT_ROUTE_OPTIONS, speeds: { auto: 180, bicycle: 20, pedestrian: 5 } };

  const road = {
    length: 1,
    use: "road",
    road_class: "motorway",
    speed_limit: "unlimited",
    speeds_non_faded: { no_flow: 100 },
  };

  it("overrides the bike profile's speed and the walking pace, keeping wheelchair and eco defaults", () => {
    expect(costingOptions("bicycle", { ...options, bikeType: "ebike" }, true)).toMatchObject({
      bicycle: { cycling_speed: 20, use_hills: 0.8 },
    });
    expect(costingOptions("pedestrian", options, true)).toMatchObject({
      pedestrian: { walking_speed: 5 },
    });
    expect(costingOptions("pedestrian", { ...options, wheelchair: true }, true)).toEqual({
      pedestrian: { type: "wheelchair", use_ferry: 0.5 },
    });
    expect(costingOptions("auto", { ...options, eco: true }, true)).toMatchObject({
      auto: { top_speed: 100 },
    });
  });

  it("retimes only unrestricted motorway stretches and keeps measured traffic and turn costs", async () => {
    const edges = [
      road,
      { ...road, speed_limit: 100 },
      { ...road, speed_limit: undefined },
      { ...road, use: "ramp" },
      { ...road, road_class: "trunk" },
      { ...road, speeds_non_faded: { no_flow: 100, current_flow: 50 } },
    ];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/trace_attributes")) return Response.json({ edges });
      const live = String(init.body).includes("current");
      const time = live ? 255 : 219;
      return Response.json({
        trip: {
          summary: { has_highway: true, length: 6, time },
          legs: [
            {
              shape: "??okhB?",
              summary: { length: 6, time },
              maneuvers: [
                { length: 2, time: 75, begin_shape_index: 0, end_shape_index: 1 },
                { length: 4, time: time - 75, begin_shape_index: 1, end_shape_index: 1 },
              ],
            },
          ],
        },
      });
    });
    const [route] = await fetchRoutes(
      [
        [9, 52],
        [9.1, 52],
      ],
      "auto",
      options,
    );
    expect(route?.maneuvers.map((m) => m.timeS)).toEqual([59, 180]);
    expect(route?.legTimesS).toEqual([239]);
    expect(route?.timeS).toBe(239);
    expect(route?.baselineTimeS).toBe(187);
    for (const other of [
      { ...options, eco: true },
      { ...options, vehicle: "motorcycle" as const },
      { ...options, speeds: { auto: 999 } },
    ]) {
      const [unchanged] = await fetchRoutes(
        [
          [9, 52],
          [9.1, 52],
        ],
        "auto",
        other,
      );
      expect(unchanged?.timeS).toBe(255);
    }
  });
  it("overlaps a bounded number of stops and applies late matches to the right turns", async () => {
    const points: [number, number][] = [0, 1, 2, 3].map((lat) => [0, lat]);
    const legs = points.slice(1).map((_, i) => ({
      shape: encodePolyline(points.slice(i, i + 2), 6),
      maneuvers: [{ length: 111, time: 4000 }],
    }));
    const release = new Map<number, () => void>();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/route"))
        return Response.json({
          trip: { summary: { has_highway: true, length: 333, time: 12000 }, legs },
        });
      const body = JSON.parse(String(init.body));
      const lat = decodePolyline(body.encoded_polyline, 6)[0]?.[1] ?? -1;
      if (body.date_time) await new Promise<void>((done) => release.set(lat, done));
      const speeds = { no_flow: lat === 2 ? 90 : 100, current_flow: lat === 1 ? 50 : undefined };
      return Response.json({ edges: [{ ...road, length: 111, speeds_non_faded: speeds }] });
    });
    const routes = fetchRoutes(points, "auto", options);
    await vi.waitFor(() => expect([...release.keys()]).toEqual([0, 1]));
    release.get(1)?.();
    await vi.waitFor(() => expect(release.has(2)).toBe(true));
    release.get(2)?.();
    release.get(0)?.();
    const [route] = await routes;
    expect(route?.maneuvers.map((m) => m.timeS)).toEqual([2224, 4000, 1780]);
    expect(route?.timeS).toBe(8004);
    expect(route?.baselineTimeS).toBe(6228);
  });

  it.each([
    ["a stop preview while driving", undefined, 1],
    ["a planned trip", { time: Date.UTC(2030, 0, 1), arriveBy: false }, 4],
  ])("bounds the matches of %s", async (_, when, atOnce) => {
    const points: [number, number][] = [0, 1, 2, 3, 4, 5, 6].map((lat) => [0, lat]);
    const legs = points.slice(1).map((_, i) => ({
      shape: encodePolyline(points.slice(i, i + 2), 6),
      maneuvers: [{ length: 111, time: 4000 }],
    }));
    let running = 0;
    let most = 0;
    let asked = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/route"))
        return Response.json({
          trip: { summary: { has_highway: true, length: 666, time: 24000 }, legs },
        });
      asked++;
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done));
      running--;
      return Response.json({ edges: [{ ...road, length: 111 }] });
    });
    await fetchLiveRoute(points, "auto", options, undefined, when);
    expect([asked, most]).toEqual([6, atOnce]);
  });

  it.each(["live", "baseline"])(
    "recovers error 443 and skips delay for a partial %s match",
    async (partial) => {
      const shape = encodePolyline(
        [
          [0, 0],
          [0, 1],
          [0, 2],
        ],
        6,
      );
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        if (url.endsWith("/route"))
          return Response.json({
            trip: {
              summary: { has_highway: true, length: 222, time: 8000 },
              legs: [
                {
                  shape,
                  maneuvers:
                    body.directions_type === "none"
                      ? undefined
                      : [
                          { length: 111, time: 4000 },
                          { length: 111, time: 4000 },
                        ],
                },
              ],
            },
          });
        const first = body.encoded_polyline.startsWith("??");
        if (!first && body.shape_match === "walk_or_snap")
          return Response.json({ error_code: 443 }, { status: 400 });
        const length = first && Boolean(body.date_time) === (partial === "live") ? 20 : 111;
        return Response.json({ edges: [{ ...road, length }] });
      });
      const [route] = await fetchRoutes(
        [
          [0, 0],
          [0, 2],
        ],
        "auto",
        options,
      );
      expect(Boolean(route?.speedIncomplete)).toBe(partial === "live");
      expect(route?.baselineTimeS).toBeUndefined();
      expect(route?.maneuvers.map((m) => m.timeS)).toEqual([
        partial === "live" ? 4000 : 2224,
        2224,
      ]);
    },
  );
});
