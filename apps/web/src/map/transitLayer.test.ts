import { describe, expect, it } from "vitest";
import { lineName } from "./transitLayer.ts";

describe("lineName", () => {
  it("shows a line's name once, with its ref where the name lacks it", () => {
    expect(lineName("S11", "S11")).toBe("S11");
    expect(lineName("S11", "S11: Düsseldorf – Bergisch Gladbach")).toBe(
      "S11: Düsseldorf – Bergisch Gladbach",
    );
    expect(lineName("4", "Lijn 4")).toBe("4 Lijn 4");
    expect(lineName("", "Fähre Kaub")).toBe("Fähre Kaub");
    expect(lineName("U79", "")).toBe("U79");
    expect(lineName("", "")).toBeUndefined();
  });
});
