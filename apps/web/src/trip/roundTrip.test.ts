import { describe, expect, it } from "vitest";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { roundTripPoints } from "./roundTrip.ts";

const start: LngLat = [6.9583, 50.9413];

function loopLength(points: LngLat[]): number {
  const loop = [start, ...points, start];
  return loop.slice(1).reduce((sum, p, i) => sum + distanceM(loop[i] as LngLat, p), 0);
}

describe("roundTripPoints", () => {
  it("gives three stops", () => {
    expect(roundTripPoints(start, 20_000, 45)).toHaveLength(3);
  });

  it("is a loop that leaves room for winding roads", () => {
    const straight = loopLength(roundTripPoints(start, 20_000, 45));
    expect(straight).toBeGreaterThan(12_000);
    expect(straight).toBeLessThan(16_000);
  });

  it("all stops are equally far from the circle's centre", () => {
    const [a, b, c] = roundTripPoints(start, 10_000, 0) as [LngLat, LngLat, LngLat];
    // bearing 0: the middle stop is straight north of the start, across the circle
    expect(b[0]).toBeCloseTo(start[0], 5);
    expect(b[1]).toBeGreaterThan(start[1]);
    expect(distanceM(a, c)).toBeCloseTo(distanceM(start, b), -1);
  });

  it("another bearing gives another loop", () => {
    expect(roundTripPoints(start, 10_000, 0)).not.toEqual(roundTripPoints(start, 10_000, 120));
  });
});
