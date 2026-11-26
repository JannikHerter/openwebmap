import { describe, expect, it } from "vitest";
import { isTransitStop } from "./stops.ts";

describe("isTransitStop", () => {
  it("recognises stations and stops from Photon and the basemap", () => {
    expect(isTransitStop({ category: "railway=station" })).toBe(true);
    expect(isTransitStop({ category: "public_transport=station" })).toBe(true);
    expect(isTransitStop({ category: "highway=bus_stop" })).toBe(true);
    expect(isTransitStop({ category: "railway=tram_stop" })).toBe(true);
    // basemap POI kinds are labelled amenity=<kind> by MapInteractions
    expect(isTransitStop({ category: "amenity=train_station" })).toBe(true);
    expect(isTransitStop({ category: "amenity=ferry_terminal" })).toBe(true);
    // the station building, which search often finds first (Utrecht Centraal)
    expect(isTransitStop({ category: "building=train_station" })).toBe(true);
  });

  it("ignores other places and dropped pins", () => {
    expect(isTransitStop({ category: "amenity=fuel" })).toBe(false);
    expect(isTransitStop({ category: "amenity=charging_station" })).toBe(false);
    expect(isTransitStop({ category: "building=yes" })).toBe(false);
    expect(isTransitStop({})).toBe(false);
    expect(isTransitStop({ category: "railway=station", isPin: true })).toBe(false);
  });
});
