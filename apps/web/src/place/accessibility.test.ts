import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { placeAccessibility } from "./accessibility.ts";

const cafe: Place = { id: "c", name: "Café", category: "amenity=cafe", lngLat: [4.88, 52.36] };

describe("placeAccessibility", () => {
  it("omits unknown access and never promotes a facility to a venue rating", () => {
    const tags = { wheelchair: "unknown", toilets: "yes", outdoor_seating: "yes" };
    expect(placeAccessibility({ ...cafe, tags }, [])).toBeNull();
    const wc = {
      ...cafe,
      id: "w",
      category: "amenity=toilets",
      tags: { wheelchair: "designated" },
    };
    const access = placeAccessibility(cafe, [wc, wc]);
    expect(access?.wheelchair).toBeUndefined();
    expect(access?.toilets).toBeUndefined();
    expect(access?.accessibleToiletsInside).toEqual([wc]);
  });

  it("separates limited toilet access from general access and skips conflicting tags", () => {
    const tags = { wheelchair: "yes", "toilets:wheelchair": "limited" };
    expect(placeAccessibility({ ...cafe, tags }, [])).toMatchObject({
      wheelchair: "yes",
      toilets: "limited",
    });
    expect(placeAccessibility({ ...cafe, category: "amenity=toilets", tags }, [])).toBeNull();
    expect(placeAccessibility({ ...cafe, tags: { wheelchair: "no" } }, [])?.wheelchair).toBe("no");
  });
});
