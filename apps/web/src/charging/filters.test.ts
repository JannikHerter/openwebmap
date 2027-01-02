import { describe, expect, it } from "vitest";
import { type ChargerFilter, hasChargerData, matchesCharger, maxPowerKw } from "./filters.ts";

const on = (...f: ChargerFilter[]) => new Set(f);

describe("maxPowerKw", () => {
  it("reads the usual ways of writing power", () => {
    expect(maxPowerKw({ "socket:type2:output": "22 kW" })).toBe(22);
    expect(maxPowerKw({ "socket:type2_combo:output": "150kW" })).toBe(150);
    expect(maxPowerKw({ "charging_station:output": "11000 W" })).toBe(11);
    expect(maxPowerKw({ "socket:type2:output": "11 kW;22 kW" })).toBe(22);
    expect(maxPowerKw({ "socket:type2:output": "3,7 kW" })).toBe(3.7);
  });
  it("ignores other tags", () => {
    expect(maxPowerKw({ name: "150 kW Station", "socket:type2": "2" })).toBe(0);
  });
});

describe("matchesCharger", () => {
  const dc = { "socket:type2_combo": "4", "socket:type2_combo:output": "150 kW" };
  const ac = { "socket:type2": "2", "socket:type2:output": "22 kW" };

  it("shows everything without filters, even without tags", () => {
    expect(matchesCharger(undefined, on())).toBe(true);
  });
  it("matches any of the chosen plugs", () => {
    expect(matchesCharger(dc, on("ccs"))).toBe(true);
    expect(matchesCharger(ac, on("ccs"))).toBe(false);
    expect(matchesCharger(ac, on("ccs", "type2"))).toBe(true);
  });
  it("treats socket=no as no socket", () => {
    expect(matchesCharger({ "socket:chademo": "no" }, on("chademo"))).toBe(false);
  });
  it("combines plug and fast charging", () => {
    expect(matchesCharger(dc, on("ccs", "fast"))).toBe(true);
    expect(matchesCharger(ac, on("type2", "fast"))).toBe(false);
    const mixed = { ...ac, ...dc, "socket:type2_combo:output": "50 kW" };
    expect(matchesCharger(mixed, on("type2", "fast"))).toBe(false);
    expect(matchesCharger(mixed, on("type2", "ccs", "fast"))).toBe(true);
    expect(matchesCharger(mixed, on("fast"))).toBe(true);
  });
  it("uses the station rating or DC fallback only for sockets without an output", () => {
    const both = { "socket:type2": "1", "socket:chademo": "1" };
    expect(matchesCharger(both, on("type2", "fast"))).toBe(false);
    expect(matchesCharger(both, on("chademo", "fast"))).toBe(true);
    const rated = { "socket:type2_cable": "1", "charging_station:output": "50 kW" };
    expect(matchesCharger(rated, on("type2", "fast"))).toBe(true);
    expect(
      matchesCharger({ ...rated, "socket:type2_cable:output": "22 kW" }, on("type2", "fast")),
    ).toBe(false);
  });
  it("counts a DC plug without a power tag as fast, a tagged slow one not", () => {
    expect(matchesCharger({ "socket:type2_combo": "2" }, on("fast"))).toBe(true);
    expect(
      matchesCharger({ "socket:type2_combo": "1", "charging_station:output": "24 kW" }, on("fast")),
    ).toBe(false);
  });
  it("knows which filters the data can answer", () => {
    expect(hasChargerData({ "socket:type2": "2" }, "type2")).toBe(true);
    expect(hasChargerData({ "socket:type2": "2" }, "chademo")).toBe(false);
    expect(hasChargerData({ "socket:type2": "2" }, "fast")).toBe(false);
  });
  it("hides stations without data while a filter is on", () => {
    expect(matchesCharger({}, on("fast"))).toBe(false);
    expect(matchesCharger(undefined, on("type2"))).toBe(false);
  });
});
