import { describe, expect, it } from "vitest";
import { distanceLonLatM, distanceM } from "./geo.ts";

describe("distanceM", () => {
  it("≈ 111 km per degree of latitude", () => {
    expect(distanceM([8, 50], [8, 51])).toBeCloseTo(111_195, -1);
    expect(distanceM([8, 50], [8, 50])).toBe(0);
  });

  it("takes [lon, lat]: a degree of longitude at 50° N is only ≈ 71.5 km", () => {
    // swapped coordinates would measure a degree of latitude here (≈ 111 km)
    expect(distanceM([8, 50], [9, 50])).toBeCloseTo(71_474, -1);
    expect(distanceLonLatM(8, 50, 9, 50)).toBeCloseTo(71_474, -1);
  });

  it("gives the same result with and without arrays, to the last bit", () => {
    expect(distanceLonLatM(6.1, 51.2, 6.3, 51.25)).toBe(distanceM([6.1, 51.2], [6.3, 51.25]));
  });
});
