import { describe, expect, it } from "vitest";
import { GPS_WAITING_MS, GPS_WAITING_STANDING_MS, gpsLost } from "./gps.ts";

describe("gpsLost", () => {
  it("tells a gap while driving after 15 s (a tunnel)", () => {
    expect(gpsLost(GPS_WAITING_MS - 1, 14)).toBe(false);
    expect(gpsLost(GPS_WAITING_MS, 14)).toBe(true);
  });

  it("gives a car standing at the last position two minutes (a red light, a jam)", () => {
    expect(gpsLost(60_000, 0)).toBe(false);
    expect(gpsLost(60_000, 1.2)).toBe(false);
    expect(gpsLost(GPS_WAITING_STANDING_MS, 0)).toBe(true);
  });

  it("counts an unknown or invalid speed as driving", () => {
    expect(gpsLost(GPS_WAITING_MS, undefined)).toBe(true);
    expect(gpsLost(GPS_WAITING_MS, -1)).toBe(true);
  });
});
