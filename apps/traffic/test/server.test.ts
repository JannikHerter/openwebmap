import { describe, expect, it } from "vitest";
import { effectiveZoom } from "../src/server.ts";

describe("effectiveZoom", () => {
  it("keeps the client zoom for browser-sized views", () => {
    // padded view of a 1400 px wide screen at zoom 12 ≈ 1° wide
    expect(effectiveZoom(12, [6.5, 51.0, 7.5, 51.4])).toBe(12);
  });
  it("caps the zoom for whole-region requests", () => {
    expect(effectiveZoom(12, [-4.4, 46, 21.6, 56])).toBeLessThan(8);
  });
  it("treats missing bbox as zoomed out", () => {
    expect(effectiveZoom(14, undefined)).toBe(7);
  });
});
