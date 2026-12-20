import { REGION_CODES } from "@openwebmap/shared/region";
import { describe, expect, it } from "vitest";
import { outsideTransitCoverage, timetableNotice } from "./coverage.ts";

describe("outsideTransitCoverage", () => {
  it("knows Belgian cities and not the neighbours", () => {
    for (const p of [
      [4.3517, 50.8503], // Brussels
      [4.4025, 51.2194], // Antwerp
      [5.5797, 50.6326], // Liège
      [2.9186, 51.2154], // Ostend
      [5.8167, 49.6833], // Arlon
    ] as const)
      expect(outsideTransitCoverage([[p[0], p[1]]])).toBe("be");
    for (const p of [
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
    const countries: readonly string[] = REGION_CODES;
    expect(outsideTransitCoverage([[3.0573, 50.6292]])).toBe(
      countries.includes("fr") ? "fr" : undefined, // Lille
    );
  });

  it("uses a general warning for additional countries until they have local timetables", () => {
    expect(timetableNotice("fr", true)).toBe("transitTimetablesMissing");
    expect(timetableNotice("pl", false)).toBe("transitTimetablesMissing");
    expect(timetableNotice("be", false)).toBe("transitNotInBelgium");
    expect(timetableNotice("at", true)).toBe("transitPartlyAustria");
  });

  it("knows Austrian cities", () => {
    for (const p of [
      [16.3725, 48.2083], // Wien
      [13.055, 47.8095], // Salzburg
      [11.3933, 47.2692], // Innsbruck
      [9.7471, 47.5031], // Bregenz
      [15.4395, 47.0707], // Graz
    ] as const)
      expect(outsideTransitCoverage([[p[0], p[1]]])).toBe("at");
    // a trip from München to Salzburg: the Austrian end counts
    expect(
      outsideTransitCoverage([
        [11.5583, 48.1402],
        [13.055, 47.8095],
      ]),
    ).toBe("at");
  });
});
