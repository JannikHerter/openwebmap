import { describe, expect, it } from "vitest";
import { parseCoordinates } from "./coords.ts";

describe("parseCoordinates", () => {
  it("reads decimal coordinates, latitude first", () => {
    expect(parseCoordinates("52.5163, 13.3777")).toEqual([13.3777, 52.5163]);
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
