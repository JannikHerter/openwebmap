import { describe, expect, it } from "vitest";
import { withPart } from "./poiFilter.ts";

describe("withPart", () => {
  const style = ["==", ["get", "kind"], "shop"];
  const a = ["!", ["in", ["get", "kind"], ["literal", ["restaurant"]]]];
  const b = ["!", ["in", ["get", "kind"], ["literal", ["cafe"]]]];
  const floor = ["!", ["match", ["get", "name"], "A", true, false]];

  it("adds a part around the filter, replaces it, and takes it out again", () => {
    const withA = withPart(style, "category", a);
    expect(withA).toEqual(["all", style, a, ["to-boolean", "owm:category"]]);
    expect(withPart(withA, "category", b)).toEqual(withPart(style, "category", b));
    expect(withPart(withA, "category", undefined)).toEqual(style);
  });

  it("works on a layer without a filter", () => {
    const withA = withPart(undefined, "category", a);
    expect(withA).toEqual(["all", true, a, ["to-boolean", "owm:category"]]);
    expect(withPart(withA, "category", undefined)).toBe(true);
    expect(withPart(undefined, "category", undefined)).toBeUndefined();
  });

  it("changes nothing when a part is added again, so two parts don't take turns", () => {
    let filter = withPart(withPart(style, "category", a), "indoor-floor", floor);
    const settled = filter;
    for (let i = 0; i < 3; i++) {
      filter = withPart(filter, "category", a);
      filter = withPart(filter, "indoor-floor", floor);
    }
    expect(filter).toEqual(settled);
  });

  it("takes out its own part from inside another's and leaves the other", () => {
    const both = withPart(withPart(style, "category", a), "indoor-floor", floor);
    expect(withPart(both, "category", undefined)).toEqual(withPart(style, "indoor-floor", floor));
  });

  it("adds itself again to the filter a new style put in", () => {
    // the transit map wraps the style's filter; the category's part was gone with the old one
    const transit = ["all", style, ["in", ["get", "kind"], ["literal", ["station"]]]];
    const withA = withPart(transit, "category", a);
    expect(withPart(withA, "category", undefined)).toEqual(transit);
  });
});
