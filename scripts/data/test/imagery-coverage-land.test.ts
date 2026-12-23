import { expect, it } from "vitest";
import { outerRings, parseRing } from "../imagery-coverage-land.ts";

it("joins a border's ways to rings, whichever way they run", () => {
  const node = (id: number) => ({ lon: id, lat: id % 2 });
  const way = (id: number, nodes: number[]) => ({
    type: "way",
    id,
    nodes,
    geometry: nodes.map(node),
  });
  const member = (ref: number, role = "outer") => ({ type: "way", ref, role });
  const relation = {
    type: "relation",
    id: 7,
    // 9: overseas, not in the answer; 5: an enclave
    members: [member(1), member(2), member(3), member(4), member(9), member(5, "inner")],
  };
  const ways = [
    way(1, [1, 2, 3]),
    way(2, [6, 5, 3]), // the other way round
    way(3, [6, 1]),
    way(4, [10, 11, 12, 10]), // an island
    way(5, [20, 21, 20]),
  ];
  const at = (ids: number[]) => ids.map((id) => [id, id % 2]);
  expect(outerRings([relation, ...ways], 7)).toEqual([
    at([1, 2, 3, 5, 6, 1]),
    at([10, 11, 12, 10]),
  ]);
  // a ring with a way missing has no area
  expect(outerRings([relation, ...ways.slice(1, 3)], 7)).toEqual([]);
  expect(() => outerRings(ways, 7)).toThrow("relation 7 is missing");
});

it("reads DuckDB's rings with 4 decimals", () => {
  expect(parseRing("LINESTRING (1.00004 2, 1.00001 2, -3.5 4.12346, 1 2)")).toEqual([
    [1, 2],
    [-3.5, 4.1235],
    [1, 2],
  ]);
});
