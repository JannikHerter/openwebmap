import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Place } from "../search/photon.ts";
import {
  askAfterArrival,
  hotelStarsLabel,
  ratedHere,
  ratingBadge,
  rememberRated,
  reviewable,
  turnPromptOff,
} from "./ratings.ts";

const cafe: Place = {
  id: "N1",
  name: "Café Reichard",
  lngLat: [6.9578, 50.9418],
  category: "amenity=cafe",
  osm: { type: "node", id: 1 },
};

describe("reviewable places", () => {
  it("places you visit, not towns, areas or pins", () => {
    expect(reviewable(cafe)).toBe(true);
    expect(reviewable({ ...cafe, category: "place=city" })).toBe(false);
    expect(reviewable({ ...cafe, category: "boundary=administrative" })).toBe(false);
    expect(reviewable({ ...cafe, isPin: true })).toBe(false);
  });
});

describe("ratings in lists", () => {
  it("shows the average in stars with the count", () => {
    expect(ratingBadge({ count: 3, average: 80 })?.text).toBe("★ 4.2 (3)");
    expect(ratingBadge({ count: 1, average: 100 })?.text).toBe("★ 5 (1)");
  });

  it("shows nothing for opinions without stars", () => {
    expect(ratingBadge({ count: 2 })).toBeUndefined();
  });
});

describe("hotel classification", () => {
  it("reads OSM stars on places to stay", () => {
    expect(hotelStarsLabel("tourism=hotel", "4")).toBe("4 stars");
    expect(hotelStarsLabel("tourism=hotel", "4S")).toBe("4 stars superior");
    expect(hotelStarsLabel("tourism=guest_house", "3.5")).toBe("3.5 stars");
  });

  it("ignores stars elsewhere and values it can't read", () => {
    // on a restaurant `stars` may be Michelin's or anything else
    expect(hotelStarsLabel("amenity=restaurant", "2")).toBeUndefined();
    expect(hotelStarsLabel("tourism=hotel", "yes")).toBeUndefined();
    expect(hotelStarsLabel("tourism=hotel", "7")).toBeUndefined();
    expect(hotelStarsLabel("tourism=hotel", undefined)).toBeUndefined();
  });
});

describe("asking after a trip", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });
    vi.stubGlobal("window", { dispatchEvent: () => true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks about a place of OSM once, until it's rated here", () => {
    expect(askAfterArrival(cafe)).toBe(true);
    expect(askAfterArrival(null)).toBe(false);
    // an address or a pin has no OSM object to file the review under
    expect(askAfterArrival({ ...cafe, osm: undefined })).toBe(false);
    // a house or a street: a trip home, not a visit to rate
    expect(askAfterArrival({ ...cafe, category: "building=yes" })).toBe(false);
    expect(askAfterArrival({ ...cafe, category: "highway=residential" })).toBe(false);
    rememberRated("node/1");
    expect(ratedHere("node/1")).toBe(true);
    expect(askAfterArrival(cafe)).toBe(false);
  });

  it("never asks once turned off", () => {
    turnPromptOff();
    expect(askAfterArrival(cafe)).toBe(false);
  });
});
