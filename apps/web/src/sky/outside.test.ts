import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { hasStreetOutside, type Stretch, stretchAt, sunOutside } from "./outside.ts";
import type { SkyTable } from "./sky.ts";

/** A street going north at 7.63° east, ~14 m per 0.0002°. */
const STREET: LngLat[] = [
  [7.63, 51.96],
  [7.63, 51.961],
];
const EAST_HOUSE: LngLat = [7.6302, 51.9605];
const WEST_HOUSE: LngLat = [7.6298, 51.9605];

const middle: Stretch = { line: STREET, c: 0, t: 0, m: 1 };
const left: Stretch = { line: STREET, c: 1, t: 1, s: -1 };
const right: Stretch = { line: STREET, c: 2, t: 2, s: 1 };

test("a place gets the pavement on its side of the street", () => {
  for (const all of [
    [middle, left, right],
    [right, left, middle],
  ]) {
    expect(stretchAt(all, EAST_HOUSE)).toBe(right);
    expect(stretchAt(all, WEST_HOUSE)).toBe(left);
  }
  // the street the other way round: its right is the west side
  const back = { ...right, line: [...STREET].reverse() };
  expect(stretchAt([back], WEST_HOUSE)).toBe(back);
  expect(stretchAt([back], EAST_HOUSE)).toBeUndefined();
  // no pavement known on this side: the middle, and nothing from a street far away
  expect(stretchAt([middle, left], EAST_HOUSE)).toBe(middle);
  expect(stretchAt([middle, left, right], [7.632, 51.9605])).toBeUndefined();
});

/** Kind 0: open. Kind 1: 72° high except to the south-west. */
const kinds = Float32Array.from({ length: 32 }, (_, i) =>
  i < 16 || i === 26 || i === 27 ? 0 : 72,
);
const sky: SkyTable = {
  tiles: "",
  solid: kinds,
  trees: kinds,
  bounds: [5, 50, 10, 53],
  credit: "",
  credits: [],
};
const day = (iso: string) => Date.parse(iso);
const hours = (o: ReturnType<typeof sunOutside>) =>
  o?.sun.map(({ from, to }) => [from, to].map((at) => new Date(at).toISOString().slice(11, 16)));

test("the sun outside until sunset, and after it the next day's", () => {
  const open = { ...middle, m: undefined } as Stretch;
  const yard: Stretch = { line: STREET, c: 1, t: 1 };
  const morning = sunOutside(sky, open, EAST_HOUSE, day("2027-03-20T08:00:00Z"));
  // an open street: from now to sunset (the sun's centre at 0° at 17:39 UTC, without refraction)
  expect(hours(morning)).toEqual([["08:00", "17:30"]]);
  // the last minutes of it are not "no sun any more"
  const last = sunOutside(sky, open, EAST_HOUSE, day("2027-03-20T17:20:00Z"));
  expect(hours(last)).toEqual([["17:00", "17:30"]]);
  // open to the south-west (225° to 247.5°), the walls beside it falling off to there: by hand,
  // the sun is over them at 217° (13:38 UTC) and until 252° (16:05 UTC)
  const afternoon = sunOutside(sky, yard, EAST_HOUSE, day("2027-03-20T08:00:00Z"));
  expect(hours(afternoon)).toEqual([["13:30", "16:00"]]);
  const night = sunOutside(sky, open, EAST_HOUSE, day("2027-03-20T20:00:00Z"));
  expect(new Date(night?.day ?? 0).toISOString().slice(0, 10)).toBe("2027-03-21");
});

test("behind trees is not in the sun, but said", () => {
  const under: Stretch = { line: STREET, c: 0, t: 1 };
  const outside = sunOutside(sky, under, EAST_HOUSE, day("2027-03-20T08:00:00Z"));
  expect(outside?.trees).toBe(true);
  expect(hours(outside)?.[0]?.[0]?.slice(0, 2)).toBe("13");
  // a table of another build doesn't have this kind: nothing instead of a guess
  expect(sunOutside(sky, { ...under, c: 9 }, EAST_HOUSE, Date.now())).toBeUndefined();
});

test("a town has no one street outside, however it is mapped", () => {
  const at = (more: Partial<Place>) =>
    hasStreetOutside({ id: "x", name: "x", lngLat: EAST_HOUSE, ...more });
  const osm = { type: "node", id: 1 } as const;
  expect(at({})).toBe(true);
  expect(at({ osm, tags: {}, category: "amenity=cafe" })).toBe(true);
  expect(at({ category: "place=house", kind: "house" })).toBe(true);
  expect(at({ osm, tags: {}, category: "place=hamlet" })).toBe(false);
  expect(at({ kind: "district" })).toBe(false);
  expect(at({ category: "leisure=park", bbox: [7.62, 51.95, 7.63, 51.96] })).toBe(false);
  // a shared link, before the lookup says how large it is
  expect(at({ osm })).toBe(false);
});
