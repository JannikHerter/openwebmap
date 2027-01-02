import { describe, expect, it } from "vitest";
import { parseQuery } from "./intent.ts";
import { PLACE_KINDS, placeKinds } from "./kindTable.ts";

const asks = (query: string, lang: string) =>
  parseQuery(query, placeKinds(PLACE_KINDS, lang).words).intent?.categories[0];

// the Android app has the same tests: PlaceKindsTest
describe("the kinds of place in the app's language", () => {
  it("shows a kind's name in the app's language, its words count in every language", () => {
    const { kinds } = placeKinds(PLACE_KINDS, "de");
    expect(kinds.get("leisure=playground")).toEqual({
      id: "leisure=playground",
      name: "Spielplatz",
      osmTags: ["leisure:playground", "leisure:indoor_play"],
      ranked: false,
    });
    expect(asks("lekplats", "de")).toBe("leisure=playground");
    expect(asks("lekplats", "tr")).toBe("leisure=playground");
  });

  it("takes a town's name or a short word for a kind only in the app's own language", () => {
    expect(asks("Strand", "de")).toBe("natural=beach");
    expect(asks("Strand", "en")).toBeUndefined();
    expect(asks("tøj", "da")).toBe("shop=clothes");
    expect(asks("tøj", "en")).toBeUndefined();
    // begun: "Zahnarzt", but no "reservedele" for the chain
    expect(asks("Zahnar", "de")).toBe("amenity=dentist");
    expect(asks("Reserved", "de")).toBeUndefined();
  });

  it("puts the app's language first where a word means two things", () => {
    expect(asks("market", "en")).toBe("amenity=marketplace");
    expect(asks("market", "tr")).toBe("supermarket");
  });

  it("finds parks for Dutch 'parken' and parking for German 'parken'", () => {
    const { words } = placeKinds(PLACE_KINDS, "nl");
    expect(parseQuery("parken in Utrecht", words).intent).toMatchObject({
      categories: ["leisure=park"],
      location: "Utrecht",
    });
    expect(parseQuery("parken bij mij in de buurt", words).intent).toMatchObject({
      categories: ["leisure=park"],
      nearMe: true,
    });
    expect(parseQuery("De Parken", words)).toEqual({ searchText: "De Parken" });
    expect(asks("parkeren", "nl")).toBe("parking");
    expect(asks("parken", "de")).toBe("parking");
    expect(asks("wo parken", "de")).toBe("parking");
    expect(asks("parken", "en")).toBe("parking");
  });

  it("keeps the categories' own words as they are", () => {
    expect(asks("Drogerie", "de")).toBe("pharmacy");
    expect(asks("ijssalon", "nl")).toBe("cafe");
  });
});
