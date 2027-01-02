import { describe, expect, it } from "vitest";
import { CLOSED_BOXES } from "../../../packages/shared/src/closed-boxes.ts";
import { closedAreaEntries, closedAreaFiles, closedAreas } from "../closed-areas.ts";

const node = (lon: number, lat: number) => ({ lon, lat });
const way = (id: number, nodes: number[], ...geometry: { lat: number; lon: number }[]) => ({
  type: "way" as const,
  id,
  nodes,
  geometry,
});
/** A square in the middle of Georgia, from two ways, one of them backwards. */
const square = [
  {
    type: "relation" as const,
    id: 7,
    tags: { status: "partially_recognized_state" },
    members: [
      { type: "way", ref: 1, role: "outer" },
      { type: "way", ref: 2, role: "outer" },
      { type: "node", ref: 9, role: "label" },
    ],
  },
  way(1, [1, 2, 3], node(43, 42), node(43.1, 42), node(43.1, 42.1)),
  way(2, [1, 4, 3], node(43, 42), node(43, 42.1), node(43.1, 42.1)),
];

describe("closed-areas.ts", () => {
  it("joins the outline and says which country the area is in", () => {
    const areas = closedAreas(square, ["ge:1"]);
    expect(areas).toHaveLength(1);
    expect(areas[0]?.country).toBe("ge");
    expect(areas[0]?.outline).toHaveLength(5);
    expect(areas[0]?.outline.at(-1)).toEqual(areas[0]?.outline[0]);
    const { boxes, kt } = closedAreaFiles(areas);
    expect(boxes).toContain('["ge", 43, 42, 43.1, 42.1]');
    expect(kt).toContain('"ge" to "');
  });

  it("stops at another number of areas than expected, and at a gap", () => {
    expect(() => closedAreas(square, ["ge:2"])).toThrow("ge:2: OSM has 1 such areas");
    expect(() => closedAreas(square, ["tr:1"])).toThrow("tr:1: OSM has 0 such areas");
    expect(() => closedAreas(square.slice(0, 2), ["ge:1"])).toThrow("has a gap");
  });

  it("takes a neighbour's enclaves, but not the neighbour beside the country or other holes", () => {
    const country = (id: number, code: string, ...members: [number, string][]) => ({
      type: "relation" as const,
      id,
      tags: { "ISO3166-1": code },
      members: members.map(([ref, role]) => ({ type: "way", ref, role })),
    });
    const hole = (id: number, x: number) =>
      way(id, [id, id + 1, id + 2, id], node(x, 40), node(x + 0.1, 40), node(x, 40.1), node(x, 40));
    const map = [
      country(1, "AM", [10, "outer"], [20, "inner"], [30, "inner"]),
      country(2, "AZ", [10, "outer"], [20, "outer"]),
      hole(20, 44.5),
      hole(30, 44.8),
    ];
    const [only, ...more] = closedAreas(map, ["am-az:1"]);
    expect(more).toEqual([]);
    expect(only).toMatchObject({ country: "am" });
    expect(only?.outline[0]).toEqual([44.5, 40]);
    // a road through it stays open: still no stop in there
    expect(closedAreas(map, ["am-az:1:trunk:1"])).toEqual([only]);
    expect(() => closedAreas(map, ["am-az:2"])).toThrow("am-az:2: OSM has 1 such areas");
    expect(() => closedAreas(map, ["am-tr:1"])).toThrow("no country relation");
  });

  it("the apps have the areas that the routing graph is built without", () => {
    const has = new Map<string, number>();
    for (const [country] of CLOSED_BOXES) has.set(country, (has.get(country) ?? 0) + 1);
    // (after a change: node scripts/data/closed-areas.ts. An area with islands has more outlines)
    for (const entry of closedAreaEntries()) {
      const [country = "", count] = entry.replace(/-../, "").split(":");
      expect(has.get(country) ?? 0, entry).toBeGreaterThanOrEqual(Number(count));
      has.delete(country);
    }
    expect([...has.keys()]).toEqual([]);
  });
});
