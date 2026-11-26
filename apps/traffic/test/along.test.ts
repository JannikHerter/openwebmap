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
});
