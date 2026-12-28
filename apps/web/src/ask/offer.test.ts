import { expect, test } from "vitest";
import type { Place } from "../search/photon.ts";
import { isQuestion, offersAsk } from "./offer.ts";

const found = (name: string, address?: string): Place => ({
  id: "N1",
  name,
  lngLat: [10, 48],
  ...(address ? { address } : {}),
});

test.each([
  "Quiet, vegan, under €15, open Sunday",
  "ein ruhiges Café mit Wickeltisch",
  "A playground near a café with a changing table, on the way to my mother",
  "Where can I eat something warm at 11 pm",
  "Wo gibt es Käsespätzle?",
  "où manger végétalien ce soir",
  "أين أجد مقهى هادئًا؟",
])("words the search doesn't understand are offered to the map: %s", (text) => {
  expect(offersAsk(text, [])).toBe(true);
});

test.each([
  // one word is a name or a category
  "Berghain",
  "restaurant",
  // the search answers these itself
  "open pharmacy",
  "restaurants near me",
])("what the search is for isn't: %s", (text) => {
  expect(offersAsk(text, [])).toBe(false);
});

test("a found place's name or address isn't a question", () => {
  const dom = found("Kölner Dom", "Domkloster 4, 50667 Köln");
  expect(offersAsk("Kölner Dom", [dom])).toBe(false);
  expect(offersAsk("kölner d", [dom])).toBe(false);
  expect(offersAsk("Kölner Dom Domkloster", [dom])).toBe(false);
  expect(offersAsk("Kölner Dom quiet", [dom])).toBe(true);
});

test("a question mark or a question word makes a question", () => {
  expect(isQuestion("vegan?")).toBe(true);
  expect(isQuestion("which bakery opens first")).toBe(true);
  expect(isQuestion("Isartor")).toBe(false);
  expect(isQuestion("Can Mustafa")).toBe(false);
});

test("what is longer than the service reads isn't offered", () => {
  const long = "Wo gibt es Käsespätzle? ".repeat(20);
  expect(isQuestion(long)).toBe(true);
  expect(offersAsk(long, [])).toBe(false);
});
