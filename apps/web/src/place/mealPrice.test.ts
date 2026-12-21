import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { mealPrice, mealPrices } from "./mealPrice.ts";

it("keeps the same ranges, check dates and source revisions as Android", () => {
  const kotlin = readFileSync(
    new URL(
      "../../../android/app/src/main/java/org/openwebmap/app/core/place/MealPrice.kt",
      import.meta.url,
    ),
    "utf8",
  );
  const rows = Object.entries(mealPrices).map(
    ([id, [name, low, high, checked, revision]]) =>
      `"${id}" to MealPrice("${name}", ${low}..${high}, LocalDate.parse("${checked}"), ${revision}),`,
  );
  const android = kotlin
    .split("\n")
    .filter((line) => line.includes(" to MealPrice("))
    .map((line) => line.trim());
  expect(android.sort()).toEqual(rows.sort());
});

it("only shows a checked estimate for the same restaurant through its second anniversary", () => {
  const place: Place = {
    id: "N409812366",
    name: "Zum Kranz",
    category: "tourism=hotel",
    lngLat: [7.6598434, 47.606307],
    osm: { type: "node", id: 409812366 },
  };
  const lastDay = new Date(2028, 3, 2, 23, 59).getTime();
  expect(mealPrice(place, lastDay)).toMatchObject({ low: 25, high: 45, year: "2026" });
  expect(mealPrice(place, new Date(2028, 3, 3).getTime())).toBeUndefined();
  expect(mealPrice(place, new Date(2026, 3, 1).getTime())).toBeUndefined();
  expect(mealPrice({ ...place, name: "New tenant" }, lastDay)).toBeUndefined();
  expect(mealPrice({ ...place, osm: { type: "way", id: 409812366 } }, lastDay)).toBeUndefined();
});
