import { bboxOfCoordinates, type Position } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import {
  coordsBBox,
  coordsLengthM,
  lineLengthM,
  sameCoords,
  thinCoords,
  thinLine,
  toCoords,
  toPositions,
} from "../src/polyline.ts";

/** A wiggly line with points from a few metres to a few hundred metres apart. */
function randomLine(n: number, seed: number): Position[] {
  let x = 6 + (seed % 7) / 10;
  let y = 51 + (seed % 5) / 10;
  let r = seed;
  const rand = () => {
    r = (r * 1103515245 + 12345) % 2 ** 31;
    return r / 2 ** 31;
  };
  return Array.from({ length: n }, () => {
    x += (rand() - 0.3) * 0.004;
    y += (rand() - 0.5) * 0.003;
    return [x, y] as Position;
  });
}

const round4 = (x: number, y: number): Position => [
  Math.round(x * 1e4) / 1e4,
  Math.round(y * 1e4) / 1e4,
];

describe("lineLengthM", () => {
  it("adds up the great-circle lengths of the segments", () => {
    // 1° of latitude (≈ 111.2 km), then 1° of longitude at 51° N (≈ 70.0 km)
    const line: Position[] = [
      [8, 50],
      [8, 51],
      [9, 51],
    ];
    expect(lineLengthM(line)).toBeCloseTo(111_195 + 69_976, -2);
  });
});

describe("compact lines", () => {
  it("keep the exact doubles", () => {
    const line = randomLine(50, 3);
    expect(toPositions(toCoords(line))).toEqual(line);
    expect(sameCoords(toCoords(line), toCoords(line))).toBe(true);
    expect(sameCoords(toCoords(line), toCoords(line.slice(1)))).toBe(false);
  });

  it("give the same results as the Position[] helpers, to the last bit", () => {
    for (let seed = 1; seed < 40; seed++) {
      const line = randomLine(1 + (seed % 30), seed);
      const c = toCoords(line);
      expect(coordsBBox(c)).toEqual(bboxOfCoordinates(line));
      expect(coordsLengthM(c)).toBe(lineLengthM(line));
      for (const minM of [0, 10, 40, 150, 300])
        expect(thinCoords(c, minM, round4)).toEqual(
          (minM > 0 ? thinLine(line, minM) : line).map(([x, y]) => round4(x, y)),
        );
    }
  });

  it("treat NaN and infinities as JSON does", () => {
    expect(sameCoords(new Float64Array([Number.NaN, 1]), new Float64Array([Infinity, 1]))).toBe(
      true,
    );
    expect(sameCoords(new Float64Array([0, 1]), new Float64Array([-0, 1]))).toBe(true);
    expect(sameCoords(new Float64Array([0, 1]), new Float64Array([Number.NaN, 1]))).toBe(false);
  });
});
