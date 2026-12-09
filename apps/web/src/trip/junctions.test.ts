import { describe, expect, it } from "vitest";
import { type Junction, parseJunctionNumbers, resolveJunctions } from "./junctions.ts";

// two "12"s in different towns; the trip near Utrecht uses the near one
const junctions: Junction[] = [
  [5.1, 52.09, "12"],
  [6.5, 52.5, "12"],
  [5.12, 52.1, "45"],
  [5.15, 52.11, "07"],
  [4.0, 51.0, "07"],
];

describe("parseJunctionNumbers", () => {
  it("reads numbers as people write them", () => {
    expect(parseJunctionNumbers("12 - 45, 07 > 33")).toEqual(["12", "45", "7", "33"]);
    // an Arabic or Persian keyboard
    expect(parseJunctionNumbers("12 ٤٥ 7 ۳۳")).toEqual(["12", "45", "7", "33"]);
    expect(parseJunctionNumbers("  ")).toEqual([]);
  });
});

describe("resolveJunctions", () => {
  it("takes each junction nearest to the one before", () => {
    const r = resolveJunctions(junctions, ["12", "45", "7"], [5.09, 52.09]);
    expect(r).toEqual({
      ok: true,
      points: [
        [5.1, 52.09],
        [5.12, 52.1],
        [5.15, 52.11],
      ],
    });
  });

  it("says which number is missing where", () => {
    expect(resolveJunctions(junctions, ["12", "99"], [5.09, 52.09])).toEqual({
      ok: false,
      missing: "99",
      after: "12",
    });
    expect(resolveJunctions(junctions, ["45"], [8, 50])).toEqual({ ok: false, missing: "45" });
  });
});
