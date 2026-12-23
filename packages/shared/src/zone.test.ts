import { describe, expect, it } from "vitest";
import cases from "../testdata/zones.json" with { type: "json" };
import type { Position } from "./index.ts";
import { encodePolyline } from "./polyline.ts";
import { weekHour } from "./week.ts";
import { BORDER_STEPS, zoneLookup, zoneOfSquare } from "./zone.ts";
import { zoneAt } from "./zone-at.ts";
import { ZONE_BORDERS } from "./zone-borders.ts";

const clock = (timeZone: string, at: number) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }).format(at);

/** In winter, in summer, and on either side of both changes of the clocks. */
const MOMENTS = [
  "2027-01-15T12:00Z",
  "2027-07-15T12:00Z",
  "2027-03-28T00:59Z",
  "2027-03-28T01:00Z",
  "2027-10-31T00:59Z",
  "2027-10-31T01:00Z",
].map((at) => Date.parse(at));

describe("zoneAt", () => {
  it.each(cases.places)("shows the time of %s", (_name, lon, lat, zone) => {
    const found = zoneAt([lon, lat] as Position);
    for (const at of MOMENTS) expect(clock(found, at)).toBe(clock(zone as string, at));
  });

  it("knows the seven countries' zone by the name the app always used", () => {
    for (let lon = 2.5; lon < 17.2; lon += 0.25)
      for (let lat = 45.8; lat < 55.1; lat += 0.25) {
        // British waters
        if (lon < 4 && lat > 51.6) continue;
        expect(zoneAt([lon, lat])).toBe("Europe/Berlin");
        // the grid alone does, but for Belgium's last 6 km before France
        if (lon >= 3) expect(zoneOfSquare([lon, lat])?.sure).toBe(true);
      }
  });

  it("agrees with its borders wherever the grid is sure", () => {
    const lookup = zoneLookup(ZONE_BORDERS);
    for (let lon = -31.5; lon < 45; lon += 2)
      for (let lat = 27.5; lat < 72; lat += 2) {
        const square = zoneOfSquare([lon, lat]);
        if (square?.sure) expect([lon, lat, lookup([lon, lat])]).toEqual([lon, lat, square.zone]);
      }
  });

  it("keeps the coast's clock at sea", () => {
    // the ferry from Helsinki to Travemünde, off Gotland and off Finland; the Bay of Biscay
    expect(zoneAt([19.6, 57.2])).toBe("Europe/Berlin");
    expect(zoneAt([23.5, 59.6])).toBe("Europe/Athens");
    expect(clock(zoneAt([-4, 45.5]), MOMENTS[0] as number)).toBe("2027-01-15 13:00");
  });

  it("takes the region's zone outside Europe", () => {
    expect(zoneAt([139.7, 35.7])).toBe("Europe/Berlin");
    expect(zoneOfSquare([139.7, 35.7])).toBeUndefined();
  });
});

describe("zoneLookup", () => {
  // a square island (one zone) with a lake of the other, both drawn as closed lines
  const line = (zones: string, points: Position[]) =>
    zones + encodePolyline(points, Math.log10(BORDER_STEPS));
  const square = (from: number, to: number): Position[] => [
    [from, from],
    [to, from],
    [to, to],
    [from, to],
    [from, from],
  ];
  // anticlockwise: the inside is on the left. "C" is past the names: the sea
  const at = zoneLookup(
    ["Out/Side In/Side", line("AC", square(0, 10)), line("BA", square(4, 6))].join("\n"),
  );

  it("takes the side of the first border to the north", () => {
    expect(at([5, 5])).toBe("In/Side");
    expect(at([5, 1])).toBe("Out/Side");
    expect(at([5, 9])).toBe("Out/Side");
    expect(at([1, 5])).toBe("Out/Side");
  });

  it("takes the nearest coast at sea", () => {
    expect(at([5, 12])).toBe("Out/Side");
    expect(at([-3, -3])).toBe("Out/Side");
  });
});

describe("weekHour", () => {
  it("is the hour on the clock of the zone, also across midnight and the change to summer", () => {
    const at = Date.parse("2026-12-06T22:30Z"); // Sunday 23:30 in Köln
    expect(weekHour(at, zoneAt([6.96, 50.94]))).toEqual({ day: 6, hour: 23, date: "2026-12-06" });
    expect(weekHour(at, zoneAt([-9.14, 38.72]))).toEqual({ day: 6, hour: 22, date: "2026-12-06" });
    expect(weekHour(at, zoneAt([24.94, 60.17]))).toEqual({ day: 0, hour: 0, date: "2026-12-07" });
    const spring = Date.parse("2027-03-28T01:00Z");
    expect(weekHour(spring - 1, zoneAt([-9.14, 38.72])).hour).toBe(0);
    expect(weekHour(spring, zoneAt([-9.14, 38.72])).hour).toBe(2);
  });
});
