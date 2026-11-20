import { describe, expect, it } from "vitest";
import { inPolygon } from "./buildings3d.ts";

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
