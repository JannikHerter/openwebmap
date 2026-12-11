import { describe, expect, it } from "vitest";
import { feedSourceOf, placeFromLocation } from "./charging.ts";
import { matchesCharger } from "./filters.ts";

describe("placeFromLocation", () => {
  const loc = {
    id: "NL-ABC",
    lngLat: [4.89, 52.37] as [number, number],
    operator: "Vattenfall",
    connectors: [
      { plug: "type2" as const, powerKw: 11, dc: false, total: 2 },
      { plug: "ccs" as const, powerKw: 150, dc: true, total: 1 },
    ],
    source: "ndw" as const,
  };

  it("names unnamed stations after the operator and keeps plugs as tags", () => {
    const p = placeFromLocation(loc, "Charging station");
    expect(p.name).toBe("Vattenfall");
    expect(p.tags).toMatchObject({
      "socket:type2": "2",
      "socket:type2_combo": "1",
      "socket:type2_combo:output": "150 kW",
    });
  });

  it("tells which feed a list row came from (for the list's credit line)", () => {
    expect(feedSourceOf(placeFromLocation(loc, "Charging station").id)).toBe("ndw");
    expect(feedSourceOf("bfe:CH*EXA@8.5,47.3")).toBeUndefined();
    expect(feedSourceOf("node/123")).toBeUndefined();
  });

  it("works with the plug and fast-charging filters", () => {
    const p = placeFromLocation(loc, "Charging station");
    expect(matchesCharger(p.tags, new Set(["ccs", "fast"]))).toBe(true);
    expect(matchesCharger(p.tags, new Set(["chademo"]))).toBe(false);
  });
});
