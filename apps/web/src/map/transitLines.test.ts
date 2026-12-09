// The public transport layer's build (scripts/data/transit-lines.ts): which relations become
// which lines, and how lines over the same ways are bundled.
import { describe, expect, it } from "vitest";
import {
  buildChains,
  bundleOffsets,
  type Chain,
  darkVariant,
  isLongDistance,
  isPathRole,
  lineKey,
  lineOf,
  luminance,
  modeOf,
  normalizeColour,
  normalizeRef,
  orientChains,
  parseOplTags,
  refList,
  siblingKey,
  stopOf,
  textColourOn,
  type Way,
  withSiblingColour,
} from "../../../../scripts/data/transit-lines.ts";

describe("relations → lines", () => {
  it("reads OPL tags with escapes", () => {
    expect(parseOplTags("name=Bus%20%WE1:%20%A%20%%3d%>%20%B,ref=WE1,route=bus")).toEqual({
      name: "Bus WE1: A => B",
      ref: "WE1",
      route: "bus",
    });
    expect(parseOplTags("")).toEqual({});
  });

  it("tells S-Bahn from regional and long-distance trains", () => {
    expect(modeOf({ route: "train", ref: "S 11" })).toBe("suburban");
    expect(modeOf({ route: "train", service: "commuter", ref: "RB 25" })).toBe("suburban");
    expect(modeOf({ route: "light_rail", ref: "S1" })).toBe("suburban");
    expect(modeOf({ route: "light_rail", ref: "U79" })).toBe("light_rail");
    expect(modeOf({ route: "train", service: "regional", ref: "RE 5" })).toBe("rail");
    expect(modeOf({ route: "trolleybus" })).toBe("bus");
    // heritage and event trains hardly run
    expect(modeOf({ route: "train", service: "tourism" })).toBeUndefined();
    expect(modeOf({ route: "hiking" })).toBeUndefined();
    expect(isLongDistance({ route: "train", ref: "ICE 10" })).toBe(true);
    expect(isLongDistance({ route: "train", service: "long_distance" })).toBe(true);
    expect(isLongDistance({ route: "train", service: "regional", ref: "RE1" })).toBe(false);
  });

  it("writes refs without the space and keeps the first of several", () => {
    expect(normalizeRef("RE 1")).toBe("RE1");
    expect(normalizeRef("S 11;S 12")).toBe("S11");
    expect(normalizeRef("U79")).toBe("U79");
    expect(normalizeRef("706")).toBe("706");
  });

  it("reads colours as mappers write them", () => {
    expect(normalizeColour("#E30613")).toBe("#e30613");
    expect(normalizeColour("e30613")).toBe("#e30613");
    expect(normalizeColour("#f80")).toBe("#ff8800");
    expect(normalizeColour("Red")).toBe("#ff0000");
    expect(normalizeColour("rot")).toBeUndefined();
  });

  it("takes colour, ref and name from the route_master when the route lacks them", () => {
    const line = lineOf(
      { type: "route", route: "subway", name: "U1: A → B" },
      { type: "route_master", ref: "U1", colour: "#0065ae", name: "U1" },
    );
    expect(line).toEqual({
      mode: "subway",
      ref: "U1",
      colour: "#0065ae",
      name: "U1",
      longDistance: false,
    });
    // both directions are one line
    const back = lineOf(
      { type: "route", route: "subway", ref: "U1", colour: "#0065AE" },
      undefined,
    );
    expect(back && line && lineKey(back)).toBe(line && lineKey(line));
  });

  it("gives a route without colour the one its siblings agree on", () => {
    const tags = { route: "train", service: "suburban", ref: "S 2", network: "VRS" };
    const s2 = lineOf(tags, undefined);
    if (!s2) throw new Error("no line");
    expect(siblingKey(s2, tags, undefined)).toBe("suburban|S2|VRS");
    // the same ref in another town is another line: no network, no siblings
    expect(siblingKey(s2, { ...tags, network: "" }, undefined)).toBeUndefined();
    expect(withSiblingColour(s2, new Set(["#006db6"])).colour).toBe("#006db6");
    // siblings in two colours: which one is meant is unclear, the default stays
    expect(withSiblingColour(s2, new Set(["#e30613", "#f39200"])).colour).toBe(s2.colour);
  });

  it("picks readable badge text and lightens dark lines for the dark map", () => {
    expect(textColourOn("#ffcc00")).toBe("#000000");
    expect(textColourOn("#0065ae")).toBe("#ffffff");
    expect(darkVariant("#e30613")).toBe("#e30613");
    expect(luminance(darkVariant("#000000"))).toBeGreaterThanOrEqual(0.12);
    expect(luminance(darkVariant("#000080"))).toBeGreaterThanOrEqual(0.12);
  });

  it("lists refs in natural order, the rest as a count", () => {
    expect(refList(["S11", "S2", "S6", "S2"], 5)).toBe("S2 · S6 · S11");
    expect(refList(["1", "2", "3", "4"], 2)).toBe("1 · 2 +2");
  });

  it("makes stations and tram stops into stops", () => {
    expect(stopOf({ railway: "station", name: "Köln Hbf" })).toMatchObject({ kind: "station" });
    expect(stopOf({ railway: "station", station: "subway", name: "Marienplatz" })).toMatchObject({
      kind: "metro",
    });
    expect(stopOf({ railway: "tram_stop", name: "Neumarkt" })).toMatchObject({ kind: "tram" });
    expect(stopOf({ railway: "station" })).toBeUndefined();
  });

  it("follows the ways a line runs over, request stretches of buses included", () => {
    for (const role of ["", "forward", "route", "hail_and_ride"])
      expect(isPathRole(role)).toBe(true);
    for (const role of ["stop", "platform", "stop_entry_only"])
      expect(isPathRole(role)).toBe(false);
  });
});

