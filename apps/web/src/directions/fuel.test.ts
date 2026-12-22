import { describe, expect, it } from "vitest";
import { energyEstimate } from "./fuel.ts";

describe("energyEstimate", () => {
  const at = (kmh: number) => [{ lengthM: 100_000, timeS: (100 / kmh) * 3600 }];
  it("is lowest at country-road speeds and grows on fast motorways", () => {
    const country = energyEstimate(at(80), false).amount;
    const fast = energyEstimate(at(140), false).amount;
    expect(country).toBeCloseTo(5.47, 1);
    expect(fast).toBeGreaterThan(country * 1.4);
    expect(energyEstimate(at(80), false).co2Kg).toBeCloseTo(country * 2.31, 5);
    expect(energyEstimate(at(100), true).amount).toBeCloseTo(17, 0);
  });

  it("uses diesel's lower consumption and higher CO₂ per litre", () => {
    const diesel = energyEstimate(at(90), false, "diesel");
    expect(diesel.amount).toBeCloseTo(4.32);
    expect(diesel.co2Kg).toBeCloseTo(4.32 * 2.64);
  });

  it("saves more in town for a petrol hybrid and respects an electric range", () => {
    const trip = [...at(30), ...at(110)];
    const hybrid = energyEstimate(trip, false, "hybrid");
    const litres = 7.8 * 0.65 + 6.3 * 0.9;
    expect(hybrid.amount).toBeCloseTo(litres);
    expect(hybrid.co2Kg).toBeCloseTo(litres * 2.31);
    expect(energyEstimate(trip, true, "hybrid")).toEqual({ amount: 31.5 });
  });
});
