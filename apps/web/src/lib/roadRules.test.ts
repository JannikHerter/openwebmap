import { expect, it } from "vitest";
import { signsInMph, toMph } from "./roadRules.ts";

it("knows where the signs say miles per hour", () => {
  expect(["gb", "im", "je", "gg"].every(signsInMph)).toBe(true);
  expect(["ie", "mt", "cy", "de", undefined].some(signsInMph)).toBe(false);
});

it("gives the number on the sign back, whichever way the router rounded it", () => {
  const signs = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70];
  expect(signs.map((mph) => toMph(Math.round(mph * 1.609344)))).toEqual(signs);
  expect(signs.map((mph) => toMph(Math.floor(mph * 1.609344)))).toEqual(signs);
});
