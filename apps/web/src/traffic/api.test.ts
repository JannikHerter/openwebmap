import { describe, expect, it } from "vitest";
import { sectionBoxes } from "./api.ts";

describe("sectionBoxes", () => {
  it("splits a long trip into boxes the planned-events API accepts", () => {
    // Groningen → Passau, roughly
    const shape: Array<[number, number]> = Array.from({ length: 200 }, (_, i) => [
      6.57 + (13.43 - 6.57) * (i / 199),
      53.22 + (48.57 - 53.22) * (i / 199),
    ]);
    const boxes = sectionBoxes(shape);
    expect(boxes.length).toBeGreaterThan(1);
    for (const [w, s, e, n] of boxes) expect((e - w) * (n - s)).toBeLessThan(30);
    // together they cover the whole route
    expect(Math.min(...boxes.map((b) => b[0]))).toBeLessThanOrEqual(6.57);
    expect(Math.max(...boxes.map((b) => b[2]))).toBeGreaterThanOrEqual(13.43);
  });

  it("keeps a city trip in one box", () => {
    expect(
      sectionBoxes([
        [6.9, 50.9],
        [7.0, 50.95],
      ]),
    ).toHaveLength(1);
  });
});
