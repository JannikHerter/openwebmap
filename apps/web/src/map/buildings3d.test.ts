import { describe, expect, it } from "vitest";
import { inPolygon } from "../lib/geo.ts";
import { containsAny, indexPoints } from "./buildings3d.ts";

describe("inPolygon", () => {
  const square: Array<[number, number]> = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const hole: Array<[number, number]> = [
    [4, 4],
    [6, 4],
    [6, 6],
    [4, 6],
    [4, 4],
  ];

  it("finds points inside, outside and in holes", () => {
    expect(inPolygon([2, 2], [square])).toBe(true);
    expect(inPolygon([12, 2], [square])).toBe(false);
    expect(inPolygon([5, 5], [square, hole])).toBe(false);
    expect(inPolygon([3, 5], [square, hole])).toBe(true);
  });
});

describe("containsAny", () => {
  const box = (w: number, s: number, e: number, n: number): Array<[number, number]> => [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];

  it("finds a part inside a building and ignores one next to it", () => {
    const grid = indexPoints([[6.9581, 50.9411]]);
    expect(containsAny([[box(6.958, 50.941, 6.9583, 50.9413)]], grid)).toBe(true);
    expect(containsAny([[box(6.9585, 50.941, 6.9588, 50.9413)]], grid)).toBe(false);
  });

  it("finds parts of a building that spans several grid cells", () => {
    const grid = indexPoints([[6.9651, 50.9455]]);
    expect(containsAny([[box(6.95, 50.94, 6.97, 50.95)]], grid)).toBe(true);
  });

  it("respects courtyards and west/south coordinates", () => {
    const yard = [box(-1, -1, 1, 1), box(-0.5, -0.5, 0.5, 0.5)];
    expect(containsAny([yard], indexPoints([[0, 0]]))).toBe(false);
    expect(containsAny([yard], indexPoints([[-0.75, -0.75]]))).toBe(true);
  });

  it("handles empty geometry", () => {
    expect(containsAny([], indexPoints([[0, 0]]))).toBe(false);
  });
});
