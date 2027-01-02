import { afterEach, describe, expect, it, vi } from "vitest";
import { cumulative, distanceM, type LngLat, lineLength } from "../lib/geo.ts";
import { missedStops } from "./missedStops.ts";
import {
  fetchRouteDetails,
  laneIcon,
  type SpeedLimitSpan,
  signalPositions,
  speedLimitAt,
  speedLimitSpans,
  traceDistances,
} from "./routeDetails.ts";
import { chunkShape, MISSED_STOP_M } from "./trace.ts";
import { costingFor, costingOptions, DEFAULT_ROUTE_OPTIONS } from "./valhalla.ts";

describe("chunkShape", () => {
  // ~111 m per 0.001° latitude
  const line: LngLat[] = Array.from({ length: 101 }, (_, i) => [7, 50 + i * 0.001]);

  it("keeps short shapes in one piece", () => {
    const chunks = chunkShape(line, 50_000);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.points).toHaveLength(101);
  });

  it("splits long shapes into connected pieces below the limit", () => {
    const chunks = chunkShape(line, 2_000);
    expect(chunks.length).toBeGreaterThan(4);
    for (const [i, c] of chunks.entries()) {
      const len = cumulative(c.points).at(-1) ?? 0;
      expect(len).toBeLessThanOrEqual(2_000);
      const next = chunks[i + 1];
      // the last point of a chunk is the first of the next one
      if (next) expect(next.start).toBe(c.start + c.points.length - 1);
    }
    expect(chunks.at(-1)?.points.at(-1)).toEqual(line.at(-1));
  });

  it("ends a piece at every stop it is given", () => {
    const chunks = chunkShape(line, 50_000, [40, 70]);
    expect(chunks.map((c) => [c.start, c.start + c.points.length - 1])).toEqual([
      [0, 40],
      [40, 70],
      [70, 100],
    ]);
  });

  it("adds points where the shape's are more than 1 km apart, as map matching needs", () => {
    // a straight motorway: vertices 3.6 km and 2.2 km apart (the E17 near Gent), then 111 m
    const shape: LngLat[] = [
      [3.928015, 51.071187],
      [3.979149, 51.074307],
      [4.009, 51.081],
      [4.009, 51.082],
    ];
    const [chunk, ...rest] = chunkShape(shape);
    expect(rest).toHaveLength(0);
    expect(chunk?.start).toBe(0);
    const points = chunk?.points ?? [];
    // 4 + 3 for the 3.6 km gap, + 2 for the 2.2 km one
    expect(points).toHaveLength(9);
    for (const p of shape) expect(points).toContainEqual(p);
    for (const [i, p] of points.entries()) {
      const prev = points[i - 1];
      if (prev) expect(distanceM(prev, p)).toBeLessThanOrEqual(1_000);
    }
    expect(lineLength(points)).toBeCloseTo(lineLength(shape), 3);
    // The router drops the extra points and can repeat a stop. Its edge
    // indices still give us the correct junctions on the original line.
    const matched = [shape[0] as LngLat, ...shape];
    expect(traceDistances(points, matched)).toEqual(cumulative(matched));
    expect(
      traceDistances(
        points,
        matched.map(([x, y]) => [x, y + 0.0001]),
      ),
    ).toBeUndefined();
  });

  it("keeps `start` an index into the shape it was given", () => {
    // 111 km between the first two points, then 111 m steps
    const shape: LngLat[] = [
      [7, 49],
      [7, 50],
      ...Array.from({ length: 10 }, (_, i): LngLat => [7, 50.001 + i * 0.001]),
    ];
    const chunks = chunkShape(shape, 100_000);
    expect(chunks.map((c) => c.start)).toEqual([0, 1]);
    expect(chunks[1]?.points).toEqual(shape.slice(1));
  });
});

describe("speedLimitSpans", () => {
  it("merges consecutive edges and maps 'unlimited' to none", () => {
    const spans = speedLimitSpans(
      [
        { speed_limit: 50, length: 0.2 },
        { speed_limit: 50, length: 0.3 },
        { length: 0.1 }, // unknown
        { speed_limit: 120, length: 1 },
        { speed_limit: "unlimited", length: 2 },
      ],
      1000,
    );
    expect(spans).toEqual([
      { fromM: 1000, toM: 1500, limit: 50 },
      { fromM: 1600, toM: 2600, limit: 120 },
      { fromM: 2600, toM: 4600, limit: "none" },
    ]);
    expect(speedLimitAt(spans, 1200)?.limit).toBe(50);
    expect(speedLimitAt(spans, 1550)).toBeUndefined();
    expect(speedLimitAt(spans, 3000)?.limit).toBe("none");
  });
});

