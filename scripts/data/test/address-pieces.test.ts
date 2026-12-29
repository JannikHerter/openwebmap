import { expect, test } from "vitest";
import { together } from "../../../engine/tools/address-lab/country.ts";

const boxes = [
  { w: 5, s: 49, e: 6, n: 50 },
  { w: 6, s: 49, e: 7, n: 50 },
];

/** The piece of each row. */
function pieces(rows: [string, number][]): number[] {
  const objects = together(boxes);
  for (const [id, lon] of rows) objects.note(id, [lon, 49.5]);
  return rows.map(([id, lon]) => objects.piece(id, [lon, 49.5]));
}

test("all rows about one object are in one piece, in any order", () => {
  const rows: [string, number][] = [
    ["N1", 5.999],
    ["N1", 6.001],
    ["N2", 6.001],
  ];
  expect(pieces(rows)).toEqual([0, 0, 1]);
  expect(pieces(rows.toReversed())).toEqual([1, 0, 0]);
});

test("far from a cut a row is where it is, and outside of all pieces nowhere", () => {
  expect(
    pieces([
      ["N1", 5.5],
      ["N2", 6.5],
      ["N3", 8],
    ]),
  ).toEqual([0, 1, -1]);
});
