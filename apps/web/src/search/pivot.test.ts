import { describe, expect, it } from "vitest";
import { PIVOT_POSITION_MAX_AGE_MS, searchPivot } from "./pivot.ts";

describe("searchPivot", () => {
  const center: [number, number] = [9.4, 48.1];
  const bounds: [number, number, number, number] = [9.3, 48.0, 9.5, 48.2];
  const now = 1_000_000_000;

  it("searches around the user while they are on the visible map", () => {
    expect(searchPivot(center, bounds, { lngLat: [9.45, 48.05], at: now - 1000 }, now)).toEqual([
      9.45, 48.05,
    ]);
  });

  it("searches around the map's middle when the map shows somewhere else", () => {
    expect(searchPivot(center, bounds, { lngLat: [6.95, 50.94], at: now }, now)).toEqual(center);
  });

  it("ignores an old position, and works without one or without bounds", () => {
    const old = {
      lngLat: [9.45, 48.05] as [number, number],
      at: now - PIVOT_POSITION_MAX_AGE_MS - 1,
    };
    expect(searchPivot(center, bounds, old, now)).toEqual(center);
    expect(searchPivot(center, bounds, null, now)).toEqual(center);
    expect(searchPivot(center, null, { lngLat: [9.45, 48.05], at: now }, now)).toEqual(center);
  });
});
