import { describe, expect, it } from "vitest";
import { outlineKey } from "./outline.ts";

const at = { id: "x", name: "x", lngLat: [10.4, 48.5] as [number, number] };

describe("outlineKey", () => {
  it("asks the tiles for cities, regions and countries", () => {
    const osm = { type: "relation", id: 964239 } as const;
    expect(outlineKey({ ...at, osm, category: "place=village" })).toBe("r964239");
    expect(outlineKey({ ...at, osm, category: "boundary=administrative" })).toBe("r964239");
  });

  it("not for other relations, ways or nodes", () => {
    expect(outlineKey({ ...at, osm: { type: "relation", id: 1 }, category: "leisure=park" })).toBe(
      undefined,
    );
    expect(outlineKey({ ...at, osm: { type: "way", id: 1 }, category: "place=village" })).toBe(
      undefined,
    );
    expect(outlineKey({ ...at, osm: { type: "node", id: 1 }, category: "place=village" })).toBe(
      undefined,
    );
    expect(
      outlineKey({ ...at, osm: { type: "relation", id: 1 }, category: "boundary=national_park" }),
    ).toBe(undefined);
    expect(outlineKey(at)).toBe(undefined);
  });
});
