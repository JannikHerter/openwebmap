import { describe, expect, it } from "vitest";
import { POI_KINDS } from "../../apps/web/src/map/basemap/pois.ts";
import { CATEGORIES, categoriesCsv, parseCategory } from "./overture-categories.ts";
import { osmPlace } from "./overture-osm.ts";

describe("Overture categories", () => {
  it("are kinds the extra POI layer draws", () => {
    for (const [category, tag] of Object.entries(CATEGORIES)) {
      if (tag === null) continue;
      const { value } = parseCategory(tag);
      // a kind the map doesn't draw, or not in the extra layer (pois.ts `b(…)`): a place
      // the map leaves out, but search would find
      expect(POI_KINDS[value]?.layer, `${category} → ${value}`).toMatch(/^(extra|both)$/);
    }
  });

  it("splits a tag into key, value and detail", () => {
    expect(parseCategory("amenity=restaurant;pizza")).toEqual({
      key: "amenity",
      value: "restaurant",
      detail: "pizza",
    });
    expect(parseCategory("shop=e-cigarette")).toEqual({ key: "shop", value: "e-cigarette" });
    expect(() => parseCategory("restaurant")).toThrow();
  });

  it("prints the table as CSV, a dropped category without a key", () => {
    expect(categoriesCsv({ pizza_restaurant: "amenity=restaurant;pizza", hospital: null })).toBe(
      "category,key,value,detail\npizza_restaurant,amenity,restaurant,pizza\nhospital,,,\n",
    );
  });
});

describe("osmPlace", () => {
  it("is a point with the names", () => {
    expect(
      osmPlace({
        geometry: { type: "Point", coordinates: [6.95, 50.94] },
        properties: { name: " Zahnarzt Dr. Mehring ", brand: "", amenity: "dentist" },
      }),
    ).toEqual({ lon: 6.95, lat: 50.94, name: "Zahnarzt Dr. Mehring" });
    expect(
      osmPlace({
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [7, 50],
              [7.002, 50],
              [7.002, 50.002],
              [7, 50.002],
              [7, 50],
            ],
          ],
        },
        properties: { brand: "Lidl", "brand:wikidata": "Q151954" },
      }),
    ).toEqual({ lon: 7.001, lat: 50.001, brand: "Lidl", brand_wikidata: "Q151954" });
  });

  it("needs a name or brand and a point", () => {
    expect(
      osmPlace({ geometry: { type: "Point", coordinates: [7, 50] }, properties: { shop: "x" } }),
    ).toBeUndefined();
    expect(osmPlace({ geometry: null, properties: { name: "A" } })).toBeUndefined();
  });

  it("takes a closed shop's old name", () => {
    const at = { type: "Point", coordinates: [7, 50] };
    expect(
      osmPlace({ geometry: at, properties: { "disused:shop": "bakery", "disused:name": "Back" } }),
    ).toMatchObject({ name: "Back" });
    expect(osmPlace({ geometry: at, properties: { old_name: "Alt", name: "Neu" } })?.name).toBe(
      "Neu",
    );
  });
});
