import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { expect, it } from "vitest";
import { countryAt, countryBox, countryRings, KNOWN_COUNTRIES } from "./countries.ts";
import type { Position } from "./index.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");

it("knows the country of capitals and of towns at borders all over Europe", () => {
  // also read by the Android port's CountriesTest
  const towns = read("fixtures/towns.tsv").trim().split("\n");
  const wrong = towns.filter((line) => {
    const [lon, lat, country] = line.split("\t");
    return countryAt([Number(lon), Number(lat)]) !== country;
  });
  expect(wrong).toEqual([]);
  // every country has a town in the list
  expect(new Set(towns.map((line) => line.split("\t")[2]))).toEqual(KNOWN_COUNTRIES);
});

it("says nothing outside the countries it knows, instead of guessing one", () => {
  for (const [lon, lat, name] of [
    [4, 56, "North Sea"],
    [5, 40, "Mediterranean"],
    [37.62, 55.75, "Moscow"],
    [20.51, 54.71, "Kaliningrad"],
    [-7.62, 33.59, "Casablanca"],
    [-17.44, 14.69, "Dakar"],
    [-74, 40.7, "New York"],
  ] as const)
    expect([name, countryAt([lon, lat])]).toEqual([name, undefined]);
});

it("knows the box around a country", () => {
  const [w = 0, s = 0, e = 0, n = 0] = countryBox("nl") ?? [];
  // from the North Sea to Bad Nieuweschans, from Vaals to the Wadden islands
  expect(w).toBeLessThan(3.36);
  expect(s).toBeCloseTo(50.75, 1);
  expect(e).toBeCloseTo(7.2, 1);
  expect(n).toBeGreaterThan(53.5);
  expect(n).toBeLessThan(56);
  expect(countryBox("us")).toBeUndefined();
});

it("knows exclaves and holes", () => {
  expect(countryAt([4.93, 51.44])).toBe("be"); // Baarle-Hertog
  expect(countryAt([8.971, 45.969])).toBe("it"); // Campione d'Italia
  expect(countryAt([8.69, 47.7])).toBe("de"); // Büsingen
  expect(countryAt([1.98, 42.465])).toBe("es"); // Llívia
});

it("counts the territorial waters", () => {
  expect(countryAt([7.89, 54.18])).toBe("de"); // Helgoland
  expect(countryAt([11.35, 57.7])).toBe("se"); // the ferry off Göteborg
});

it("stays small: the web app loads it with the first public transport plan", () => {
  // over it: a larger tolerance in scripts/data/country-borders.ts
  expect(brotliCompressSync(read("./borders.ts")).length).toBeLessThan(45_000);
});

it("gives a country's borders as closed rings with its towns inside", () => {
  for (const code of KNOWN_COUNTRIES) {
    const rings = countryRings(code);
    expect(rings.length, code).toBeGreaterThan(0);
    for (const ring of rings) expect(ring.at(-1), code).toEqual(ring[0]);
  }
  const inside = ([x, y]: readonly [number, number], rings: Position[][]) =>
    rings.reduce((odd, ring) => {
      const crossed = ring.filter(([bx, by], i) => {
        const [ax, ay] = ring[i - 1] ?? [bx, by];
        return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax;
      });
      return crossed.length % 2 ? !odd : odd;
    }, false);
  expect(inside([4.35, 50.85], countryRings("be"))).toBe(true);
  expect(inside([5.12, 52.09], countryRings("be"))).toBe(false);
  expect(countryRings("??")).toEqual([]);
});
