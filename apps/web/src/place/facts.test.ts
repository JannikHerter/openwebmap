import type { PlaceFact } from "@openwebmap/shared";
import { expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { cardFacts, factValue } from "./facts.ts";

const text = (fact: PlaceFact, units: "kilometres" | "miles" = "kilometres") =>
  factValue(fact, units).replace(/\s/g, " ");

// the same cases as Android's FactsTest.kt
it.each([
  [{ id: "population", value: 1024621, year: 2024 }, "1,024,621 (2024)", undefined],
  [{ id: "elevation", value: 2962.06 }, "2,962 m", "9,718 ft"],
  [{ id: "height", value: 4.52 }, "4.5 m", "15 ft"],
  [{ id: "length", value: 144.5 }, "145 m", "474 ft"],
  [{ id: "length", value: 7845 }, "7.8 km", "4.9 mi"],
  [{ id: "length", value: 1_233_000 }, "1,233 km", "766 mi"],
  [{ id: "area", value: 405.01e6 }, "405 km²", "156 mi²"],
  [{ id: "area", value: 3.4e6 }, "3.4 km²", "1.3 mi²"],
  [{ id: "area", value: 250_000 }, "25 ha", "61.8 ac"],
  [{ id: "area", value: 800 }, "800 m²", "0.2 ac"],
  [{ id: "opened", value: 1889 }, "1889", "1889"],
  [{ id: "began", value: 1870, precision: "decade" }, "1870s", undefined],
  [{ id: "began", value: 1, precision: "century" }, "1st century", undefined],
  [{ id: "began", value: 12, precision: "century" }, "12th century", undefined],
  [{ id: "began", value: 13, precision: "century" }, "13th century", undefined],
  [{ id: "began", value: 21, precision: "century" }, "21st century", undefined],
] as Array<[PlaceFact, string, string | undefined]>)("shows %o as %s", (fact, metric, imperial) => {
  expect(text(fact)).toBe(metric);
  if (imperial) expect(text(fact, "miles")).toBe(imperial);
});

it("takes the elevation of what people climb to from OSM", () => {
  const place = (category: string, ele: string) =>
    ({ id: "x", name: "x", lngLat: [0, 0], category, tags: { ele } }) as Place;
  const known = {
    url: "",
    items: [
      { id: "elevation" as const, value: 2960 },
      { id: "prominence" as const, value: 1746 },
    ],
  };
  const values = (p: Place) => cardFacts(p, known).map((f) => f.value);
  expect(values(place("natural=peak", "2962.1 m"))).toEqual([2962.1, 1746]);
  expect(values(place("natural=peak", "2962,1"))).toEqual([2962.1, 1746]);
  // no number, two numbers: Wikidata's
  for (const ele of ["high", "12;13", ""])
    expect(values(place("natural=peak", ele))).toEqual([2960, 1746]);
  // a bus stop's elevation is nobody's question
  expect(cardFacts(place("highway=bus_stop", "50"), undefined)).toEqual([]);
});
