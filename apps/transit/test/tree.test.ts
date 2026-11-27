import { describe, expect, it } from "vitest";
import { decodePolyline, distanceM, encodePolyline } from "../src/geo.ts";
import { ExpansionTree } from "../src/tree.ts";
import { offset, star } from "./fakes.ts";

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
      {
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
      },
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
});

describe("polylines", () => {
  it("round-trips with precision 6", () => {
    const pts: Array<[number, number]> = [
      [52.520008, 13.404954],
      [52.516275, 13.377704],
      [-33.8688, 151.2093],
    ];
    expect(decodePolyline(encodePolyline(pts, 6), 6)).toEqual(pts);
  });
});

describe("parseExpansion", () => {
  it("reads Valhalla's layout like JSON.parse would", async () => {
    const { compactFromGeoJson, parseExpansion } = await import("../src/tree.ts");
    const text =
      '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"LineString","coordinates":[[13.413644,52.52192],[13.413191,52.521666]]},"properties":{"duration":15,"distance":17,"edge_status":"s","edge_id":19158446393898,"pred_edge_id":70368744177663}},{"type":"Feature","geometry":{"type":"LineString","coordinates":[[13.413191,52.521666],[13.413191,52.521621],[1.5e1,-5.2E1]]},"properties":{"duration":18.5,"distance":22,"edge_id":19156634454570,"pred_edge_id":19158446393898}}]}';
    expect(parseExpansion(text)).toEqual(compactFromGeoJson(JSON.parse(text)));
    expect(parseExpansion('{"type":"FeatureCollection","features":[]}').n).toBe(0);
    expect(() => parseExpansion('{"features":[{"geometry":{"coordinates":[[1,x]]}}]}')).toThrow();
  });
});
