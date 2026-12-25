import { expect, it } from "vitest";
import { crownM, treeOf } from "./trees.ts";

const node = (tags: string, at = "x16.37 y48.2") => treeOf(`n1 T${tags} ${at}`);

it("draws a tree where it is mapped, with a crown only when its size is mapped", () => {
  expect(node("natural=tree,height=12")).toEqual({
    layer: "trees",
    geojson: {
      type: "Feature",
      geometry: { type: "Point", coordinates: [16.37, 48.2] },
      properties: {},
    },
  });
  // 8 m wide: 4 m of radius, 6 on the Mercator map at 48° north
  expect(node("natural=tree,diameter_crown=8")?.geojson.properties).toEqual({ r: 6 });
  expect(node("natural=tree,diameter_crown=8", "x10 y0.001")?.geojson.properties).toEqual({ r: 4 });
});

it("reads metres only, and no typing errors", () => {
  expect(["8", "8 m", "8.5", "8,5m"].map(crownM)).toEqual([8, 8, 8.5, 8.5]);
  expect([undefined, "", "0", "-3", "5-10", "20'", "800", "big"].map(crownM)).toEqual(
    Array(8).fill(undefined),
  );
});

it("keeps a tree row as a line: nobody mapped how many trees it has", () => {
  expect(treeOf("w5 Tnatural=tree_row Nn1x7.1y46.2,n2,n3x7.2y46.3")).toEqual({
    layer: "rows",
    geojson: {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [7.1, 46.2],
          [7.2, 46.3],
        ],
      },
      properties: {},
    },
  });
  expect(treeOf("w5 Tnatural=tree_row Nn1x7.1y46.2,n2")).toBeUndefined();
});

it("draws no other things of nature", () => {
  expect(node("natural=tree_stump")).toBeUndefined();
  expect(node("natural=tree", "x y")).toBeUndefined();
  expect(treeOf("w5 Tnatural=wood Nn1x7.1y46.2,n2x7y46")).toBeUndefined();
  expect(treeOf("w5 T Nn1x7.1y46.2,n2x7y46")).toBeUndefined();
});
