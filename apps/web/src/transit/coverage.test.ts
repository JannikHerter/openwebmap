import { countryAt } from "@openwebmap/shared/countries";
import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import * as coverage from "./coverage.ts";

const partialTransitCoverage = (points: LngLat[]) =>
  coverage.partialTransitCoverage(points, countryAt);
const outsideTransitCoverage = (points: LngLat[]) =>
  coverage.outsideTransitCoverage(points, countryAt);

describe("outsideTransitCoverage", () => {
  it("knows Belgian cities and their neighbours", () => {
    for (const p of [
      [4.3517, 50.8503], // Brussels
      [4.4025, 51.2194], // Antwerp
      [5.5797, 50.6326], // Liège
      [2.9186, 51.2154], // Ostend
      [5.8167, 49.6833], // Arlon
      [6.0839, 50.7753], // Aachen
      [5.6913, 50.8514], // Maastricht
      [6.1296, 49.6116], // Luxembourg
      [4.7762, 51.5719], // Breda
      [8.5417, 47.3769], // Zürich
      [9.5215, 47.141], // Vaduz
      [9.6842, 47.5459], // Lindau
      [12.9, 47.72], // Freilassing (next to Salzburg)
    ] as const)
      expect(outsideTransitCoverage([[p[0], p[1]]])).toBeUndefined();
    expect(outsideTransitCoverage([[32.8597, 39.9334]])).toBe("tr"); // Ankara: no feed with a usable licence
    expect(outsideTransitCoverage([[4, 56]])).toBeUndefined(); // the North Sea
  });

  it("knows where only some timetables are there", () => {
    const prague: LngLat = [14.4353, 50.083];
    const dresden: LngLat = [13.732, 51.0405];
    expect(outsideTransitCoverage([prague])).toBeUndefined();
    expect(partialTransitCoverage([dresden, prague])?.country).toBe("cz");
    expect(partialTransitCoverage([dresden])).toBeUndefined();
    const paris: LngLat = [2.3522, 48.8566];
    expect(outsideTransitCoverage([paris])).toBeUndefined();
    expect(partialTransitCoverage([paris])?.country).toBe("fr");
    const kosice: LngLat = [21.2611, 48.7164];
    const reykjavik: LngLat = [-21.9426, 64.1466];
    expect(partialTransitCoverage([kosice])).toEqual({ country: "sk", gap: "noCities" }); // national rail, local transport in Bratislava and Prešov
    const cluj: LngLat = [23.5899, 46.7712];
    expect(outsideTransitCoverage([cluj])).toBeUndefined();
    expect(partialTransitCoverage([cluj])).toEqual({ country: "ro", gap: "noCities" }); // all trains, no city's buses
    const ljubljana: LngLat = [14.5058, 46.0569];
    expect(partialTransitCoverage([ljubljana])?.country).toBe("si"); // not the city's own buses
    expect(outsideTransitCoverage([reykjavik])).toBeUndefined();
    expect(partialTransitCoverage([reykjavik])?.country).toBe("is"); // Strætó's buses only
    expect(partialTransitCoverage([[15.98, 45.81]])).toEqual({ country: "hr", gap: "noCities" });
    const sofia: LngLat = [23.3219, 42.6977];
    expect(outsideTransitCoverage([sofia])).toBeUndefined();
    expect(partialTransitCoverage([sofia])).toEqual({ country: "bg", gap: "noTrains" });
    const budapest: LngLat = [19.0402, 47.4979];
    expect(outsideTransitCoverage([budapest])).toBeUndefined();
    expect(partialTransitCoverage([budapest])).toEqual({ country: "hu", gap: "noTrains" });
    expect(outsideTransitCoverage([[22.9446, 40.6401]])).toBe("gr"); // Thessaloniki: its file is off
    const wholeCountry: LngLat[] = [
      [24.9414, 60.1713], // Helsinki
      [10.7523, 59.9109], // Oslo
      [18.0581, 59.3301], // Stockholm
      [-6.2471, 53.3532], // Dublin
      [12.5683, 55.6761], // Copenhagen
      [25.2797, 54.6872], // Vilnius
      [24.7454, 59.4372], // Tallinn
      [33.3823, 35.1656], // Nicosia (Cyprus has no trains)
      [7.4197, 43.7389], // Monaco (its buses, and the French trains that call there)
    ];
    expect(outsideTransitCoverage(wholeCountry)).toBeUndefined();
    expect(partialTransitCoverage(wholeCountry)).toBeUndefined();
  });

  it("knows what is missing, and puts missing trains first", () => {
    const madrid: LngLat = [-3.7038, 40.4168];
    const lisbon: LngLat = [-9.1393, 38.7223];
    const milan: LngLat = [9.19, 45.4642];
    const krakow: LngLat = [19.945, 50.0647];
    const paris: LngLat = [2.3522, 48.8566];
    for (const p of [madrid, lisbon, milan, krakow]) {
      expect(outsideTransitCoverage([p])).toBeUndefined();
    }
    expect(partialTransitCoverage([madrid])).toEqual({ country: "es", gap: "noCities" });
    expect(partialTransitCoverage([krakow])).toEqual({
      country: "pl",
      gap: "noTrainsOrWarsawMetro",
    });
    expect(partialTransitCoverage([paris, milan])).toEqual({
      country: "it",
      gap: "noTrainsOrMetros",
    });
    // (Fertagus only, not CP)
    expect(partialTransitCoverage([madrid, lisbon])).toEqual({
      country: "pt",
      gap: "noTrainsOrMetros",
    });
    expect(partialTransitCoverage([paris, madrid])).toEqual({ country: "fr", gap: "some" });
  });

  it("says for the United Kingdom that its trains are missing", () => {
    const gap = { country: "gb", gap: "noTrainsOrNorthernIreland" };
    for (const p of [
      [-0.1276, 51.5072], // London
      [-3.1883, 55.9533], // Edinburgh
      [-3.1791, 51.4816], // Cardiff
      [-5.9301, 54.5973], // Belfast
    ] as const) {
      expect(outsideTransitCoverage([[p[0], p[1]]])).toBeUndefined();
      expect(partialTransitCoverage([[p[0], p[1]]])).toEqual(gap);
    }
    // Dublin to Belfast, and before a country with only some timetables
    expect(
      partialTransitCoverage([
        [-6.2471, 53.3532],
        [-5.9301, 54.5973],
      ]),
    ).toEqual(gap);
    expect(
      partialTransitCoverage([
        [2.3522, 48.8566],
        [-0.1276, 51.5072],
      ]),
    ).toEqual(gap);
  });

  it("knows Austrian cities", () => {
    for (const p of [
      [16.3725, 48.2083], // Wien
      [13.055, 47.8095], // Salzburg
      [11.3933, 47.2692], // Innsbruck
      [9.7471, 47.5031], // Bregenz
      [15.4395, 47.0707], // Graz
    ] as const) {
      // ÖBB and Wiener Linien
      expect(partialTransitCoverage([[p[0], p[1]]])?.country).toBe("at");
      expect(outsideTransitCoverage([[p[0], p[1]]])).toBeUndefined();
    }
    // a trip from München to Salzburg: the Austrian end counts
    expect(
      partialTransitCoverage([
        [11.5583, 48.1402],
        [13.055, 47.8095],
      ])?.country,
    ).toBe("at");
  });
});
