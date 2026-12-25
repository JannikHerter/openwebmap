import type { ParkingSite, ParkingTypical } from "@openwebmap/shared";
import { describe, expect, it, test } from "vitest";
import {
  assignSites,
  freeLabel,
  hourRange,
  maxHeight,
  nowVsUsual,
  osmHeight,
  percentTaken,
  sameCarPark,
  sharesName,
} from "./parking.ts";

const site = (id: string, lngLat: [number, number], free?: number) => ({
  id,
  name: id,
  lngLat,
  source: "rdw" as const,
  ...(free !== undefined ? { free, capacity: 300 } : {}),
});

describe("parking", () => {
  it("matches an OSM car park to the nearest feed site, within reach", () => {
    const sites = [site("a", [6.57, 53.219]), site("b", [6.571, 53.2192])];
    const at = (lngLat: [number, number]) => assignSites([{ id: "x", lngLat }], sites).get("x");
    expect(at([6.5711, 53.2192])?.id).toBe("b");
    expect(at([6.6, 53.3])).toBeUndefined();
  });
  it("says full when the operator does, even if it counts spaces", () => {
    expect(freeLabel({ ...site("a", [0, 0], 12), full: true })).toEqual({ free: 0, total: 300 });
    expect(freeLabel(site("a", [0, 0]))).toBeUndefined();
  });
});

describe("assignSites", () => {
  it("gives each car park its own count in a cluster", async () => {
    const site = (id: string, name: string, lon: number, free: number) => ({
      id,
      name,
      lngLat: [lon, 52.09] as [number, number],
      free,
      source: "rdw" as const,
    });
    const sites = [
      site("p2", "P2 Hoog Catharijne", 5.1101, 279),
      site("p3", "P3 Radboud", 5.1105, 285),
      site("p4", "P4 Stationsstraat", 5.1109, 212),
    ];
    const parks = [
      { id: "osm2", name: "Hoog Catharijne P2", lngLat: [5.1104, 52.09] as [number, number] },
      { id: "osm3", name: "Hoog Catharijne P3", lngLat: [5.1108, 52.09] as [number, number] },
    ];
    const out = assignSites(parks, sites);
    expect(out.get("osm2")?.free).toBe(279);
    expect(out.get("osm3")?.free).toBe(285);
  });
});

describe("sameCarPark", () => {
  it("matches names with and without the P-number, and equal P-numbers", () => {
    expect(sameCarPark("Schwabentor", "Schwabentor (P16)")).toBe(true);
    expect(sameCarPark("Bahnhofsgarage", "Bahnhofsgarage (P1)")).toBe(true);
    expect(sameCarPark("Parkhaus P5", "Konzerthaus P 5")).toBe(true);
    expect(sameCarPark("Parkhaus P5", "Parkhaus P6")).toBe(false);
    expect(sameCarPark("Rotteckring", "Schwabentor")).toBe(false);
  });
});

describe("usual occupancy", () => {
  // Saturday 2026-12-05 14:10 in Berlin
  const SAT_14 = Date.UTC(2026, 11, 5, 13, 10);
  const week = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => null)) as Array<
    Array<number | null>
  >;
  (week[5] as Array<number | null>)[14] = 60;
  (week[0] as Array<number | null>)[7] = 20;
  (week[3] as Array<number | null>)[22] = 10;
  const typical: ParkingTypical = { id: "a", week, since: "2026-11-20" };

  it("compares the live count with the usual for this hour", () => {
    // 300 spaces, 30 free: 90 % taken against a usual 60 %
    expect(nowVsUsual(site("a", [0, 0], 30), typical, "Europe/Berlin", SAT_14)).toEqual({
      now: 90,
      usual: 60,
      verdict: "fuller",
    });
    expect(nowVsUsual(site("a", [0, 0], 120), typical, "Europe/Berlin", SAT_14)?.verdict).toBe(
      "usual",
    );
    expect(nowVsUsual(site("a", [0, 0], 270), typical, "Europe/Berlin", SAT_14)?.verdict).toBe(
      "emptier",
    );
    // an hour without a usual value, or no live count: no verdict
    expect(
      nowVsUsual(site("a", [0, 0], 30), typical, "Europe/Berlin", SAT_14 + 3600_000),
    ).toBeUndefined();
    expect(nowVsUsual(site("a", [0, 0]), typical, "Europe/Berlin", SAT_14)).toBeUndefined();
  });

  it("reads closed and full car parks", () => {
    expect(percentTaken({ ...site("a", [0, 0], 30), open: false })).toBeUndefined();
    expect(percentTaken({ ...site("a", [0, 0], 30), full: true })).toBe(100);
  });

  it("uses one hour axis for the whole week", () => {
    expect(hourRange(typical)).toEqual([7, 22]);
    expect(hourRange({ ...typical, week: week.map((d) => d.map(() => null)) })).toBeUndefined();
  });
});

test("a height in OpenStreetMap counts in metres or feet, words and mistakes don't", () => {
  for (const [value, m] of [
    ["2.1", 2.1],
    ["2", 2],
    ["2,05 m", 2.05],
    ["1.9m", 1.9],
    ["6'6\"", 1.98],
    ["7'", 2.13],
    ["default", undefined],
    ["below_default", undefined],
    ["none", undefined],
    ["1.9;2.6", undefined],
    ["210", undefined],
    ["0", undefined],
    ["", undefined],
    [undefined, undefined],
  ] as const)
    expect(osmHeight(value), value).toBe(m);
});

test("the lower height counts, with its source", () => {
  const site: ParkingSite = {
    id: "rdw:1",
    name: "Garage Forum (Groningen)",
    lngLat: [5, 52],
    source: "rdw",
    maxHeightM: 2,
  };
  expect(maxHeight("Forum", "2.1", site)).toEqual({ m: 2, by: "RDW" });
  expect(maxHeight("Forum", "1.9", site)).toEqual({ m: 1.9, by: "OpenStreetMap" });
  expect(maxHeight("Forum", "none", { ...site, publisher: "Stadt X" })).toEqual({
    m: 2,
    by: "Stadt X",
  });
  expect(maxHeight(undefined, "2.1", undefined)).toEqual({ m: 2.1, by: "OpenStreetMap" });
  // the garage next door
  expect(maxHeight("Provincie", undefined, site)).toBeUndefined();
  expect(maxHeight("Provincie", "2.1", site)).toEqual({ m: 2.1, by: "OpenStreetMap" });
});

test("a height needs a word that few car parks have, or the same P-number", () => {
  for (const [a, b, same] of [
    ["Parkeergarage Rokin", "GAR061RKN Rokingarage", true],
    ["Tiefgarage Schlossstraße", "Schloßstraße", true],
    ["Bülow Carré", "Bülow Carre", true],
    ["Hoog Catharijne P6", "Garage P6 Rijnkade (Utrecht)", true],
    ["Hoog Catharijne P1", "Garage Hoog Catharijne P2 (Utrecht)", false],
    ["Q-Park Enschede", "Parkeergarage Mooienhof", false],
    ["K&R Station Breda", "P+R Station (Breda)", false],
    ["City Parkhaus", "City-Garage", false],
    [undefined, "Garage Forum", false],
  ] as const)
    expect(sharesName(a, b), a).toBe(same);
});
