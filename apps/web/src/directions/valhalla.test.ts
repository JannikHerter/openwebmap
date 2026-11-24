import { describe, expect, it } from "vitest";
import { climb, closureSpots, pickVia, valhallaDateTime } from "./valhalla.ts";

describe("pickVia", () => {
  it("names the roads that carry most of the route, as refs", () => {
    // Köln → Düsseldorf: maneuver names said "K 4" for 26 km of A 57
    const lengths = new Map([
      ["A 57", 25.0],
      ["A 46", 4.0],
      ["Auf'm Hennekamp", 1.2],
      ["K 4", 1.2],
    ]);
    expect(pickVia(lengths, 39.8)).toEqual(["A57", "A46"]);
  });

  it("prefers national refs over European route numbers", () => {
    expect(
      pickVia(
        new Map([
          ["E 35", 50],
          ["A 3", 49],
        ]),
        100,
      ),
    ).toEqual(["A3"]);
  });

  it("drops minor roads below 10 % of the route", () => {
    expect(
      pickVia(
        new Map([
          ["Hauptstraße", 9],
          ["Nebenweg", 0.5],
        ]),
        10,
      ),
    ).toEqual(["Hauptstraße"]);
  });
});

describe("maneuverIcon", () => {
  it("maps u-turns and forks to the correct side (Valhalla: 12 = right, 13 = left)", async () => {
    const { maneuverIcon } = await import("./maneuvers.ts");
    expect(maneuverIcon(12)).toBe("uturn-right");
    expect(maneuverIcon(13)).toBe("uturn-left");
    expect(maneuverIcon(23)).toBe("keep-right");
    expect(maneuverIcon(24)).toBe("keep-left");
    expect(maneuverIcon(26)).toBe("roundabout-enter");
    expect(maneuverIcon(27)).toBe("roundabout-exit");
  });
});

describe("climb", () => {
  it("ignores small noise but counts real climbs and descents", () => {
    expect(climb([100, 101, 100, 101, 100, 101])).toEqual({ ascentM: 0, descentM: 0 });
    expect(climb([100, 110, 120, 115, 105, 130])).toEqual({ ascentM: 45, descentM: 15 });
  });
});

describe("valhallaDateTime", () => {
  it("gives local time in the region, in winter and summer", () => {
    expect(valhallaDateTime(Date.parse("2026-12-01T07:00:00Z"))).toBe("2026-12-01T08:00");
    expect(valhallaDateTime(Date.parse("2026-07-01T07:00:00Z"))).toBe("2026-07-01T09:00");
  });
  it("writes midnight as 00:00 and rolls over the date", () => {
    expect(valhallaDateTime(Date.parse("2026-12-31T23:00:00Z"))).toBe("2027-01-01T00:00");
  });
});

describe("closureSpots", () => {
  it("takes spots along a closed stretch with its driving direction", () => {
    const spots = closureSpots({
      geometry: {
        type: "LineString",
        coordinates: [
          [7, 51],
          [7.001, 51],
          [7.002, 51],
          [7.003, 51],
          [7.004, 51],
        ],
      },
    });
    expect(spots.map((s) => s.lon)).toEqual([7.001, 7.002, 7.003]);
    expect(spots.every((s) => s.heading === 90 && s.heading_tolerance === 45)).toBe(true);
  });
  it("uses a point as it is, for both directions", () => {
    expect(closureSpots({ geometry: { type: "Point", coordinates: [7, 51] } })).toEqual([
      { lon: 7, lat: 51 },
    ]);
  });
  it("handles a two-point line", () => {
    expect(
      closureSpots({
        geometry: {
          type: "LineString",
          coordinates: [
            [7, 51],
            [7.001, 51],
          ],
        },
      }),
    ).toHaveLength(1);
  });
});
