import { describe, expect, it } from "vitest";
import { distanceM, nearDistanceM } from "../src/geo.ts";
import { ExpansionTree, parseExpansion } from "../src/tree.ts";
import { compactFromGeoJson, expansionPbf, inPieces, offset, star, starGeoJson } from "./fakes.ts";

const O = { lat: 52.52, lon: 13.4 };

describe("ExpansionTree", () => {
  it("times along an edge from the origin, plus the walk off the network", () => {
    const end = offset(O, 0, 600);
    const t = star(O, [end], 1.2);
    // halfway along the 600 m edge, 20 m off it
    const r = t.snap(offset(O, 20, 300).lat, offset(O, 20, 300).lon);
    expect(r).toBeDefined();
    expect(r?.timeS).toBeCloseTo(300 / 1.2 + 20 / 1.2, 0);
    expect(r?.snapM).toBeCloseTo(20, 0);
    expect(t.snap(offset(O, 300, 300).lat, offset(O, 300, 300).lon)).toBeUndefined();
  });

  it("chains edges through their predecessors", () => {
    const a = offset(O, 0, 300);
    const b = offset(O, 400, 300);
    const t = new ExpansionTree(
      compactFromGeoJson({
        features: [
          {
            geometry: {
              coordinates: [
                [O.lon, O.lat],
                [a.lon, a.lat],
              ],
            },
            properties: { duration: 250, distance: 300, edge_id: 1, pred_edge_id: 999 },
          },
          {
            geometry: {
              coordinates: [
                [a.lon, a.lat],
                [b.lon, b.lat],
              ],
            },
            properties: { duration: 583, distance: 700, edge_id: 2, pred_edge_id: 1 },
          },
        ],
      }),
      O,
      false,
      1.2,
    );
    const mid = offset(O, 200, 300);
    const r = t.snap(mid.lat, mid.lon);
    expect(r?.timeS).toBeCloseTo(250 + (583 - 250) / 2, 0);
    const path = t.path(r as NonNullable<typeof r>, mid);
    expect(path[0]).toEqual([O.lat, O.lon]);
    expect(path[path.length - 1]).toEqual([mid.lat, mid.lon]);
    // via the corner
    expect(path.some(([lat, lon]) => distanceM({ lat, lon }, a) < 1)).toBe(true);
  });

  it("reverse trees: times to the origin, paths towards it", () => {
    const p = offset(O, 0, 840);
    const t = star(O, [p], 4.2, true);
    const q = offset(O, 0, 420);
    const r = t.snap(q.lat, q.lon);
    expect(r?.timeS).toBeCloseTo(100, 0);
    const path = t.path(r as NonNullable<typeof r>, q);
    expect(path[0]).toEqual([q.lat, q.lon]);
    expect(path[path.length - 1]).toEqual([O.lat, O.lon]);
  });

  it("indexes a long diagonal edge without filling its bounding box", () => {
    const far = offset(O, 30_000, 30_000);
    const t = star(O, [far], 10);
    const mid = offset(O, 15_000, 15_000);
    // within 1 % (great-circle vs. the local projection along 42 km)
    expect(
      Math.abs((t.snap(mid.lat, mid.lon)?.timeS ?? 0) / (distanceM(O, mid) / 10) - 1),
    ).toBeLessThan(0.01);
    // a few hundred cells, not the ~400 × 270 of the box
    expect((t as unknown as { cellSeg: Int32Array }).cellSeg.length).toBeLessThan(2000);
  });

  it("nodesByTime lists edge ends nearest first", () => {
    const t = star(O, [offset(O, 0, 900), offset(O, 0, 100), offset(O, 500, 0)], 1);
    const times = t.nodesByTime().map((n) => n.timeS);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.map((x) => Math.round(x / 100))).toEqual([1, 5, 9]);
  });

  it("knows a time that nothing at a distance is reached before", () => {
    // Streets of any speed, in all directions, and the origin 60 m along the first one.
    const at = (r: number, deg: number) =>
      offset(O, r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180));
    const features = Array.from({ length: 24 }, (_, i) =>
      starGeoJson(O, [at(300 + 80 * i, 15 * i)], 1 + ((7 * i) % 17)),
    ).flatMap((f) => f.features);
    const tree = new ExpansionTree(
      compactFromGeoJson(inPieces({ features }, 40)),
      offset(O, 60, 0),
      false,
      1.2,
    );
    let reached = 0;
    for (let north = -2200; north <= 2200; north += 50)
      for (let east = -2200; east <= 2200; east += 50) {
        const p = offset(O, north, east);
        const r = tree.snap(p.lat, p.lon);
        if (!r) continue;
        reached++;
        expect(tree.leastTimeS(nearDistanceM(tree.origin, p))).toBeLessThanOrEqual(r.timeS);
      }
    expect(reached).toBeGreaterThan(500);
    expect(tree.leastTimeS(1500)).toBeGreaterThan(60);
    expect(tree.leastTimeS(9000)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("parseExpansion", () => {
  it("reads Valhalla's protocol buffer as its GeoJSON has it", () => {
    const edge = (coordinates: number[][], duration: number, edge_id: number, pred: number) => ({
      geometry: { coordinates },
      properties: { duration, distance: 2 * duration, edge_id, pred_edge_id: pred },
    });
    const json = {
      features: [
        edge(
          [
            [13.413644, 52.52192],
            [13.413191, 52.521666],
          ],
          15,
          19158446393898,
          70368744177663,
        ),
        edge(
          [
            [13.413191, 52.521666],
            [0, 0],
            [-15.5, -52.000001],
          ],
          300,
          5,
          19158446393898,
        ),
      ],
    };
    const pbf = expansionPbf(json);
    expect(parseExpansion(pbf)).toEqual(compactFromGeoJson(json));
    expect(parseExpansion(expansionPbf({ features: [] })).n).toBe(0);
    expect(() => parseExpansion(pbf.subarray(0, 40))).toThrow("expansion");
    expect(() => parseExpansion(new TextEncoder().encode(JSON.stringify(json)))).toThrow(
      "expansion",
    );
  });
});
