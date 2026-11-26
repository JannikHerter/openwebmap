import { describe, expect, it } from "vitest";
import { assignSites, freeLabel, sameCarPark } from "./parking.ts";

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
