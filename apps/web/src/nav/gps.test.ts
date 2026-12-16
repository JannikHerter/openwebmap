import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GPS_WAITING_MS,
  GPS_WAITING_STANDING_MS,
  gpsLost,
  routePosition,
  usablePosition,
} from "./gps.ts";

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

it("accepts fresh positions within Android's guidance limits", () => {
  expect(usablePosition(200, 10_000)).toBe(true);
  expect(usablePosition(201, 0)).toBe(false);
  expect(usablePosition(5, 10_001)).toBe(false);
});

describe("routePosition", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("stops a watch even if coarse positions keep coming", async () => {
    vi.useFakeTimers();
    const clearWatch = vi.fn();
    const watchPosition = vi.fn<Geolocation["watchPosition"]>(() => 7);
    vi.stubGlobal("navigator", { geolocation: { watchPosition, clearWatch } });
    const result = routePosition();
    const send = watchPosition.mock.calls[0]?.[0];
    const coarse = () =>
      send?.({ coords: { accuracy: 3_000 }, timestamp: Date.now() } as GeolocationPosition);
    coarse();
    vi.advanceTimersByTime(9_000);
    coarse();
    vi.advanceTimersByTime(1_000);
    await expect(result).rejects.toThrow("no precise position");
    expect(clearWatch).toHaveBeenCalledWith(7);
  });
});
