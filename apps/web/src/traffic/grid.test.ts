import { describe, expect, it } from "vitest";
import { snapToGrid } from "./grid.ts";

describe("snapToGrid", () => {
  it("contains the bbox it was given", () => {
    const b: [number, number, number, number] = [6.91, 50.92, 7.01, 50.97];
    const g = snapToGrid(b, 13);
    expect(g[0]).toBeLessThanOrEqual(b[0]);
    expect(g[1]).toBeLessThanOrEqual(b[1]);
    expect(g[2]).toBeGreaterThanOrEqual(b[2]);
    expect(g[3]).toBeGreaterThanOrEqual(b[3]);
  });
  it("gives nearby views the same request", () => {
    expect(snapToGrid([6.91, 50.92, 7.01, 50.97], 13)).toEqual(
      snapToGrid([6.915, 50.925, 7.012, 50.968], 13),
    );
  });
  it("uses coarser cells further out", () => {
    const fine = snapToGrid([6.9, 50.9, 7.0, 51.0], 13);
    const coarse = snapToGrid([6.9, 50.9, 7.0, 51.0], 9);
    expect(coarse[2] - coarse[0]).toBeGreaterThan(fine[2] - fine[0]);
  });
});
