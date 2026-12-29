import { REGION_BOX } from "@openwebmap/shared/region";
import { describe, expect, it } from "vitest";
import type { LngLat } from "./geo.ts";
import { germanStateCode, inCountries, loadCountryAt, unservedCountry } from "./region.ts";

describe("unservedCountry", () => {
  it("names the first stop's country without our roads, once the borders are loaded", async () => {
    const lookup = await loadCountryAt();
    const berlin: LngLat = [13.4, 52.52];
    const kyiv: LngLat = [30.52, 50.45];
    expect(unservedCountry([berlin, kyiv], lookup)).toBe("ua");
    expect(unservedCountry([berlin, [4, 56]], lookup)).toBeUndefined(); // the North Sea
    expect(unservedCountry([kyiv], undefined)).toBeUndefined();
  });
});

describe("germanStateCode", () => {
  it("reads state names in the languages the search answers in", () => {
    expect(germanStateCode("Nordrhein-Westfalen")).toBe("DE-NW");
    expect(germanStateCode("North Rhine-Westphalia")).toBe("DE-NW");
    expect(germanStateCode("Beieren")).toBe("DE-BY");
    for (const saxony of ["Saxe", "Sajonia", "Sassonia", "Saksonia", "Saxónia", "Sasko"])
      expect(germanStateCode(saxony)).toBe("DE-SN");
    expect(germanStateCode("Noord-Holland")).toBeUndefined();
  });
});

describe("inCountries", () => {
  // a box: also Strasbourg, Prague and Ljubljana; enough to tell the region from far away
  it("includes Austria and Switzerland and stops at the configured edges", () => {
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
    expect(inCountries([-16.25, 28.47])).toBe(true); // Santa Cruz de Tenerife
    expect(inCountries([-20, 33])).toBe(false); // the sea between Madeira and the Azores
    expect(inCountries([east, south - 0.1])).toBe(false);
  });
});
