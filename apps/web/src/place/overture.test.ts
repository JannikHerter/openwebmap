import { licenseParts } from "@openwebmap/shared/licenses";
import { describe, expect, it } from "vitest";
import { placeFromPhoton } from "../search/photon.ts";
import { overtureCredit, overtureSource, overtureTags } from "./overture.ts";

describe("Overture places", () => {
  it("come from search by their Overture id", () => {
    // the geocoder's answer for a place from build-overture.sh (Photon API), trimmed: "other",
    // as its lines have no rank_address (the street holds the house number)
    const place = placeFromPhoton({
      geometry: { coordinates: [7.0612, 50.8853] },
      properties: {
        osm_key: "amenity",
        osm_value: "dentist",
        type: "other",
        name: "Mehring Michael Zahnarztpraxis",
        street: "Kaiserstraße 11",
        postcode: "51145",
        city: "Köln",
        countrycode: "DE",
        extra: { "overture:id": "08f1fa0b4a1c2d3e", "overture:source": "BrightQuery" },
      },
    });
    expect(place.id).toBe("overture:08f1fa0b4a1c2d3e");
    expect(place.osm).toBeUndefined();
    expect(place.category).toBe("amenity=dentist");
    expect(overtureSource(place)).toBe("BrightQuery");
  });

  it("are the places with an Overture source and no OSM id", () => {
    const at = { id: "x", name: "Praxis", lngLat: [6.9, 50.9] as [number, number] };
    expect(overtureSource({ ...at, tags: { "overture:source": "meta" } })).toBe("meta");
    expect(overtureSource(at)).toBeUndefined();
    expect(
      overtureSource({ ...at, osm: { type: "node", id: 1 }, tags: { "overture:source": "meta" } }),
    ).toBeUndefined();
  });

  it("come from a link or a file only with a source whose licence the build checked", () => {
    expect(overtureTags("Foursquare", "a1")).toEqual({
      "overture:source": "Foursquare",
      "overture:id": "a1",
    });
    expect(overtureTags("meta", "a b")).toEqual({ "overture:source": "meta" });
    for (const source of ["constructor", "__proto__", "NewSource", "", null])
      expect(overtureTags(source, "a1")).toBeUndefined();
  });

  it("credit the source with its licence, linked", () => {
    expect(overtureCredit("meta")).toBe("Overture Maps Foundation · Meta (CDLA-Permissive-2.0)");
    expect(overtureCredit("Foursquare")).toBe("Overture Maps Foundation · Foursquare (Apache-2.0)");
    expect(overtureCredit("AllThePlaces")).toBe(
      "Overture Maps Foundation · All the Places (CC0 1.0)",
    );
    for (const source of ["meta", "Foursquare", "AllThePlaces", "BrightQuery"])
      expect(licenseParts(overtureCredit(source)).some((p) => typeof p === "object")).toBe(true);
  });
});
