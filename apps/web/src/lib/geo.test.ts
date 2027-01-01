import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import { type LngLat, pointAlong, snapToLine, snapWithin } from "./geo.ts";

describe("pointAlong", () => {
  it("chooses the first segment at a repeated vertex with or without a starting hint", () => {
    const line: LngLat[] = [
      [0, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [2, 0],
    ];
    const cum = [0, 100, 100, 100, 200];
    expect(pointAlong(line, cum, 100)).toEqual({ point: [1, 0], index: 0 });
    for (const m of [0, 99, 100, 101, 200, 201]) {
      expect(pointAlong(line, cum, m)).toEqual(pointAlong(line, cum, m, 0));
    }
  });
});

describe("snapWithin", () => {
  it("finds exactly the same segment, distance and position as scanning the whole line", () => {
    // Out and back on the same road (ties go to the first visit), a repeated vertex,
    // then a single long segment with no vertex near its middle.
    const road: LngLat[] = Array.from({ length: 170 }, (_, i) => [
      6 + i * 0.001,
      51 + Math.sin(i / 10) * 0.003,
    ]);
    const line: LngLat[] = [...road, ...road.toReversed(), [6, 51.4]];
    const near = snapWithin(line, 40);
    for (const p of [...road, [6, 51.2], [6.1, 51.2]] as LngLat[]) {
      for (const offset of [0, 0.0002, -0.0004]) {
        const q: LngLat = [p[0], p[1] + offset];
        const full = snapToLine(line, q);
        expect(near(q)).toEqual(full && full.distanceM <= 40 ? full : undefined);
      }
    }
  });

  it("includes the cutoff itself and handles an empty line", () => {
    const near = snapWithin(
      [
        [-1, 0],
        [1, 0],
      ],
      40,
    );
    const degrees = 40 / (EARTH_RADIUS_M * (Math.PI / 180));
    expect(near([0, degrees])?.distanceM).toBe(40);
    expect(near([0, degrees + 1e-12])).toBeUndefined();
    expect(snapWithin([], 40)([0, 0])).toBeUndefined();
  });
});
