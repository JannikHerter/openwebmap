import { describe, expect, it } from "vitest";
import { mapWorkerCount } from "./gl.ts";

describe("map workers", () => {
  it("half the cores, from one to four", () => {
    expect(mapWorkerCount(12)).toBe(4);
    expect(mapWorkerCount(6)).toBe(3);
    expect(mapWorkerCount(4)).toBe(2);
    expect(mapWorkerCount(2)).toBe(1);
    expect(mapWorkerCount(1)).toBe(1);
    // a browser that doesn't say
    expect(mapWorkerCount(undefined)).toBe(1);
  });
});
