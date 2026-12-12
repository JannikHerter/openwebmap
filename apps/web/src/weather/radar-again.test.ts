import { describe, expect, it } from "vitest";
import { asksAgain } from "./radar-again.ts";

describe("asksAgain", () => {
  it("asks again for a slow frame, whenever it is shown", () => {
    expect(asksAgain(6_000, 5 * 60_000)).toBe(true);
  });

  it("asks again for any frame in the first minute after the radar is turned on", () => {
    expect(asksAgain(300, 2_000)).toBe(true);
    expect(asksAgain(300, 59_000)).toBe(true);
  });

  it("doesn't ask again for a fast frame later on", () => {
    expect(asksAgain(300, 61_000)).toBe(false);
    expect(asksAgain(4_900, 5 * 60_000)).toBe(false);
  });
});
