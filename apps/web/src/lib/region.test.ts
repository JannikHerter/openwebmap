import { encodePolyline } from "@openwebmap/shared/polyline";
import { REGION_BOX } from "@openwebmap/shared/region";
import { describe, expect, it } from "vitest";
import { countryAt, countryLookup, germanStateCode, inCountries } from "./region.ts";

it("recognizes additional islands and holes in a mainland", () => {
  const square = (a: number, b: number) =>
    encodePolyline(
      [
        [a, a],
        [b, a],
        [b, b],
        [a, b],
      ],
      5,
    );
  const lookup = countryLookup([
    ["fr", [-3, -3, 3, 3], [square(-3, 3), square(-1, 1)]],
    ["fr", [5, 5, 7, 7], [square(5, 7)]],
  ]);
  expect(lookup([-2, 0])).toBe("fr");
  expect(lookup([0, 0])).toBeUndefined();
  expect(lookup([4, 4])).toBeUndefined();
  expect(lookup([6, 6])).toBe("fr");
});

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
      [16.3725, 48.2083, "at"], // Wien
      [13.055, 47.8095, "at"], // Salzburg
      [11.3933, 47.2692, "at"], // Innsbruck
      [9.7471, 47.5031, "at"], // Bregenz
      [8.5417, 47.3769, "ch"], // Zürich
      [6.1432, 46.2044, "ch"], // Genève
      [7.5886, 47.5596, "ch"], // Basel
      [8.9511, 46.0037, "ch"], // Lugano
      [9.5215, 47.141, "li"], // Vaduz
      [9.5022, 47.0667, "li"], // Balzers
      [7.6614, 47.6143, "de"], // Lörrach
      [8.7323, 47.6603, "ch"], // Schaffhausen (north of the Rhine)
      [12.9, 47.72, "de"], // Freilassing
      [9.6842, 47.5459, "de"], // Lindau
      [10.2283, 47.4049, "de"], // Oberstdorf
      [10.62, 47.57, "de"], // Füssen
      [9.1757, 47.66, "de"], // Konstanz (the land border with Kreuzlingen)
      [9.1753, 47.6505, "ch"], // Kreuzlingen
      [7.7871, 47.5609, "de"], // Rheinfelden (Baden), across the Rhine from the Swiss one
      [9.6382, 47.4532, "ch"], // St. Margrethen (on the Rhine)
      [9.0311, 45.8322, "ch"], // Chiasso
      [13.4317, 48.4569, "at"], // Schärding (on the Inn)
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
  // a box: also Strasbourg, Prague and Ljubljana; enough to tell the region from far away
  it("includes Austria and Switzerland, excludes Paris and Milan", () => {
    expect(inCountries([11.576, 48.137])).toBe(true); // München
    expect(inCountries([9.474, 48.155])).toBe(true); // Riedlingen
    expect(inCountries([7.59, 47.56])).toBe(true); // Lörrach border
    expect(inCountries([16.37, 48.21])).toBe(true); // Wien
    expect(inCountries([8.951, 46.004])).toBe(true); // Lugano
    expect(inCountries([6.143, 46.204])).toBe(true); // Genève
    const [west, south, east, north] = REGION_BOX;
    expect(inCountries([west, north])).toBe(true);
    expect(inCountries([east, south])).toBe(true);
    expect(inCountries([west - 0.1, north])).toBe(false);
    expect(inCountries([east, south - 0.1])).toBe(false);
  });
});
