import { describe, expect, it } from "vitest";
import { countryAt, germanStateCode, inCountries } from "./region.ts";

describe("countryAt", () => {
  it("knows the cities of the region", () => {
    const cities: Array<[number, number, string]> = [
      [4.9041, 52.3676, "nl"], // Amsterdam
      [6.5665, 53.2194, "nl"], // Groningen
      [5.6913, 50.8514, "nl"], // Maastricht
      [6.8937, 52.2215, "nl"], // Enschede
      [3.6105, 51.4988, "nl"], // Middelburg
      [4.3517, 50.8503, "be"], // Brussels
      [5.5797, 50.6326, "be"], // Liège
      [6.1296, 49.6116, "lu"], // Luxembourg
      [6.0839, 50.7753, "de"], // Aachen
      [7.0379, 52.2136, "de"], // Gronau
      [6.6441, 49.7499, "de"], // Trier
      [13.405, 52.52, "de"], // Berlin
    ];
    for (const [lon, lat, country] of cities)
      expect([lon, lat, countryAt([lon, lat])]).toEqual([lon, lat, country]);
  });
});

describe("germanStateCode", () => {
  it("reads state names in German, English and Dutch", () => {
    expect(germanStateCode("Nordrhein-Westfalen")).toBe("DE-NW");
    expect(germanStateCode("North Rhine-Westphalia")).toBe("DE-NW");
    expect(germanStateCode("Beieren")).toBe("DE-BY");
    expect(germanStateCode("Noord-Holland")).toBeUndefined();
  });
});

describe("inCountries", () => {
  // a box: also Zürich, Strasbourg, Salzburg and Prague; enough to tell the region from far away
  it("includes the south of Germany, excludes Paris and Vienna", () => {
    expect(inCountries([11.576, 48.137])).toBe(true); // München
    expect(inCountries([9.474, 48.155])).toBe(true); // Riedlingen
    expect(inCountries([7.59, 47.56])).toBe(true); // Lörrach border
    expect(inCountries([2.35, 48.86])).toBe(false);
    expect(inCountries([16.37, 48.21])).toBe(false);
  });
});
