import { describe, expect, it } from "vitest";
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
