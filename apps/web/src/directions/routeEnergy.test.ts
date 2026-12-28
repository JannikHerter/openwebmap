import { describe, expect, it } from "vitest";
import { tripUse } from "./evUse.ts";
import { routeEnergy } from "./routeEnergy.ts";
import { DEFAULT_ROUTE_OPTIONS, type RouteOptions } from "./travelOptions.ts";
import type { Route } from "./valhalla.ts";

function drive(km: number, minutes: number): Route {
  const lengthM = km * 1000;
  const timeS = minutes * 60;
  return {
    id: "r",
    costing: "auto",
    shape: [
      [0, 0],
      [km / 111.195, 0],
    ],
    via: [],
    lengthM,
    timeS,
    hasToll: false,
    hasFerry: false,
    hasHighway: false,
    crossesBorder: false,
    maneuvers: [
      {
        type: 1,
        instruction: "",
        streetNames: [],
        beginShapeIndex: 0,
        endShapeIndex: 1,
        lengthM,
        timeS,
      },
    ],
  };
}

describe("routeEnergy", () => {
  const options = {
    ...DEFAULT_ROUTE_OPTIONS,
    eco: true,
    avoidTolls: true,
    avoidHighways: true,
    avoidFerries: true,
  };
  const selected = drive(100, 100);
  const lower = drive(90, 90);

  it("compares late alternatives at card precision and breaks a tie by time", () => {
    const routes = [selected, lower, drive(80, 95)];
    expect(routeEnergy(routes, 0, options)).toEqual({
      tenths: [56, 50, 50],
      saving: { index: 1, less: 0.6, minutesExtra: -10 },
    });
    expect(routeEnergy(routes, 1, options)?.saving).toBeUndefined();
    expect(routeEnergy(routes, 0, { ...options, carFuel: "diesel" })?.tenths).toEqual([45, 40, 40]);
  });

  it("skips a lower estimate when a restriction or avoidance rules it out", () => {
    for (const flags of [
      { hasToll: true },
      { hasHighway: true },
      { hasFerry: true },
      { passesClosure: true },
      { timeRestricted: true },
      { speedIncomplete: true },
      { maneuvers: [] },
    ]) {
      const routes = [selected, { ...drive(75, 75), ...flags }, lower];
      expect(routeEnergy(routes, 0, options)?.saving?.index).toBe(2);
    }
    const planned = [selected, lower].map((r) => ({ ...r, departAt: 1000, plannedAvoided: 0 }));
    expect(routeEnergy(planned, 0, { ...options, avoidPlanned: true })?.saving).toBeUndefined();
  });

  it("compares kWh and extra minutes only within usable range", () => {
    // 100 km at 75 km/h (14.5 kWh of a mid-size car) and 90 at 60, at 10 degrees
    const routes = [drive(100, 80), lower];
    const at = (own: Partial<RouteOptions>) =>
      routeEnergy(routes, 0, { ...options, ...own }, tripUse(routes[0] as Route));
    expect(at({ evRangeKm: 200 })).toEqual({
      tenths: [170, 140],
      saving: { index: 1, less: 3, minutesExtra: 10 },
    });
    // a car that needs a third less than a mid-size one
    expect(at({ evRangeKm: 200, evBatteryKwh: 20.7 })?.tenths).toEqual([110, 93]);
    // with 80 % of 130 km the drive has to charge on the way
    expect(at({ evRangeKm: 130 })?.saving).toBeUndefined();
  });
});
