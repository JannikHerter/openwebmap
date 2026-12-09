import { describe, expect, it } from "vitest";
import { panoramaxTag } from "./panoramax.ts";

describe("panoramaxTag", () => {
  it("joins the plain and the numbered keys, the plain one first", () => {
    expect(
      panoramaxTag({
        "panoramax:1": "b",
        panoramax: "a",
        "panoramax:0": "c",
        name: "Site calaminaire",
      }),
    ).toBe("a;c;b");
    // only numbered keys (23 objects in Belgium have no plain one)
    expect(panoramaxTag({ "panoramax:0": "c" })).toBe("c");
    expect(panoramaxTag({ name: "x" })).toBeUndefined();
  });
});
