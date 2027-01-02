import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { filteredFloors, groupByFloor, isVenue, levelsOfPlace } from "./inside.ts";

const place = (id: string, level?: string, category = "shop=books"): Place => ({
  id,
  name: id,
  lngLat: [4.885, 52.36],
  category,
  osm: { type: "node", id: 1 },
  ...(level === undefined ? {} : { tags: { level } }),
});

describe("isVenue", () => {
  it("knows the kinds of places with shops inside", () => {
    expect(isVenue(place("Alexa", undefined, "shop=mall"))).toBe(true);
    expect(isVenue(place("Hbf", undefined, "railway=station"))).toBe(true);
    expect(isVenue(place("Rijksmuseum", undefined, "tourism=museum"))).toBe(true);
    expect(isVenue(place("Café", undefined, "amenity=cafe"))).toBe(false);
    expect(isVenue({ ...place("x", undefined, "shop=mall"), osm: undefined } as Place)).toBe(false);
  });
});

describe("levelsOfPlace", () => {
  it("splits lists and drops what isn't a number", () => {
    expect(levelsOfPlace(place("a", "0;1"))).toEqual(["0", "1"]);
    expect(levelsOfPlace(place("a", " -1 "))).toEqual(["-1"]);
    expect(levelsOfPlace(place("a", "UG;-1-1"))).toEqual(["-1", "0", "1"]);
    expect(levelsOfPlace(place("a", "UG"))).toEqual([]);
    expect(levelsOfPlace(place("a"))).toEqual([]);
  });
});

it("keeps food separate from art and shops with the same name, even beyond the preview", () => {
  const places = [
    place("Garden", "0", "tourism=artwork"),
    place("Garden gifts", "0", "shop=gift"),
    place("Garden café", "1", "amenity=cafe"),
    place("Bakery", "0", "shop=bakery"),
    place("Garden Grill", "0;1", "amenity=restaurant"),
    place("Garden Pub", undefined, "amenity=pub"),
  ];
  const food = filteredFloors(places, { query: " GARDEN ", kind: "addPlaceFood" });
  expect(food.map((g) => [g.level, g.places.map((p) => p.name)])).toEqual([
    ["0", ["Garden Grill"]],
    ["1", ["Garden café"]],
    [undefined, ["Garden Pub"]],
  ]);
  expect(filteredFloors(places, { query: "bakery", kind: "addPlaceFood" })).toHaveLength(1);
});

describe("groupByFloor", () => {
  it("groups lowest floor first, unknown last, keeping the order within a floor", () => {
    const groups = groupByFloor([
      place("café", "1"),
      place("shop", "0"),
      place("kiosk"),
      place("bakery", "-1-1"),
      place("books", "0"),
      place("x", "2.5"),
    ]);
    expect(groups.map((g) => [g.level, g.places.map((p) => p.id)])).toEqual([
      ["-1", ["bakery"]],
      ["0", ["shop", "books"]],
      ["1", ["café"]],
      ["2.5", ["x"]],
      [undefined, ["kiosk"]],
    ]);
  });
});
