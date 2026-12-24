import { ASK_ROUTE_MAX } from "@openwebmap/shared/ask";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import type { SavedPlace } from "../place/saved.ts";
import type { Bounds } from "../search/pivot.ts";
import { alongWay, aroundView } from "./around.ts";
import { isMeant, ownWords, savedFor } from "./ownWords.ts";

const saved = (id: string, name: string, extra: Partial<SavedPlace> = {}): SavedPlace => ({
  id,
  name,
  lngLat: [10, 48],
  ...extra,
});

test.each([
  ["my mother", "mother"],
  ["zu meiner Mutter", "mutter"],
  ["my mother's", "mother"],
  ["Oma", "oma"],
  ["chez mamie", "mamie"],
  ["annem", "annem"],
  ["home", "home"],
  ["nach Hause", "hause"],
])("the user's own words for a place: %s", (text, words) => {
  expect(ownWords(text)).toEqual({ words, own: true });
});

test.each(["Ulm", "the Minster", "Hauptbahnhof", "Den Haag", "La Rochelle"])(
  "a place anyone can look up: %s",
  (text) => {
    expect(ownWords(text).own).toBe(false);
  },
);

test("home, work, a name, a list and a note are found among the saved places", () => {
  const home = saved("1", "Lindenweg 3", { label: "home" });
  const work = saved("2", "Turmstraße 9", { label: "work" });
  const mother = saved("3", "Mother", { list: "Family" });
  const aunt = saved("4", "Seeblick 1", { list: "Family", note: "my aunt Ida lives here" });
  const all = [home, work, mother, aunt];
  const ids = (text: string) => savedFor(text, all).among.map((p) => p.id);
  expect(ids("nach Hause")).toEqual(["1"]);
  expect(ids("my office")).toEqual(["2"]);
  expect(ids("my mother")).toEqual(["3"]);
  expect(ids("my aunt")).toEqual(["4"]);
  expect(ids("family")).toEqual(["3", "4"]);
  // a town, not the note that happens to say so
  expect(savedFor("Ulm", [saved("5", "Bakery", { note: "the best in Ulm" })]).among).toEqual([]);
  expect(ids("my dentist")).toEqual([]);
  // the user's name for it, or only a word in it, which they are asked about
  expect(savedFor("my mother", all).sure).toBe(true);
  expect(savedFor("mir nach Hause", all)).toEqual({ among: [home], sure: true });
  for (const [text, name] of [
    ["my house", "Opera House"],
    ["work", "Work of Bread"],
    ["my hotel", "Hotel Adler"],
  ] as const)
    expect(savedFor(text, [saved("6", name)]), text).toMatchObject({
      among: [{ id: "6" }],
      sure: false,
    });
});

const AREA: Bounds = [9.9, 48.3, 10.1, 48.5];
const view = (center: [number, number], bounds: Bounds) =>
  ({ center, bounds, zoom: 12 }) as Parameters<typeof aroundView>[0];

test("the map in view is looked at around its middle, no more exactly than needed", () => {
  const { around, radiusM } = aroundView(
    view([10.012345678, 48.401234567], [9.95, 48.36, 10.07, 48.44]),
    AREA,
    undefined,
  );
  expect(around).toEqual([10.0123, 48.4012]);
  expect(radiusM).toBeGreaterThan(5_000);
  expect(radiusM).toBeLessThan(8_000);
});

test("a view that only touches the area is looked at where there are facts", () => {
  const { around } = aroundView(view([10.3, 48.4], [10.0, 48.3, 10.6, 48.5]), AREA, undefined);
  expect(around).toEqual([10.05, 48.4]);
});

test("how far off a way still is on it depends on how long the way is", () => {
  const way = (km: number): [number, number][] => [
    [10, 48],
    [10, 48 + km / 111.2],
  ];
  expect(alongWay(way(1), "auto").withinM).toBe(300);
  expect(alongWay(way(8), "auto").withinM).toBeGreaterThan(700);
  expect(alongWay(way(8), "auto").withinM).toBeLessThan(900);
  expect(alongWay(way(300), "auto").withinM).toBe(1500);
  expect(alongWay(way(300), "pedestrian").withinM).toBe(400);
});

test("a long way is cut down to what the service reads, with both its ends", () => {
  const line = Array.from({ length: 20_000 }, (_, i): [number, number] => [
    7 + i / 3000,
    50 + Math.sin(i / 700) / 10,
  ]);
  const { polyline } = alongWay(line, "auto");
  expect(polyline.length).toBeLessThanOrEqual(ASK_ROUTE_MAX);
  const kept = decodePolyline(polyline, 6);
  expect(kept[0]).toEqual(line[0]);
  expect(kept.at(-1)?.[0]).toBeCloseTo(line.at(-1)?.[0] ?? 0, 5);
});

test.each([
  // [asked for, what the search found, whether that is it]
  ["munich", { name: "München", kind: "city" }, true],
  ["main station", { name: "Ulm Hauptbahnhof", category: "railway=station" }, true],
  ["münster", { name: "Ulmer Münster", category: "amenity=place_of_worship" }, true],
  ["söflingen", { name: "Söflingen", kind: "district" }, true],
  ["lindenweg 3", { name: "Lindenweg 3", kind: "house", address: "89077 Ulm" }, true],
  ["krone", { name: "Krone", category: "amenity=restaurant" }, true],
  ["fancy", { name: "Fancy Nails", category: "shop=beauty" }, false],
  ["weihnachtstag", { name: "Weihnachtsgasse", kind: "street" }, false],
  ["fußnähe", { name: "Fußbergweg", kind: "street" }, false],
] as const)("whether the search found what was meant: %s", (words, found, meant) => {
  expect(isMeant({ id: "1", lngLat: [10, 48], ...found }, words)).toBe(meant);
});
