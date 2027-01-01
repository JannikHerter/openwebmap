import type { Position } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import {
  CoordPool,
  coordsBBox,
  lineLengthM,
  type StoredCoords,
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
  it("shares buffers only within a pool and keeps old lines across block boundaries", () => {
    const pool = new CoordPool();
    const line: Position[] = [
      [-5.123456, 43.1],
      [4.1, 53.123456],
    ];
    const first = pool.add(line);
    const precise: Position[] = [
      [6.1234567, 51],
      [7, 52],
    ];
    const second = pool.add(precise);
    expect(first).toBeInstanceOf(Int32Array);
    expect(second).toBeInstanceOf(Float64Array);
    expect(pool.add([[7, 54]]).buffer).toBe(first.buffer);
    expect(new CoordPool().add(line).buffer).not.toBe(first.buffer);
    // Both lines need more than a block.
    const long = Array.from({ length: 10_000 }, (_, i): Position => [i / 1e6, -45]);
    const packed = pool.add(long);
    const full = pool.add([...long, [7, 52.1111111]]);
    expect(toPositions(packed.subarray(-2))[0]).toEqual(long.at(-1));
    expect(toPositions(full.subarray(-2))[0]).toEqual([7, 52.1111111]);
    expect(toPositions(first)).toStrictEqual(line);
    expect(toPositions(second)).toStrictEqual(precise);
    const exact = toCoords(line);
    expect(sameCoords(exact, first)).toBe(true);
    expect(sameCoords(first, exact)).toBe(true);
    exact[0] = (exact[0] as number) + 1e-8;
    expect(sameCoords(first, exact)).toBe(false);
  });

  it("keeps every value the integer representation cannot reproduce", () => {
    const pool = new CoordPool();
    for (const x of [-0, 0.0000001, 2 ** 31 / 1e6, Number.NaN, Infinity]) {
      const line: Position[] = [
        [0, 0],
        [1, x],
      ];
      const stored = pool.add(line);
      expect(stored).toBeInstanceOf(Float64Array);
      expect(toPositions(stored)).toStrictEqual(line);
    }
  });

  it("keep the exact doubles", () => {
    const line = randomLine(50, 3);
    expect(toPositions(toCoords(line))).toEqual(line);
    expect(sameCoords(toCoords(line), toCoords(line))).toBe(true);
    expect(sameCoords(toCoords(line), toCoords(line.slice(1)))).toBe(false);
  });

  it("matches the Position[] helpers to the last bit in either format", () => {
    const pool = new CoordPool();
    const check = (line: Position[], c: StoredCoords) => {
      expect(toPositions(c)).toStrictEqual(line);
      const xs = line.map(([x]) => x);
      const ys = line.map(([, y]) => y);
      expect(coordsBBox(c)).toEqual([
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      ]);
      for (const minM of [0, 10, 40, 150, 300])
        expect(thinCoords(c, minM, round4)).toEqual(
          (minM > 0 ? thinLine(line, minM) : line).map(([x, y]) => round4(x, y)),
        );
    };
    for (let seed = 1; seed < 40; seed++) {
      const precise = randomLine(1 + (seed % 30), seed);
      const rounded = precise.map(
        ([x, y]): Position => [Math.round(-x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6],
      );
      check(precise, toCoords(precise));
      check(rounded, pool.add(rounded));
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
