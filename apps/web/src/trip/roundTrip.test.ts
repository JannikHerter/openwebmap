import { describe, expect, it } from "vitest";
import type { StreetMode } from "../directions/valhalla.ts";
import { distanceM, type LngLat, lineLength } from "../lib/geo.ts";
import { roundTripPoints } from "./roundTrip.ts";

const start: LngLat = [6.9583, 50.9413];

describe("roundTripPoints", () => {
  it("leaves more room for driving detours, especially on short loops", () => {
    // Fraction of the requested length covered by straight lines between the pins.
    const straight = (mode: StreetMode, km: number) => {
      const points = roundTripPoints(start, km * 1000, 182, mode);
      expect(points).toHaveLength(3);
      return lineLength([start, ...points, start]) / (km * 1000);
    };

    expect(straight("auto", 50)).toBeCloseTo(0.56);
    expect(straight("auto", 100)).toBeCloseTo(0.64);
    expect(straight("bicycle", 50)).toBeCloseTo(0.69);
    expect(straight("pedestrian", 5)).toBeCloseTo(0.69);
  });

  it("all stops are equally far from the circle's centre", () => {
    const [a, b, c] = roundTripPoints(start, 10_000, 0, "bicycle") as [LngLat, LngLat, LngLat];
    // bearing 0: the middle stop is straight north of the start, across the circle
    expect(b[0]).toBeCloseTo(start[0], 5);
    expect(b[1]).toBeGreaterThan(start[1]);
    expect(distanceM(a, c)).toBeCloseTo(distanceM(start, b), -1);
  });

  it("another bearing gives another loop", () => {
    expect(roundTripPoints(start, 10_000, 0, "bicycle")).not.toEqual(
      roundTripPoints(start, 10_000, 120, "bicycle"),
    );
  });
});
