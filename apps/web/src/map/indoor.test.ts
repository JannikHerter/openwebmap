import { describe, expect, it } from "vitest";
import {
  farFrom,
  freeBoxes,
  type IndoorFeature,
  isOnLevel,
  levelsOf,
  nearestGround,
  otherFloorPois,
  withFloorPois,
} from "./indoor.ts";

describe("levelsOf", () => {
  it("splits level lists and sorts them, lowest first", () => {
    expect(levelsOf(["0", "-1;0", "1", "", "2;3", "1"])).toEqual(["-1", "0", "1", "2", "3"]);
  });

  it("expands signed ranges in lists and keeps only explicit fractional levels", () => {
    expect(levelsOf(["-2-1", "0"])).toEqual(["-2", "-1", "0", "1"]);
    expect(levelsOf(["-2--1"])).toEqual(["-2", "-1"]);
    expect(levelsOf(["-1;0;0.5;1-3"])).toEqual(["-1", "0", "0.5", "1", "2", "3"]);
    expect(levelsOf(["-1--0.5; -0.5-1.5"])).toEqual(["-1", "-0.5", "0", "1", "1.5"]);
    for (const tag of ["B-1", "3-1", "0-999", "0-9999999999"])
      expect(levelsOf([tag])).toEqual([tag]);
  });
});

describe("nearestGround", () => {
  it("takes the ground floor, else the one nearest it", () => {
    expect(nearestGround(["-1", "0", "1"])).toBe("0");
    expect(nearestGround(["-3", "-2", "-1"])).toBe("-1");
    expect(nearestGround(["-2", "1", "2"])).toBe("1");
    expect(nearestGround([])).toBeUndefined();
    expect(nearestGround(["UG", "0", "1"])).toBe("0");
    expect(nearestGround(["UG"])).toBe("UG");
  });
});

describe("isOnLevel", () => {
  it("finds a level in a list, not in a longer one", () => {
    expect(isOnLevel("-1;0", "0")).toBe(true);
    expect(isOnLevel("-1", "1")).toBe(false);
    expect(isOnLevel("10", "1")).toBe(false);
    expect(isOnLevel("-2--1", "-1")).toBe(true);
    expect(isOnLevel("-2-1", "0.5")).toBe(false);
    expect(isOnLevel("-1;0;0.5;1-8", "7")).toBe(true);
  });
});

const square = (x: number, y: number, size = 1): GeoJSON.Polygon => ({
  type: "Polygon",
  coordinates: [
    [
      [x, y],
      [x + size, y],
      [x + size, y + size],
      [x, y + size],
      [x, y],
    ],
  ],
});

describe("otherFloorPois", () => {
  const room = (name: string, level: string, x = 0): IndoorFeature => ({
    name,
    level,
    indoor: "room",
    geometry: square(x, 0),
  });
  const within = (...xs: number[]) => [
    "within",
    { type: "MultiPolygon", coordinates: xs.map((x) => square(x, 0).coordinates) },
  ];

  it("hides a shop in its own room on another floor: name and room together", () => {
    const filter = otherFloorPois(
      [room("Bakery", "-1"), room("Books", "-1", 4), room("Shoes", "0", 2)],
      "0",
    );
    expect(filter).toEqual([
      "all",
      ["match", ["get", "name"], "Bakery", within(0), "Books", within(4), false],
      ["!", ["match", ["get", "name"], "Shoes", within(2), false]],
    ]);
  });

  it("keeps a shop in a room of its name on the shown floor, or one spanning it", () => {
    expect(otherFloorPois([room("Café", "-1"), room("Café", "0", 2)], "0")).toEqual([
      "all",
      ["match", ["get", "name"], "Café", within(0), false],
      ["!", ["match", ["get", "name"], "Café", within(2), false]],
    ]);
    expect(otherFloorPois([room("Store", "-1;0")], "0")).toBeUndefined();
    expect(otherFloorPois([room("Store", "-2-1")], "0")).toBeUndefined();
  });

  it("ignores rooms without a floor, corridors and areas", () => {
    expect(otherFloorPois([room("Pandora", "")], "0")).toBeUndefined();
    // a station's area has the name of the stops above it
    const area: IndoorFeature = { ...room("Hauptbahnhof", "-2"), indoor: "area" };
    expect(otherFloorPois([area], "0")).toBeUndefined();
  });
});

describe("withFloorPois", () => {
  const style = ["==", ["get", "kind"], "shop"];
  const floorA = ["match", ["get", "name"], "A", false];
  const floorB = ["match", ["get", "name"], "B", false];

  it("adds the POIs to leave out, replaces them, and takes them out again", () => {
    const a = withFloorPois(style, floorA as never);
    expect(withFloorPois(a, floorB as never)).toEqual(withFloorPois(style, floorB as never));
    expect(withFloorPois(a, undefined)).toEqual(style);
  });

  it("finds its part inside a filter another part of the app wrapped around it", () => {
    const hide = ["!", ["in", ["get", "kind"], ["literal", ["restaurant"]]]];
    const category = ["all", withFloorPois(style, floorA as never), hide];
    expect(withFloorPois(category, floorB as never)).toEqual([
      "all",
      withFloorPois(style, floorB as never),
      hide,
    ]);
    expect(withFloorPois(category, undefined)).toEqual(["all", style, hide]);
  });
});

describe("freeBoxes", () => {
  const rect = (left: number, top: number, right: number, bottom: number) =>
    ({ left, top, right, bottom }) as DOMRectReadOnly;

  it("the sidebar's corner: beside it and below it", () => {
    expect(freeBoxes(1400, 900, [rect(12, 12, 412, 130)])).toEqual([
      [
        [0, 0],
        [1400, 12],
      ],
      [
        [0, 130],
        [1400, 900],
      ],
      [
        [0, 12],
        [12, 130],
      ],
      [
        [412, 12],
        [1400, 130],
      ],
    ]);
  });

  it("a sheet and a search bar fixed at the top: the strip between them", () => {
    expect(freeBoxes(390, 844, [rect(0, 500, 390, 844), rect(16, 10, 374, 70)])).toEqual([
      [
        [0, 0],
        [390, 10],
      ],
      [
        [0, 70],
        [390, 500],
      ],
      [
        [0, 10],
        [16, 70],
      ],
      [
        [374, 10],
        [390, 70],
      ],
    ]);
  });

  it("a bottom sheet: above it; no panel: the whole map", () => {
    expect(freeBoxes(390, 844, [rect(0, 500, 390, 844)])).toEqual([
      [
        [0, 0],
        [390, 500],
      ],
    ]);
    expect(freeBoxes(390, 844, [])).toEqual([
      [
        [0, 0],
        [390, 844],
      ],
    ]);
  });
});

describe("farFrom", () => {
  it("is a room some kilometres away, not one nearby", () => {
    expect(farFrom(square(11.565, 48.139, 0.0001), 11.566, 48.139)).toBe(false);
    expect(farFrom(square(11.6, 48.139, 0.0001), 11.566, 48.139)).toBe(true);
  });
});