/** A way along y = 0 from x = a to x = b (node ids are the x values). */
const way = (a: number, b: number, lines: number[]): Way => ({
  first: a,
  last: b,
  coords: [a, 0, b, 0],
  lines,
});

describe("bundling", () => {
  it("joins ways with the same lines end to end, turning ways that run backwards", () => {
    const chains = buildChains([way(0, 1, [1, 2]), way(2, 1, [1, 2]), way(2, 3, [1, 2])]);
    expect(chains).toHaveLength(1);
    const [c] = chains as [Chain];
    const xs = c.coords.filter((_, i) => i % 2 === 0);
    expect(xs[0] === 0 ? xs : xs.reverse()).toEqual([0, 1, 2, 3]);
  });

  it("joins through a node where a branch with other lines leaves", () => {
    // 0–1–2 carries lines 1, 2; at 1 a branch with line 3 only leaves
    const chains = buildChains([way(0, 1, [1, 2]), way(1, 2, [1, 2]), way(1, 9, [3])]);
    expect(chains).toHaveLength(2);
    expect(chains.find((c) => c.lines.join() === "1,2")?.coords).toHaveLength(6);
  });

  it("stops where a third way with the same lines meets", () => {
    const chains = buildChains([way(0, 1, [1]), way(1, 2, [1]), way(1, 3, [1])]);
    expect(chains).toHaveLength(3);
  });

  it("joins a chain found from its middle in both directions", () => {
    const chains = buildChains([way(1, 2, [1]), way(0, 1, [1]), way(2, 3, [1])].reverse());
    expect(chains).toHaveLength(1);
    const xs = (chains[0] as Chain).coords.filter((_, i) => i % 2 === 0);
    expect(xs[0] === 0 ? xs : xs.reverse()).toEqual([0, 1, 2, 3]);
  });

  it("turns neighbouring chains of a line the same way, so its offset keeps its side", () => {
    const chains: Chain[] = [
      { from: 0, to: 1, coords: [0, 0, 1, 0], lines: [1, 2] },
      // drawn against the first
      { from: 2, to: 1, coords: [2, 0, 1, 0], lines: [1, 2, 3] },
      { from: 3, to: 2, coords: [3, 0, 2, 0], lines: [1] },
    ];
    orientChains(chains);
    expect(chains.map((c) => [c.from, c.to])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
    expect((chains[1] as Chain).coords).toEqual([1, 0, 2, 0]);
  });

  it("spreads a bundle evenly around the middle", () => {
    expect(bundleOffsets(1)).toEqual([0]);
    expect(bundleOffsets(2)).toEqual([-0.5, 0.5]);
    expect(bundleOffsets(3)).toEqual([-1, 0, 1]);
  });
});
