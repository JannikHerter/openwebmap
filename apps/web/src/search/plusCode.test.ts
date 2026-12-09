import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decode,
  encode,
  encodeIntegers,
  findPlusCode,
  isFull,
  isShort,
  isValid,
  locationToIntegers,
  plusCodeOf,
  plusCodeSpot,
  recoverNearest,
  shorten,
} from "./plusCode.ts";

/** The reference implementation's test data (fixtures/plus-codes/README.md). */
function rows(name: string): string[][] {
  return readFileSync(new URL(`./fixtures/plus-codes/${name}`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => l.split(","));
}

describe("plus codes against the reference test data", () => {
  it("tells valid, short and full codes", () => {
    const tests = rows("validityTests.csv");
    expect(tests.length).toBeGreaterThan(20);
    for (const [code = "", valid, short, full] of tests) {
      expect([code, isValid(code), isShort(code), isFull(code)]).toEqual([
        code,
        valid === "true",
        short === "true",
        full === "true",
      ]);
    }
  });

  // all of them, where the reference implementation allows 5 % off by floating point
  it("encodes", () => {
    const tests = rows("encoding.csv");
    expect(tests.length).toBeGreaterThan(250);
    for (const [lat, lng, latInt, lngInt, length, expected] of tests) {
      const at = [lat, lng, length];
      expect([...at, locationToIntegers(Number(lat), Number(lng))]).toEqual([
        ...at,
        [Number(latInt), Number(lngInt)],
      ]);
      expect([...at, encodeIntegers(Number(latInt), Number(lngInt), Number(length))]).toEqual([
        ...at,
        expected,
      ]);
      expect([...at, encode(Number(lat), Number(lng), Number(length))]).toEqual([...at, expected]);
    }
  });

  it("decodes", () => {
    const tests = rows("decoding.csv");
    expect(tests.length).toBeGreaterThan(350);
    for (const [code = "", length, south, west, north, east] of tests) {
      const a = decode(code);
      expect(a.length, code).toBe(Number(length));
      expect(a.south, code).toBeCloseTo(Number(south), 10);
      expect(a.west, code).toBeCloseTo(Number(west), 10);
      expect(a.north, code).toBeCloseTo(Number(north), 10);
      expect(a.east, code).toBeCloseTo(Number(east), 10);
    }
  });

  it("shortens and recovers", () => {
    const tests = rows("shortCodeTests.csv");
    expect(tests.length).toBeGreaterThan(15);
    for (const [full = "", lat, lng, short = "", kind] of tests) {
      if (kind === "B" || kind === "S")
        expect([full, lat, lng, shorten(full, Number(lat), Number(lng))]).toEqual([
          full,
          lat,
          lng,
          short,
        ]);
      if (kind === "B" || kind === "R")
        expect([short, lat, lng, recoverNearest(short, Number(lat), Number(lng))]).toEqual([
          short,
          lat,
          lng,
          full,
        ]);
    }
  });
});

describe("findPlusCode", () => {
  it("finds full codes, with or without digits after the +", () => {
    expect(findPlusCode("9F4MG9WG+")).toEqual({ code: "9F4MG9WG+", full: true });
    expect(findPlusCode(" 9f4mg9wg+3v ")).toEqual({ code: "9F4MG9WG+3V", full: true });
    // a town after a full code changes nothing
    expect(findPlusCode("9F4MG9WG+3V Berlin")).toEqual({ code: "9F4MG9WG+3V", full: true });
  });
  it("finds short codes and the town they are near", () => {
    expect(findPlusCode("9V5P+X3 Amsterdam")).toEqual({
      code: "9V5P+X3",
      full: false,
      near: "Amsterdam",
    });
    expect(findPlusCode("9V5P+X3, Amsterdam, Netherlands")).toMatchObject({
      near: "Amsterdam, Netherlands",
    });
    expect(findPlusCode("Berlin, F9VQ+93")).toMatchObject({ code: "F9VQ+93", near: "Berlin" });
    expect(findPlusCode("F9VQ+93")).toEqual({ code: "F9VQ+93", full: false, near: "" });
    // one letter while typing is no town yet
    expect(findPlusCode("9V5P+X3 A")).toMatchObject({ near: "" });
  });
  it("reads codes in sentences and brackets", () => {
    expect(findPlusCode("Meet at 9F4MG98H+G3.")).toEqual({ code: "9F4MG98H+G3", full: true });
    expect(findPlusCode("Entrance: 9F4MG98H+G3!")).toMatchObject({ code: "9F4MG98H+G3" });
    expect(findPlusCode("(F9VQ+93)")).toEqual({ code: "F9VQ+93", full: false, near: "" });
    expect(findPlusCode("Berlin (F9VQ+93)")).toMatchObject({ near: "Berlin" });
    expect(findPlusCode('"F9VQ+93 Berlin".')).toMatchObject({ near: "Berlin" });
    expect(findPlusCode("F9VQ+93\u00a0Berlin")).toMatchObject({ near: "Berlin" });
    expect(findPlusCode("„9F4MG98H+G3“")).toMatchObject({ code: "9F4MG98H+G3" });
    expect(findPlusCode("«F9VQ+93» Neustadt (Weinstraße)")).toMatchObject({
      near: "Neustadt (Weinstraße)",
    });
  });
  it("leaves other searches alone", () => {
    for (const text of [
      "Hauptstraße 12",
      "22+33",
      "+49 30 123456",
      "C++",
      "9V5P+X",
      "9V5P+X3X3+2",
      "Rijksmuseum",
      "52.5163, 13.3777",
      "AB12+CD",
    ])
      expect(findPlusCode(text), text).toBeUndefined();
  });
});

describe("plusCodeSpot and plusCodeOf", () => {
  it("puts a full code at the middle of its cell", () => {
    // 8 digits: a cell of 0.0025°
    const [lng = 0, lat = 0] = plusCodeSpot("9F4MG9WG+") ?? [];
    expect(lat).toBeCloseTo(52.54625, 6);
    expect(lng).toBeCloseTo(13.37625, 6);
  });
  it("recovers a short code from a spot nearby", () => {
    // the Rijksmuseum (52.3600, 4.8852), from the middle of Amsterdam (Dam)
    const [lng = 0, lat = 0] = plusCodeSpot("9V5P+X3", [4.8932, 52.3731]) ?? [];
    expect(lat).toBeCloseTo(52.36, 3);
    expect(lng).toBeCloseTo(4.8852, 3);
    // Curry 36 (52.4935, 13.3878), from the middle of Berlin
    const [lng2 = 0, lat2 = 0] = plusCodeSpot("F9VQ+93", [13.405, 52.52]) ?? [];
    expect(lat2).toBeCloseTo(52.4935, 3);
    expect(lng2).toBeCloseTo(13.3878, 3);
    expect(plusCodeSpot("9V5P+X3")).toBeUndefined();
  });
  it("names a place's code with 10 digits", () => {
    // the Brandenburg Gate
    expect(plusCodeOf([13.3777, 52.5163])).toBe("9F4MG98H+G3");
    // the Rijksmuseum: Google Maps shows it as "9V5P+X3 Amsterdam", a cell further south
    expect(plusCodeOf([4.8852, 52.36])).toBe("9F469V6P+23");
    expect(shorten("9F469V5P+X3", 52.45, 4.8)).toBe("9V5P+X3");
  });
});
