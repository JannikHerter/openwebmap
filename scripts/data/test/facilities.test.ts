import { expect, it } from "vitest";
import { facilities } from "../facilities.ts";

it("keeps the typed OSM id, coordinates and access tags even for a named facility", () => {
  const tags = { amenity: "toilets", access: "customers", name: "Hotel" };
  expect([
    ...facilities({
      properties: { "@id": 17, "@type": "node", ...tags },
      geometry: { type: "Point", coordinates: [9, 48] },
    }),
  ]).toEqual([{ osm: "N17", key: "amenity", value: "toilets", lon: 9, lat: 48, tags }]);
});

it("uses the same area point as the map and leaves out unrelated members", () => {
  const geometry = {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
      ],
    ],
  };
  const properties = { "@id": 17, "@type": "relation", leisure: "playground" };
  expect([...facilities({ properties, geometry })]).toMatchObject([
    { osm: "R17", key: "leisure", value: "playground", lon: 1, lat: 1 },
  ]);
  expect([...facilities({ properties: { ...properties, leisure: "park" }, geometry })]).toEqual([]);
});
