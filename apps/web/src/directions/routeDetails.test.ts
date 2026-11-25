import { describe, expect, it } from "vitest";
import { cumulative, decodePolyline6, encodePolyline6, type LngLat } from "../lib/geo.ts";
import {
  chunkShape,
  laneIcon,
  signalPositions,
  speedLimitAt,
  speedLimitSpans,
} from "./routeDetails.ts";
import { costingFor, costingOptions, DEFAULT_ROUTE_OPTIONS } from "./valhalla.ts";

describe("encodePolyline6", () => {
  it("round-trips with the decoder (incl. negative coordinates)", () => {
    const line: LngLat[] = [
      [6.958312, 50.941278],
      [6.794321, 51.219912],
      [-0.127758, 51.507351],
    ];
    expect(decodePolyline6(encodePolyline6(line))).toEqual(line);
  });
});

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
    expect(speedLimitAt(spans, 1200)).toBe(50);
    expect(speedLimitAt(spans, 1550)).toBeUndefined();
    expect(speedLimitAt(spans, 3000)).toBe("none");
  });
});

describe("laneIcon", () => {
  it("shows the indication that applies to a valid lane", () => {
    expect(
      laneIcon({ indications: ["straight", "right"], valid: true, validIndication: "right" }),
    ).toBe("arrow-right");
    expect(laneIcon({ indications: ["slight left"], valid: false })).toBe("arrow-slight-left");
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
