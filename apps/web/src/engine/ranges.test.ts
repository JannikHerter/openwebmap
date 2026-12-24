import { expect, test } from "vitest";
import { without } from "./ranges.ts";

const range = (from: number, to: number) => ({ offset: from, length: to - from });

test("only what isn't on its way is loaded", () => {
  const r = range(100, 200);
  expect(without(r, [])).toEqual([r]);
  expect(without(r, [range(0, 100), range(200, 300)])).toEqual([r]);
  expect(without(r, [range(100, 200)])).toEqual([]);
  expect(without(r, [range(0, 500)])).toEqual([]);
  expect(without(r, [range(50, 120)])).toEqual([range(120, 200)]);
  expect(without(r, [range(180, 300)])).toEqual([range(100, 180)]);
  // in any order, over one another
  expect(without(r, [range(150, 160), range(110, 120), range(115, 130)])).toEqual([
    range(100, 110),
    range(130, 150),
    range(160, 200),
  ]);
});
