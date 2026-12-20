import type { Position } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { LineIndex } from "../src/along.ts";

describe("LineIndex", () => {
  const line: Array<[number, number]> = [
    [6.0, 51.0],
    [6.5, 51.0],
    [6.5, 51.3],
  ];
  const index = new LineIndex(line, 100);
  it("finds points near any segment, and not others", () => {
    expect(index.near([6.25, 51.0005])).toBe(true); // ~55 m off the first segment
    expect(index.near([6.5007, 51.2])).toBe(true); // ~50 m off the second
    expect(index.near([6.25, 51.002])).toBe(false); // ~220 m
    expect(index.near([7.0, 52.0])).toBe(false);
  });
  it("has the padded bbox of the line", () => {
    const [w, s, e, n] = index.bbox;
    expect(w).toBeLessThan(6.0);
    expect(s).toBeLessThan(51.0);
    expect(e).toBeGreaterThan(6.5);
    expect(n).toBeGreaterThan(51.3);
  });

  it.each([100, 500, 5000])("includes the exact %i m boundary on both halves", (within) => {
    const route = Array.from({ length: 10 }, (_, i): Position => [i / 10, 0]);
    const index = new LineIndex(route, within);
    const pad = within / 110_540;
    for (const lon of [0, 0.35, 0.4, 0.45, 0.9]) {
      expect(index.near([lon, pad])).toBe(true);
      expect(index.near([lon, -pad])).toBe(true);
      expect(index.near([lon, pad + 1e-8])).toBe(false);
    }
    // Inside the padded box at the endpoint, but outside its radius.
    expect(index.near([-within / 111_320, pad])).toBe(false);
  });

  it("tries the other half when the first box overlaps but its segments miss", () => {
    const index = new LineIndex(
      [
        [6, 51],
        [6, 52],
        [7, 52],
        [7, 51],
        [7, 51],
        [6.5, 51.5],
        [6, 51],
      ],
      5000,
    );
    expect(index.near([6.75, 51.25])).toBe(true);
    expect(index.near([6.25, 51.75])).toBe(false);
  });

  it("builds in one pass plus split points and skips distant segments on a long route", () => {
    let reads = 0;
    const route = Array.from({ length: 1500 }, (_, i): Position => [5 + i / 200, 51]);
    const counted = new Proxy(route, {
      get(target, key, receiver) {
        if (key !== "length") reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const index = new LineIndex(counted, 5000);
    expect(reads).toBeLessThan(1.5 * route.length);
    reads = 0;
    expect(index.near([12.49, 51.045])).toBe(true);
    expect(reads).toBeLessThan(50);
  });
});
