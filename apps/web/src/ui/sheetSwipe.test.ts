import { describe, expect, it } from "vitest";
import { swipedExpanded } from "./sheetSwipe.ts";

describe("swipedExpanded", () => {
  it("closes an open sheet swiped down and opens a closed one swiped up", () => {
    expect(swipedExpanded(true, 120)).toBe(false);
    expect(swipedExpanded(false, -120)).toBe(true);
  });

  it("keeps the sheet as it is for a short drag or one the other way", () => {
    expect(swipedExpanded(true, 20)).toBe(true);
    expect(swipedExpanded(false, -20)).toBe(false);
    expect(swipedExpanded(true, -120)).toBe(true);
    expect(swipedExpanded(false, 120)).toBe(false);
  });
});
