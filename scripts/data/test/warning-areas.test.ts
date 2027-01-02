import { describe, expect, it } from "vitest";
import { AREA_RULES, loadOsmAreas, OsmAreas } from "../../../apps/places/src/weather/osm-areas.ts";
import { inShape } from "../../../apps/places/src/weather/shapes.ts";
import type { Relation, Way } from "../country-borders.ts";
import { areasText, overpassQuery, packAreas, readCisorp, SOURCES } from "../warning-areas.ts";

type P = [x: number, y: number];
const way = (id: number, nodes: number[], points: P[]): Way => ({
  type: "way",
  id,
  nodes,
  geometry: points.map(([lon, lat]) => ({ lon, lat })),
});
const area = (id: number, name: string, outer: number[], inner: number[] = []): Relation => ({
  type: "relation",
  id,
  tags: { name },
  members: [
    ...outer.map((ref) => ({ type: "way", ref, role: "outer" })),
    ...inner.map((ref) => ({ type: "way", ref, role: "inner" })),
    { type: "node", ref: 1, role: "admin_centre" },
  ],
});
/** Two areas with a jagged border between them, one with an exclave in the other. */
const JAGGED: P[] = Array.from({ length: 101 }, (_, i) => [21 + (i % 2) * 0.0005, 55 + i / 100]);
const ELEMENTS = [
  way(
    1,
    [1, 2, 3, 4],
    [
      [21, 56],
      [20, 56],
      [20, 55],
      [21, 55],
    ],
  ),
  way(2, [4, ...JAGGED.slice(1, -1).map((_, i) => 100 + i), 1], JAGGED),
  way(
    3,
    [1, 5, 6, 4],
    [
      [21, 56],
      [22, 56],
      [22, 55],
      [21, 55],
    ],
  ),
  // West's exclave in East, and an island too small to keep
  way(
    4,
    [7, 8, 9, 7],
    [
      [21.4, 55.4],
      [21.6, 55.4],
      [21.5, 55.6],
      [21.4, 55.4],
    ],
  ),
  way(
    5,
    [10, 11, 12, 10],
    [
      [19, 55],
      [19.002, 55],
      [19.001, 55.002],
      [19, 55],
    ],
  ),
  area(1, "Vakarų", [1, 2, 4, 5]),
  area(2, "Rytų", [3, 2], [4]),
];
const source = { query: [], match: () => true, count: 2 };
const pack = (elements = ELEMENTS, change = {}) =>
  packAreas(elements, new Map(), { lt: { ...source, ...change } });

describe("warning-areas.ts", () => {
  it("packs areas with one line for both sides of a border, exclaves and holes", () => {
    const file = pack();
    // around West, between them, around East, the exclave: the jagged line is a straight one
    expect(file.lines).toHaveLength(4);
    const osm = new OsmAreas(file);
    const at = (p: P) =>
      ["Vakarų", "Rytų"].filter((name) =>
        osm.place(["EMMA_ID:LT001"], name).shapes.some((shape) => inShape(p, shape)),
      );
    expect(at([20.5, 55.5])).toEqual(["Vakarų"]);
    expect(at([21.2, 55.5])).toEqual(["Rytų"]);
    expect(at([21.5, 55.5])).toEqual(["Vakarų"]);
    expect(at([19.001, 55.001])).toEqual([]);
    expect(areasText(file)).toContain("Open Database License");
    expect(JSON.parse(areasText(file))).toEqual(file);
  });

  it("refuses an incomplete answer", () => {
    expect(() => pack(ELEMENTS, { count: 3 })).toThrow("2 areas instead of 3");
    expect(() => pack(ELEMENTS.filter((e) => e.type === "relation" || e.id !== 3))).toThrow(
      "way 3 of Rytų is missing",
    );
    const open = ELEMENTS.map((e) =>
      e.type === "relation" && e.id === 2 ? area(2, "Rytų", [3]) : e,
    );
    expect(() => pack(open)).toThrow("open");
  });

  it("drops a name that two areas have", () => {
    const same = ELEMENTS.map((e) =>
      e.type === "relation" ? { ...e, tags: { ...e.tags, "name:en": "Twin" } } : e,
    );
    const osm = new OsmAreas(pack(same));
    expect(osm.place(["EMMA_ID:LT001"], "Twin").missing).toBe(1);
    expect(osm.place(["EMMA_ID:LT001"], "Rytų").missing).toBe(0);
  });

  it("asks for every country the service has a rule for", () => {
    expect(Object.keys(SOURCES).sort()).toEqual(Object.keys(AREA_RULES).sort());
    expect(overpassQuery(["sk", "lt"])).toContain('area["ISO3166-1"="SK"][admin_level=2]->.sk;(');
    // (reading it fails when the file isn't the generator's)
    expect(loadOsmAreas().knows(["EMMA_ID:PL3021"])).toBe(true);
  });

  it("reads the Czech numbers by name", () => {
    const csv = `"kodjaz","akrcis","kodcis","chodnota","zkrtext","text","kod_ruian"\r\n"CS","CISORP",65,"2101","Benešov","Benešov","27"\r\n`;
    expect(readCisorp(csv)).toEqual(new Map([["Benešov", "2101"]]));
    expect(() => readCisorp("a,b\n1,2\n")).toThrow("unknown columns");
  });
});
