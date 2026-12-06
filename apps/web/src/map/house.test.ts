import type * as maplibregl from "maplibre-gl";
import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { buildingAt, houseIn, type Outline } from "./house.ts";

// Kettenacker Straße 34, Pfronstetten: a house about 20 m × 15 m
const outline: Outline = [
  [
    [
      [9.4011, 48.2329],
      [9.4014, 48.2329],
      [9.4014, 48.23312],
      [9.4011, 48.23312],
      [9.4011, 48.2329],
    ],
  ],
];

const house: Place = {
  id: "W366506720",
  name: "Kettenacker Straße 34",
  lngLat: [9.4012662, 48.2330157],
  address: "72539 Pfronstetten",
  category: "place=house",
  kind: "house",
  addr: { housenumber: "34" },
};
const neighbour: Place = {
  ...house,
  id: "W366506685",
  name: "Kettenacker Straße 30",
  addr: { housenumber: "30" },
  lngLat: [9.4016234, 48.2333807],
};

describe("houseIn", () => {
  it("is the address inside the tapped building", () => {
    expect(houseIn([house, neighbour], outline)).toBe(house);
  });

  it("is not the neighbour's address for a building without one (a barn)", () => {
    expect(houseIn([neighbour], outline)).toBeUndefined();
    expect(houseIn([], outline)).toBeUndefined();
    // a named barn: still no address of its own
    const barn: Place = {
      id: "W2",
      name: "Alte Scheune",
      lngLat: house.lngLat,
      address: "72539 Pfronstetten",
      category: "building=barn",
      kind: "house",
    };
    expect(houseIn([barn, neighbour], outline)).toBeUndefined();
  });

  it("prefers the building to a shop in it that is nearer the tap", () => {
    const shop: Place = {
      id: "N1",
      name: "Bäckerei",
      lngLat: [9.40115, 48.23292],
      category: "shop=bakery",
      kind: "house",
      addr: { housenumber: "34" },
    };
    expect(houseIn([shop, house], outline)).toBe(house);
    // only the shop has the address: it names the house
    expect(houseIn([shop, neighbour], outline)).toBe(shop);
  });

  it("is no street or town the tap is in", () => {
    const street: Place = {
      id: "W1",
      name: "Kettenacker Straße",
      lngLat: house.lngLat,
      category: "highway=residential",
      kind: "street",
    };
    expect(houseIn([street], outline)).toBeUndefined();
  });
});

describe("buildingAt", () => {
  // a church tower (a building:part) drawn over the church: the tap hits the tower first
  const ring = (w: number, s: number, e: number, n: number) => [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ];
  const tower = ring(9.4011, 48.2329, 9.40112, 48.23292);
  const church = outline[0] ?? [];
  const map = {
    getZoom: () => 18,
    getLayer: () => ({}),
    queryRenderedFeatures: () => [
      { properties: { kind: "building_part" }, geometry: { type: "Polygon", coordinates: tower } },
      { properties: { kind: "building" }, geometry: { type: "Polygon", coordinates: church } },
    ],
  } as unknown as maplibregl.Map;

  it("is the whole building, not a part of it", () => {
    expect(buildingAt(map, { x: 10, y: 10 })).toEqual([church]);
    expect(houseIn([house], buildingAt(map, { x: 10, y: 10 }) ?? [])).toBe(house);
  });
});
