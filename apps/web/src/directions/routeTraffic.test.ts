import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { congestionLevel, congestionSpans } from "./routeTraffic.ts";

describe("congestionLevel", () => {
  it("compares the live speed with the usual one", () => {
    expect(congestionLevel(80, 100)).toBeUndefined();
    expect(congestionLevel(60, 100)).toBe("moderate");
    expect(congestionLevel(30, 100)).toBe("slow");
    expect(congestionLevel(10, 100)).toBe("jam");
    expect(congestionLevel(10, 0)).toBeUndefined();
  });
});

describe("congestionSpans", () => {
  // the values of a real trace_attributes answer on the A27 near Breda (2026-11-27)
  const shape: LngLat[] = Array.from({ length: 8 }, (_, i) => [4.8 + i * 0.001, 51.6]);
  it("merges neighbouring edges of one level and skips those without live data", () => {
    const spans = congestionSpans(
      [
        { begin_shape_index: 0, end_shape_index: 1, speeds_non_faded: { no_flow: 94 } },
        {
          begin_shape_index: 1,
          end_shape_index: 3,
          speeds_non_faded: { current_flow: 12, no_flow: 36 },
        },
        {
          begin_shape_index: 3,
          end_shape_index: 5,
          speeds_non_faded: { current_flow: 14, no_flow: 40 },
        },
        {
          begin_shape_index: 5,
          end_shape_index: 7,
          speeds_non_faded: { current_flow: 56, no_flow: 85 },
        },
      ],
      shape,
    );
    expect(spans.map((s) => [s.level, s.coordinates.length])).toEqual([
      ["slow", 5],
      ["moderate", 3],
    ]);
  });
});
