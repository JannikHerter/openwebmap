import { describe, expect, it } from "vitest";
import { retryDelayMs } from "./retryImagery.ts";

describe("retryDelayMs", () => {
  it("backs off past the publisher pause of one minute", () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([5_000, 15_000, 30_000, 60_000]);
  });
  it("gives up after four tries", () => {
    expect(retryDelayMs(5)).toBeUndefined();
  });
});
