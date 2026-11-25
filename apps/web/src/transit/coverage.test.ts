import { describe, expect, it } from "vitest";
import { outsideTransitCoverage } from "./coverage.ts";

describe("outsideTransitCoverage", () => {
  it("knows Belgian cities and not the neighbours", () => {
    for (const p of [
      [4.3517, 50.8503], // Brussels
      [4.4025, 51.2194], // Antwerp
      [5.5797, 50.6326], // Liège
      [2.9186, 51.2154], // Ostend
      [5.8167, 49.6833], // Arlon
    ] as const)
      expect(outsideTransitCoverage([[p[0], p[1]]])).toBe(true);
    for (const p of [
      [6.0839, 50.7753], // Aachen
      [5.6913, 50.8514], // Maastricht
      [6.1296, 49.6116], // Luxembourg
      [3.0573, 50.6292], // Lille
      [4.7762, 51.5719], // Breda
    ] as const)
      expect(outsideTransitCoverage([[p[0], p[1]]])).toBe(false);
  });
});
