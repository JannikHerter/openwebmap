import { describe, expect, it } from "vitest";
import { energyEstimate } from "./fuel.ts";

describe("energyEstimate", () => {
  it("is lowest at country-road speeds and grows on fast motorways", () => {
    const at = (kmh: number) => [{ lengthM: 100_000, timeS: (100 / kmh) * 3600 }];
    const country = energyEstimate(at(80), false).amount;
    const fast = energyEstimate(at(140), false).amount;
    expect(country).toBeCloseTo(5.47, 1);
    expect(fast).toBeGreaterThan(country * 1.4);
    expect(energyEstimate(at(80), false).co2Kg).toBeCloseTo(country * 2.31, 5);
    expect(energyEstimate(at(100), true).amount).toBeCloseTo(17, 0);
  });
});
