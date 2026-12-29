import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { POI_KINDS } from "../../apps/web/src/map/basemap/pois.ts";
import { CATEGORIES, categoriesCsv, parseCategory, SEARCH_ONLY } from "./overture-categories.ts";
import { NAME_KEYS, osmPlace } from "./overture-osm.ts";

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
    expect(
      categoriesCsv(
        {
          pizza_restaurant: "amenity=restaurant;pizza",
          hospital: null,
          manufacturer: "office=company",
        },
        new Set(["manufacturer"]),
      ),
    ).toBe(
      "category,key,value,detail,search_only\npizza_restaurant,amenity,restaurant,pizza,false\n" +
        "hospital,,,,false\nmanufacturer,office,company,,true\n",
    );
  });

  it("lists only mapped categories as search-only", () => {
    for (const category of SEARCH_ONLY) {
      expect(CATEGORIES[category], category).toEqual(expect.any(String));
    }
  });
});

describe("osmPlace", () => {
  it("is a point with the names", () => {
    expect(
      osmPlace({
        geometry: { type: "Point", coordinates: [6.95, 50.94] },
        properties: { name: " Zahnarzt Dr. Mehring ", brand: "", amenity: "dentist" },
      }),
    ).toEqual({
      lon: 6.95,
      lat: 50.94,
      name: "Zahnarzt Dr. Mehring",
      names: ["Zahnarzt Dr. Mehring"],
    });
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
    ).toMatchObject({ name: "Back", aliases: ["Back"] });
  });

  it("goes by all its names, each once, a list split", () => {
    const at = { type: "Point", coordinates: [7, 50] };
    expect(
      osmPlace({
        geometry: at,
        properties: {
          old_name: "Alt; Älter",
          name: "Neu",
          short_name: "Neu",
          alt_name: " ",
          official_name: "Neu GmbH",
          name_1: "not a name key",
        },
      }),
    ).toEqual({
      lon: 7,
      lat: 50,
      name: "Neu",
      names: ["Neu"],
      aliases: ["Neu GmbH", "Alt", "Älter"],
    });
    // (its name whole: the words of each place a list names)
    expect(osmPlace({ geometry: at, properties: { name: "Dr. A;Dr. B" } })).toMatchObject({
      name: "Dr. A;Dr. B",
      names: ["Dr. A", "Dr. B"],
    });
    expect(osmPlace({ geometry: at, properties: { alt_name: "Anders" } })).toEqual({
      lon: 7,
      lat: 50,
      aliases: ["Anders"],
    });
  });

  it("keeps the build's name filter in step with its name keys", () => {
    const script = readFileSync(resolve(import.meta.dirname, "build-overture.sh"), "utf8");
    const filter = /tags-filter pois\.osm\.pbf ([^-]*)-o/.exec(script)?.[1] ?? "";
    const keys = [...filter.matchAll(/nwr\/(\S+)/g)].map((m) => m[1]);
    expect(keys.sort()).toEqual([...NAME_KEYS, "brand"].sort());
  });
});
