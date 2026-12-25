import { expect, it } from "vitest";
import type { SavedPlace } from "./saved.ts";
import { placesShown } from "./savedOnMap.ts";

const place = (id: string, more: Partial<SavedPlace> = {}): SavedPlace => ({
  id,
  name: id,
  lngLat: [6, 50],
  ...more,
});
const shown = (saved: SavedPlace[], hidden: string[] = []) =>
  placesShown(saved, hidden).map((s) => `${s.icon} ${s.name}`);

it("shows a place while one of its lists is on, with that list's icon", () => {
  const both = place("both", { list: "🏖️ Holiday", moreLists: ["🍽️ Food"] });
  const plain = place("plain", { list: "Köln", moreLists: ["🍽️ Food"] });
  const none = place("none");
  const saved = [both, plain, none];
  expect(shown(saved)).toEqual(["🏖️ both", "🍽️ plain", "⭐ none"]);
  expect(shown(saved, ["🏖️ Holiday"])).toEqual(["🍽️ both", "🍽️ plain", "⭐ none"]);
  expect(shown(saved, ["🍽️ Food", ""])).toEqual(["🏖️ both", "⭐ plain"]);
  expect(shown(saved, ["🏖️ Holiday", "🍽️ Food"])).toEqual(["⭐ plain", "⭐ none"]);
});

it("puts places with a label first, under the user's own word and icon", () => {
  const saved = [
    place("a"),
    place("home", { label: "home" }),
    place("Neumarkt 12", { ownLabel: "👵 Granny", list: "🏖️ Holiday" }),
    place("FitX", { ownLabel: "Gym", list: "💪 Sport" }),
  ];
  expect(shown(saved)).toEqual(["🏠 home", "👵 Granny", "💪 Gym", "⭐ a"]);
  // its label doesn't keep a place on the map when its lists are off
  expect(shown(saved, ["🏖️ Holiday"])).toEqual(["🏠 home", "💪 Gym", "⭐ a"]);
});
