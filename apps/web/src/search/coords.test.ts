import { describe, expect, it } from "vitest";
import { parseCoordinates } from "./coords.ts";

describe("parseCoordinates", () => {
  it("reads decimal coordinates, latitude first", () => {
    expect(parseCoordinates("52.5163, 13.3777")).toEqual([13.3777, 52.5163]);
    // copied from another app without a space after the comma
    expect(parseCoordinates("52.5163,13.3777")).toEqual([13.3777, 52.5163]);
    expect(parseCoordinates("-33.8568,151.2153")).toEqual([151.2153, -33.8568]);
    expect(parseCoordinates("52,5163 13,3777")).toEqual([13.3777, 52.5163]);
    expect(parseCoordinates(" -33.86;151.21 ")).toEqual([151.21, -33.86]);
  });
  it("reads degrees, minutes and seconds", () => {
    const p = parseCoordinates(`52°30'59"N 13°22'40"E`);
    expect(p?.[0]).toBeCloseTo(13.3778, 3);
    expect(p?.[1]).toBeCloseTo(52.5164, 3);
  });
  it("leaves other searches alone", () => {
    expect(parseCoordinates("Hauptstraße 12")).toBeUndefined();
    expect(parseCoordinates("12 34")).toBeUndefined();
    expect(parseCoordinates("95.0, 13.0")).toBeUndefined();
  });
});

describe("degrees and decimal minutes", () => {
  it("reads hemisphere-first coordinates", async () => {
    const { parseCoordinates } = await import("./coords.ts");
    const [lon, lat] = parseCoordinates("N 50° 56.4 E 6° 57.5") ?? [0, 0];
    expect(lat).toBeCloseTo(50.94, 3);
    expect(lon).toBeCloseTo(6.9583, 3);
    expect(parseCoordinates("N50 56.400 E006 57.500")).toBeDefined();
    expect(parseCoordinates("N 50 Straße")).toBeUndefined();
  });
});
