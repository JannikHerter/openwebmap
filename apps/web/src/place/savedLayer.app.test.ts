// @vitest-environment page
import { expect, test } from "vitest";
import {
  type App,
  act,
  button,
  click,
  fill,
  openApp,
  press,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { straightRoutes } from "../test/router.ts";
import type { SavedPlace } from "./saved.ts";

const dom: SavedPlace = {
  id: "W4532022",
  name: "Kölner Dom",
  lngLat: [6.9583, 50.9413],
  list: "🏛️ Köln",
  moreLists: ["Must see"],
};
const cafe: SavedPlace = { id: "N1", name: "Café", lngLat: [6.95, 50.93], list: "🍽️ Food" };
const park: SavedPlace = { id: "W3", name: "Rheinpark", lngLat: [6.97, 50.94] };
const stored = { saved: [dom, cafe, park] };

/** What the map draws: "icon name". */
const drawn = (map: App["map"]) =>
  map
    .data("owm-saved")
    .map((f) => `${f.properties.icon.slice("owm-saved-".length)} ${f.properties.name}`);
/** A click on a place's icon, with a label of the map under it. */
async function clickOn(map: App["map"], name: string) {
  const feature = map.data("owm-saved").find((f) => f.properties.name === name);
  if (!feature) throw new Error(`${name} isn't drawn`);
  map.features = [
    { ...feature, layer: { id: "owm-saved" } },
    { ...feature, properties: { name: "Something else", kind: "cafe" }, layer: { id: "pois" } },
  ];
  await act(async () => map.pointer("click", feature.geometry.coordinates));
}

test("saved places are on the map, and a click opens the saved place itself", async () => {
  const { map } = await openApp("/", { stored });
  expect(drawn(map)).toEqual(["🏛️ Kölner Dom", "🍽️ Café", "⭐ Rheinpark"]);
  await clickOn(map, "Kölner Dom");
  const card = within(await screen.findByRole("article", { name: "Kölner Dom" }));
  card.getByRole("button", { name: "Saved" });
  // unsaved: off the map too
  await click(card.getByRole("button", { name: "Saved" }));
  expect(drawn(map)).toEqual(["🍽️ Café", "⭐ Rheinpark"]);
});

test("each list has a switch, which follows its new name", async () => {
  const { map } = await openApp("/", { stored });
  await click(screen.getAllByRole("button", { name: "Saved places" })[0]);
  const eye = (name: string) => button(`“${name}” on the map`);
  expect(
    (await screen.findByRole("button", { name: "“Food” on the map" })).getAttribute("aria-pressed"),
  ).toBe("true");
  await click(eye("Food"));
  await click(eye("Not on a list"));
  expect(drawn(map)).toEqual(["🏛️ Kölner Dom"]);
  // still on through its other list
  await click(eye("Köln"));
  expect(drawn(map)).toEqual(["⭐ Kölner Dom"]);

  await click(button(/^Food/));
  await click(button("Rename"));
  await fill(screen.getByRole("textbox", { name: "Name" }), "Restaurants");
  await click(button("Save"));
  expect(button("On the map").getAttribute("aria-pressed")).toBe("false");
  expect(drawn(map)).toEqual(["⭐ Kölner Dom"]);
  // an open list is drawn from any zoom on, and "zoom" switches it on
  expect(map.getLayer("owm-saved").minzoom).toBe(0);
  await click(button("Zoom to the places"));
  expect(drawn(map)).toEqual(["⭐ Kölner Dom", "🍽️ Café"]);
  expect(map.moves.at(-1)?.kind).toBe("fitted");
  await click(button("Back"));
  expect(map.getLayer("owm-saved").minzoom).toBe(10);
});

test("Undo restores a hidden list, but a new list with its name starts on the map", async () => {
  const saved = [dom, { ...cafe, list: "Must see" }, park];
  const { map } = await openApp("/", {
    stored: { saved, "hidden-lists": ["🏛️ Köln"] },
    now: "2026-12-25T12:00:00Z",
  });
  const remove = async () => {
    await click(button("Delete list"));
    await click(button("Delete the list and its places"));
    await screen.findByRole("button", { name: "Settings" });
  };
  await click(button("Must see"));
  await click(await screen.findByRole("button", { name: "On the map" }));
  expect(drawn(map)).toEqual(["⭐ Rheinpark"]);
  await remove();
  await click(button("Undo"));
  expect(drawn(map)).toEqual(["⭐ Rheinpark"]);
  await click(button("Must see"));
  expect(
    (await screen.findByRole("button", { name: "On the map" })).getAttribute("aria-pressed"),
  ).toBe("false");
  await remove();
  await click(within(screen.getByRole("status")).getByRole("button", { name: "Close" }));
  await clickOn(map, "Rheinpark");
  await click(await screen.findByRole("button", { name: "New list" }));
  await fill(screen.getByRole("textbox", { name: "New list" }), "Must see");
  await press("Enter");
  expect(button("Must see").getAttribute("aria-pressed")).toBe("true");
  expect(drawn(map)).toEqual(["⭐ Rheinpark"]);
  expect(drawn((await openApp("/", { keepStorage: true })).map)).toEqual(["⭐ Rheinpark"]);
});

test("in directions a click on a saved place fills the empty field with it", async () => {
  const { map } = await openApp("/", { stored });
  await click(button("Directions"));
  await clickOn(map, "Café");
  expect(screen.getAllByRole<HTMLInputElement>("combobox").map((i) => i.value)).toContain("Café");
});

test("over a planned trip a click on a saved place opens its small card, also from a whole one", async () => {
  const { map, $ } = await openApp(
    "/?dir=13.38,52.51;13.42,52.51&names=Origin|Destination&mode=auto#map=12/52.51/13.4",
    { stored, routes: straightRoutes() },
  );
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  const card = () => $(".trip-card h2")?.textContent;
  await clickOn(map, "Café");
  expect(card()).toBe("Café");
  await click(button("Details"));
  await waitFor(() => expect($(".trip-card")).toBeNull());
  await clickOn(map, "Kölner Dom");
  await waitFor(() => expect(card()).toBe("Kölner Dom"));
  // the trip is still beside it
  expect($(".route-summary")).not.toBeNull();
  expect(new URL(location.href).searchParams.get("names")).toBe("Origin|Destination");
});
