import { describe, expect, it } from "vitest";
import { routeEnergy } from "./routeEnergy.ts";
import { DEFAULT_ROUTE_OPTIONS, type Route } from "./valhalla.ts";

function drive(km: number, minutes: number): Route {
  const lengthM = km * 1000;
  const timeS = minutes * 60;
  return {
    id: "r",
    costing: "auto",
    shape: [],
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
    const routes = [drive(100, 80), lower];
    expect(routeEnergy(routes, 0, { ...options, evRangeKm: 200 })?.saving).toEqual({
      index: 1,
      less: 2.3,
      minutesExtra: 10,
    });
    expect(routeEnergy(routes, 0, { ...options, evRangeKm: 100 })?.saving).toBeUndefined();
  });
});
