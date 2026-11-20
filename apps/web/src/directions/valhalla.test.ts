import { describe, expect, it } from "vitest";
import { pickVia } from "./valhalla.ts";

describe("pickVia", () => {
  it("names the roads that carry most of the route, as refs", () => {
    // Köln → Düsseldorf: maneuver names said "K 4" for 26 km of A 57
    const lengths = new Map([
      ["A 57", 25.0],
      ["A 46", 4.0],
      ["Auf'm Hennekamp", 1.2],
      ["K 4", 1.2],
    ]);
    expect(pickVia(lengths, 39.8)).toEqual(["A57", "A46"]);
  });

  it("prefers national refs over European route numbers", () => {
    expect(
      pickVia(
        new Map([
          ["E 35", 50],
          ["A 3", 49],
        ]),
        100,
      ),
    ).toEqual(["A3"]);
  });

  it("drops minor roads below 10 % of the route", () => {
    expect(
      pickVia(
        new Map([
          ["Hauptstraße", 9],
          ["Nebenweg", 0.5],
        ]),
        10,
      ),
    ).toEqual(["Hauptstraße"]);
  });
});
