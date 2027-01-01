import { describe, expect, it } from "vitest";
import playgroundAccess from "../../apps/geocoder/testdata/playground-access.json" with {
  type: "json",
};
import { extraPoi } from "./extra-pois.ts";

const node = (tags: Record<string, unknown>, coordinates = [6.9556712, 50.9565549]) => ({
  geometry: { type: "Point", coordinates },
  properties: { "@type": "node", "@id": 307181210, ...tags },
});

describe("extraPoi", () => {
  it("keeps a named healthcare place the basemap leaves out", () => {
    const poi = extraPoi(
      node({
        healthcare: "physiotherapist",
        name: "Physio:Logisch",
        "name:en": "Physio",
        website: "x",
      }),
    );
    expect(poi).toEqual({
      type: "Feature",
      id: 3071812101,
      geometry: { type: "Point", coordinates: [6.9556712, 50.9565549] },
      properties: { kind: "physiotherapist", name: "Physio:Logisch", "name:en": "Physio" },
    });
  });

  it("names an office by its office value, healthcare first", () => {
    expect(extraPoi(node({ office: "lawyer", name: "Kanzlei" }))?.properties.kind).toBe("lawyer");
    expect(
      extraPoi(node({ office: "company", healthcare: "laboratory", name: "Labor" }))?.properties
        .kind,
    ).toBe("laboratory");
    // "yes" says nothing about the place: the other key's value, or nothing
    expect(extraPoi(node({ healthcare: "yes", office: "it", name: "IT" }))?.properties.kind).toBe(
      "it",
    );
    expect(extraPoi(node({ office: "yes", name: "Büro" }))).toBeUndefined();
    expect(extraPoi(node({ office: "lawyer;notary", name: "Kanzlei" }))?.properties.kind).toBe(
      "lawyer",
    );
  });

  it("leaves out what the basemap draws already, and unnamed places", () => {
    expect(
      extraPoi(node({ amenity: "doctors", healthcare: "doctor", name: "Dr. A" })),
    ).toBeUndefined();
    expect(
      extraPoi(node({ shop: "hearing_aids", healthcare: "audiologist", name: "Hören" })),
    ).toBeUndefined();
    expect(
      extraPoi(node({ railway: "station", office: "travel_agent", name: "DB" })),
    ).toBeUndefined();
    expect(extraPoi(node({ healthcare: "dentist" }))).toBeUndefined();
    // a key the basemap doesn't make a POI of: still ours
    expect(extraPoi(node({ railway: "rail", office: "company", name: "Bahn" }))).toBeDefined();
  });

  describe("playgrounds and toilets", () => {
    const ring = [
      [7, 50],
      [7.001, 50],
      [7.001, 50.001],
      [7, 50.001],
      [7, 50],
    ];
    const area = (tags: Record<string, unknown>) => ({
      geometry: { type: "Polygon", coordinates: [ring] },
      properties: { "@type": "way", "@id": 7, ...tags },
    });
    it("keeps playground names and places an icon at the centre of the area", () => {
      const tags = { leisure: "playground", name: "Rheinpark", "name:en": "Rhine Park" };
      expect(extraPoi(area(tags))).toEqual({
        type: "Feature",
        id: 72,
        geometry: { type: "Point", coordinates: [7.0005, 50.0005] },
        properties: { kind: "playground", name: "Rheinpark", "name:en": "Rhine Park" },
      });
    });

    it("uses Nearby's playground access rules for points and areas, named or unnamed", () => {
      for (const [allowed, access] of playgroundAccess as [boolean, Record<string, string>][]) {
        for (const names of [{}, { name: "Park" }]) {
          const tags = { leisure: "playground", ...names, ...access };
          for (const object of [node(tags), area(tags)]) {
            expect(extraPoi(object)?.properties, JSON.stringify(object.properties)).toEqual(
              allowed ? { kind: "playground", ...names } : undefined,
            );
          }
        }
      }
    });

    it("still adds only unnamed toilet areas", () => {
      expect(extraPoi(area({ amenity: "toilets" }))?.properties.kind).toBe("toilets");
      expect(extraPoi(area({ amenity: "toilets", name: "WC" }))).toBeUndefined();
      expect(extraPoi(node({ amenity: "toilets" }))).toBeUndefined();
      expect(extraPoi(area({ amenity: "toilets", access: "private" }))).toBeUndefined();
      expect(extraPoi(area({ amenity: "place_of_worship" }))).toBeUndefined();
    });
  });

  it("adds a place of worship without a name when another source has it", () => {
    const names = new Map([["N307181210", "Kapelle St. Erhard"]]);
    const chapel = { amenity: "place_of_worship", religion: "christian" };
    expect(extraPoi(node(chapel), names)?.properties).toEqual({
      kind: "place_of_worship",
      kind_detail: "christian",
      name: "Kapelle St. Erhard",
    });
    // the basemap draws it once OSM has a name, and one no source knows stays out
    expect(extraPoi(node({ ...chapel, name: "Erhardskapelle" }), names)).toBeUndefined();
    expect(extraPoi(node({ ...chapel, "@id": 1 }), names)).toBeUndefined();
  });

  it("puts an area's point at the centre of its largest polygon, with a way's id", () => {
    const square = (x: number, y: number, d: number) => [
      [x, y],
      [x + d, y],
      [x + d, y + d],
      [x, y + d],
      [x, y],
    ];
    const poi = extraPoi({
      geometry: {
        type: "MultiPolygon",
        coordinates: [[square(7, 50, 0.001)], [square(7.1, 50.1, 0.01)]],
      },
      properties: { "@type": "way", "@id": 42, office: "government", name: "Jobcenter" },
    });
    expect(poi?.id).toBe(422);
    expect(poi?.geometry.coordinates).toEqual([7.105, 50.105]);
  });

  it("keeps a tiny room where it is (whole degrees cancel out: it landed 1 km away)", () => {
    // OSM way 1192927336, a room of about 1 m² in Karlsruhe
    const ring = [
      [8.4481687, 48.993581],
      [8.4481697, 48.993573],
      [8.44818, 48.9935793],
      [8.4481804, 48.9935806],
      [8.4481697, 48.9935826],
      [8.4481687, 48.993581],
    ];
    const poi = extraPoi({
      geometry: { type: "MultiPolygon", coordinates: [[ring]] },
      properties: { "@type": "way", "@id": 1192927336, office: "it", name: "103 (Hub)" },
    });
    const [x = 0, y = 0] = poi?.geometry.coordinates ?? [];
    expect(Math.abs(x - 8.448175)).toBeLessThan(0.00001);
    expect(Math.abs(y - 48.993578)).toBeLessThan(0.00001);
  });
});
