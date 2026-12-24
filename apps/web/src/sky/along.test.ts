import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { byPlace, sunAlong } from "./along.ts";
import type { Stretch } from "./outside.ts";
import type { SkyTable } from "./sky.ts";

/** Kind 0: open. Kind 1: walls 72° high all around. Kind 2: only trees that high. */
const kinds = (high: number[]) =>
  Float32Array.from({ length: 48 }, (_, i) => (high.includes(Math.floor(i / 16)) ? 72 : 0));
const sky: SkyTable = {
  tiles: "",
  solid: kinds([1]),
  trees: kinds([1, 2]),
  bounds: [5, 50, 10, 53],
  credit: "",
};
/** ~690 m to the east. */
const x = (part: number) => 7.62 + 0.01 * part;
const street = (from: number, to: number, kind: number, more: Partial<Stretch> = {}): Stretch => ({
  line: [
    [x(from), 51.95],
    [x(to), 51.95],
  ],
  c: kind,
  t: kind,
  ...more,
});
const shape: LngLat[] = [
  [x(0), 51.95],
  [x(0.31), 51.95],
  [x(1), 51.95],
];
const way = { shape, start: Date.parse("2027-03-20T11:00:00Z"), timeS: 600 };
const round = (s: ReturnType<typeof sunAlong>) =>
  s && [Math.round(s.sun * 10), Math.round(s.trees * 10)];

test("a way's shares of sun and trees", () => {
  const streets = [street(0, 0.5, 0), street(0.5, 0.7, 2), street(0.7, 1, 1)];
  expect(round(sunAlong(sky, byPlace(streets), way))).toEqual([5, 2]);
  // the other way round it is the same street
  const back = { ...way, shape: [...shape].reverse() };
  expect(round(sunAlong(sky, byPlace(streets), back))).toEqual([5, 2]);
});

test("streets that cross it, lie beside it or are a pavement don't count", () => {
  const crossing: Stretch = {
    line: [
      [x(0.5), 51.949],
      [x(0.5), 51.951],
    ],
    c: 1,
    t: 1,
  };
  const beside = street(0, 1, 1);
  beside.line = beside.line.map(([lon, lat]) => [lon, lat + 0.0002]);
  const streets = [crossing, beside, street(0, 1, 1, { s: 1 }), street(0, 1, 0)];
  expect(round(sunAlong(sky, byPlace(streets), way))).toEqual([10, 0]);
});

test("no share where too little is known, or once the sun is down", () => {
  expect(sunAlong(sky, byPlace([street(0, 0.7, 0)]), way)).toBeUndefined();
  const all = byPlace([street(0, 1, 0)]);
  expect(sunAlong(sky, all, { ...way, start: Date.parse("2027-03-20T17:35:00Z") })).toBeUndefined();
});
