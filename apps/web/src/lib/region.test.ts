import { describe, expect, it } from "vitest";
import { countryAt, germanStateCode } from "./region.ts";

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