describe("fetchRouteDetails", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Four pieces of about 111 km each.
  const shape: LngLat[] = [50, 51, 52, 53, 54].map((lat) => [7, lat]);
  const route = { shape, costing: "truck", maneuvers: [] };

  it("requests everything in parallel but exposes only stable prefixes, even across a failed match", async () => {
    let release!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => {
      release = resolve;
    });
    // The third piece fails only after navigation has received an early limit.
    let fail!: () => void;
    const third = new Promise<Response>((resolve) => {
      fail = () => resolve(new Response(null, { status: 503 }));
    });
    const requests: string[] = [];
    const answers = [
      first,
      Response.json({ edges: [{ speed_limit: 50, length: 110 }] }),
      third,
      Response.json({ edges: [{ speed_limit: "unlimited", length: 1 }] }),
    ];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      requests.push(`${url} ${JSON.parse(String(init.body)).costing}`);
      return url.endsWith("trace_attributes") ? answers.shift() : Response.json({ matchings: [] });
    });
    const updates: SpeedLimitSpan[][] = [];
    const done = fetchRouteDetails(route, undefined, (limits) => {
      updates.push(limits);
      fail();
    });
    expect(requests).toEqual([
      ...Array(4).fill("/api/route/trace_attributes truck"),
      ...Array(4).fill("/api/route/trace_route truck"),
    ]);
    // The second piece has answered already. The first one's match extends into it.
    release(Response.json({ edges: [{ speed_limit: 80, length: 112 }] }));
    const { speedLimits } = await done;
    expect(updates).toEqual([speedLimits.slice(0, 1), speedLimits.slice(0, 2), speedLimits]);
    for (const prefix of updates) expect(speedLimitAt(prefix, 111_500)?.limit).toBe(80);
    expect(speedLimits[1]?.fromM).toBe(cumulative(shape)[1]);
    expect(speedLimitAt(speedLimits, 112_000)?.limit).toBe(50);
    expect(speedLimitAt(speedLimits, 300_000)).toBeUndefined();
    expect(speedLimitAt(speedLimits, 334_000)?.limit).toBe("none");
  });

  it("gives the signs along the road their number, in mph up to the border", async () => {
    // the third edge crosses the border: its limit is the new country's, its stretch is not yet
    const line: LngLat[] = [50, 50.005, 50.01, 50.015, 50.02].map((lat) => [7, lat]);
    const at = (begin_shape_index: number, speed_limit: number) => ({
      ...{ begin_shape_index, end_shape_index: begin_shape_index + 1 },
      ...{ speed_limit, length: 0.556 },
    });
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) =>
      Response.json({
        shape: JSON.parse(String(init.body)).encoded_polyline,
        edges: [at(0, 97), at(1, 48), at(2, 100), at(3, 100)],
      }),
    );
    const { streets } = await fetchRouteDetails({ ...route, shape: line, mph: [[0, 3]] });
    expect(streets.map((s) => s.limit)).toEqual([30, 100]);
  });

  it("keeps the previous unit when its limit continues and omits ambiguous crossing signs", async () => {
    const line: LngLat[] = [50, 50.001, 50.002, 50.003].map((lat) => [7, lat]);
    for (const [crossing, after] of [
      [50, 48],
      [60, 48],
      [50, 50],
    ] as const) {
      vi.stubGlobal("fetch", async (_: string, init: RequestInit) =>
        Response.json({
          shape: JSON.parse(String(init.body)).encoded_polyline,
          admins: [{ country_code: "IE" }, { country_code: "GB" }],
          edges: [50, crossing, after].map((speed_limit, i) => ({
            speed_limit,
            length: 0.111,
            begin_shape_index: i,
            end_shape_index: i + 1,
            end_node: { admin_index: i === 0 ? 0 : 1 },
          })),
        }),
      );
      const { speedLimits, streets } = await fetchRouteDetails({
        ...route,
        shape: line,
        mph: [[2, 3]],
      });
      const sign = speedLimitAt(speedLimits, 170);
      if (crossing === 50 && after === 48) expect(sign?.mph).toBe(false);
      else expect(sign).toBeUndefined();
      expect(speedLimitAt(speedLimits, 260)?.mph).toBe(true);
      expect(streets.map((s) => s.limit)).toEqual(after === 48 ? [30] : []);
    }
  });

  it("stops publishing when navigation cancels even if the remaining responses still arrive", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", async () => Response.json({ edges: [{ speed_limit: 30, length: 1 }] }));
    const publish = vi.fn(() => controller.abort());
    await fetchRouteDetails(route, controller.signal, publish);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe("laneIcon", () => {
  it("shows the indication that applies to a valid lane", () => {
    expect(
      laneIcon({ indications: ["straight", "right"], valid: true, validIndication: "right" }),
    ).toBe("arrow-right");
    expect(laneIcon({ indications: ["slight left"], valid: false })).toBe("arrow-slight-left");
  });

  it("turns round to the right where people drive on the left", () => {
    const lane = { indications: ["uturn"], valid: true };
    expect(laneIcon(lane)).toBe("uturn-left");
    expect(laneIcon({ ...lane, driveOnLeft: true })).toBe("uturn-right");
  });
});

describe("route profiles", () => {
  it("maps vehicles to Valhalla costings, with truck dimensions", () => {
    const truck = { ...DEFAULT_ROUTE_OPTIONS, vehicle: "truck" as const, truckHeightM: 3.2 };
    expect(costingFor("auto", truck)).toBe("truck");
    expect(costingOptions("auto", truck, true)).toMatchObject({
      truck: { height: 3.2, weight: 18 },
    });
    expect(costingFor("bicycle", truck)).toBe("bicycle");
  });

  it("sets bicycle type and wheelchair", () => {
    const o = { ...DEFAULT_ROUTE_OPTIONS, bikeType: "road" as const, wheelchair: true };
    expect(costingOptions("bicycle", o, true)).toMatchObject({
      bicycle: { bicycle_type: "Road" },
    });
    expect(costingOptions("pedestrian", o, true)).toMatchObject({
      pedestrian: { type: "wheelchair" },
    });
  });

  it("fills in options missing from old history entries", () => {
    const old = { avoidTolls: true, avoidHighways: false, avoidFerries: false };
    expect(costingOptions("auto", old as typeof DEFAULT_ROUTE_OPTIONS, false)).toMatchObject({
      auto: { use_tolls: 0 },
    });
  });
});

describe("road breakdown", () => {
  it("classifies surfaces and road types and sums lengths", async () => {
    const { breakdownOf, roadClass, surfaceClass, SURFACE_KEYS } = await import(
      "./routeDetails.ts"
    );
    const edges = [
      { surface: "paved_smooth", use: "cycleway", length: 1 },
      { surface: "gravel", use: "track", length: 0.5 },
      { surface: "paved", road_class: "primary", use: "road", length: 2 },
      { road_class: "residential", use: "road", length: 0.5 },
    ];
    expect(breakdownOf(edges, (e) => surfaceClass(e.surface), SURFACE_KEYS)).toEqual([
      { key: "paved", meters: 3000 },
      { key: "compacted", meters: 500 },
      { key: "unpaved", meters: 0 },
      { key: "unknown", meters: 500 },
    ]);
    expect(edges.map((e) => roadClass(e, false))).toEqual(["cycleway", "path", "main", "quiet"]);
    // asphalt path (Vennbahn) is a cycle path, not a trail
    expect(roadClass({ use: "path", surface: "paved_smooth" }, false)).toBe("cycleway");
    expect(roadClass({ road_class: "trunk" }, true)).toBe("motorway");
  });
});

describe("hiking difficulty", () => {
  it("sums metres per SAC grade, T3 and harder together", async () => {
    const { breakdownOf, hardestSac, sacPart, SAC_KEYS } = await import("./routeDetails.ts");
    const edges = [
      { sac_scale: 0, length: 2 },
      { length: 1 },
      { sac_scale: 2, length: 0.5 },
      { sac_scale: 3, length: 0.25 },
      { sac_scale: 5, length: 0.25 },
    ];
    expect(breakdownOf(edges, sacPart, SAC_KEYS)).toEqual([
      { key: "sac0", meters: 3000 },
      { key: "sac1", meters: 0 },
      { key: "sac2", meters: 500 },
      { key: "sac3", meters: 500 },
    ]);
    expect(hardestSac(edges)).toBe(5);
    expect(hardestSac([{}])).toBe(0);
  });
});

describe("signalPositions", () => {
  it("finds traffic lights on edges (and nodes), one per junction", () => {
    const edges = [
      { length: 0.1, traffic_signal: true },
      { length: 0.2 },
      // both halves of a dual carriageway, 20 m apart: one junction
      { length: 0.05, traffic_signal: true },
      { length: 0.02, traffic_signal: true },
      { length: 0.3, end_node: { traffic_signal: true } },
    ];
    expect(signalPositions(edges, 1000).map(Math.round)).toEqual([1100, 1350, 1670]);
  });
});

describe("missedStops", () => {
  const a: LngLat = [11, 47.4];
  const b: LngLat = [11.01, 47.4];
  const c: LngLat = [11.02, 47.4];
  // a stop maneuver where the route reaches stop 1 (shape index 1)
  const route = (shape: LngLat[]) => ({
    shape,
    maneuvers: [{ beginShapeIndex: 1, stop: 1 }] as never,
  });
  const off = (p: LngLat, m: number): LngLat => [p[0], p[1] + m / 111_320];

  it("finds the stop the router moved, also one on the way", () => {
    expect(missedStops(route([a, b, c]), [a, b, c])).toEqual([]);
    const [moved] = missedStops(route([a, off(b, -2000), c]), [a, b, c]);
    expect(moved?.index).toBe(1);
    expect(moved?.meters).toBeGreaterThan(1900);
    // drawn from the route to the stop
    expect(moved?.line).toEqual([off(b, -2000), b]);
    expect(missedStops(route([off(a, 500), b, c]), [a, b, c])[0]?.index).toBe(0);
    expect(missedStops(route([a, b, off(c, 900)]), [a, b, c])[0]?.index).toBe(2);
  });

  it("gives the worst one first, skips unchecked stops and keeps small moves quiet", () => {
    const both = missedStops(route([off(a, 500), off(b, 900), c]), [a, b, c]);
    expect(both.map((m) => m.index)).toEqual([1, 0]);
    expect(missedStops(route([a, off(b, 900), c]), [a, null, c])).toEqual([]);
    expect(missedStops(route([a, off(b, MISSED_STOP_M - 20), c]), [a, b, c])).toEqual([]);
  });
});
