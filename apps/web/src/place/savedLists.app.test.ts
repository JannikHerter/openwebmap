// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  box,
  button,
  click,
  fill,
  goBack,
  openApp,
  option,
  press,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import type { SavedPlace } from "./saved.ts";

const DOM = "/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom";
const dom: SavedPlace = {
  id: "pin:6.958300,50.941300",
  name: "Kölner Dom",
  lngLat: [6.9583, 50.9413],
};
const places = (n: number, list: string): SavedPlace[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    name: `P${i}`,
    lngLat: [6.95, 50.94],
    list,
  }));
const saved = (): SavedPlace[] => JSON.parse(localStorage.getItem("owm:saved") ?? "[]");
/** "name | list | list" of each saved place. */
const summary = () =>
  saved().map((p) => [p.name, ...(p.list ? [p.list] : []), ...(p.moreLists ?? [])].join(" | "));

test("a place goes on several lists and gets the user's own label on its card", async () => {
  await openApp(DOM, { stored: { saved: places(1, "🍽️ Food") } });
  await click(button("Own label"));
  await fill(screen.getByRole("textbox", { name: "Own label" }), "🏋️ Gym");
  await press("Enter");
  // the label saves the place, as home does
  expect(document.activeElement).toBe(button("🏋️ Gym"));
  const lists = within(screen.getByRole("group", { name: "Lists" }));
  const newList = async (name: string, key: string) => {
    await click(lists.getByRole("button", { name: "New list" }));
    await fill(lists.getByRole("textbox", { name: "New list" }), name);
    await press(key);
  };
  await click(lists.getByRole("button", { name: "🍽️ Food" }));
  await newList(" Köln ", "Enter");
  expect(summary()).toEqual(["Kölner Dom | 🍽️ Food | Köln", "P0 | 🍽️ Food"]);
  await click(lists.getByRole("button", { name: "🍽️ Food" }));
  await newList("food", "Escape");
  expect(summary()[0]).toBe("Kölner Dom | Köln");
  // the words of a list are enough to mean it
  await newList("food", "Enter");
  expect(summary()[0]).toBe("Kölner Dom | Köln | 🍽️ Food");
  // one label: home takes the place of the own one
  await click(button("Home"));
  expect(saved()[0]).toMatchObject({ label: "home" });
  expect(saved()[0]).not.toHaveProperty("ownLabel");

  // no longer saved, it comes back with all of it
  await click(button("Saved"));
  expect(summary()).toEqual(["P0 | 🍽️ Food"]);
  await click(button("Undo"));
  expect(summary()[0]).toBe("Kölner Dom | Köln | 🍽️ Food");
});

test("the own label is a shortcut on the home screen and finds the place", async () => {
  const { $ } = await openApp("/", { stored: { saved: [{ ...dom, ownLabel: "👵 Granny" }] } });
  expect($(".shortcuts")?.textContent).toContain("Granny");
  await fill(box("Search places and addresses"), "granny");
  expect((await option(/Kölner Dom/)).textContent).toContain("👵 Granny");
});

test("typing istanbul finds every place on the İstanbul list", async () => {
  const mine = places(4, "⭐ İstanbul");
  await openApp("/", { stored: { language: "tr", saved: mine } });
  await fill(box("Yer ve adres ara"), "istanbul");
  await option(/P3/);
});

test("typing istanbul on a second place reuses İstanbul", async () => {
  await openApp(DOM, { stored: { language: "tr", saved: places(1, "İstanbul") } });
  await click(button("Kaydet"));
  await click(button("Yeni liste"));
  await fill(screen.getByRole("textbox", { name: "Yeni liste" }), "istanbul");
  await press("Enter");
  expect(summary()).toEqual(["Kölner Dom | İstanbul", "P0 | İstanbul"]);
});

test("the search offers a place on several lists once, and leaves room for others", async () => {
  const [first, ...others] = places(3, "Food");
  const mine = [{ ...first, moreLists: ["Köln", "Berlin"] }, ...others];
  const { $$ } = await openApp("/", { stored: { saved: mine } });
  await fill(box("Search places and addresses"), "food");
  await option(/P2/);
  const offered = $$('[role="option"]').map((o: Element) => o.textContent?.match(/P\d/)?.[0]);
  expect(offered.filter(Boolean)).toEqual(["P0", "P1", "P2"]);
});

test("a place saved again is without its old lists until Undo brings them back", async () => {
  const mine = [{ ...dom, list: "Köln", moreLists: ["Food"], ownLabel: "Tower", note: "Early" }];
  await openApp("/", { stored: { saved: mine } });
  await fill(box("Search places and addresses"), "tower");
  await click(await option(/Kölner Dom/));
  const savedButton = await screen.findByRole("button", { name: "Saved" });
  // On a busy machine Undo can expire while the test saves the place again.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await click(savedButton);
  expect(saved()).toEqual([]);
  await click(button("Save"));
  expect(saved()).toEqual([dom]);
  await click(button("Undo"));
  expect(saved()).toEqual(mine);
});

test("on a phone: all lists, one of them, a place of it, and back", async () => {
  const mine = [
    ...places(2, "🍽️ Food"),
    { ...dom, list: "Köln", moreLists: ["🍽️ Food"], note: "Tower" },
  ];
  await openApp("/", { stored: { saved: mine }, mobile: true });
  await click(button("Saved places"));
  await click(await screen.findByRole("button", { name: /Food.*3 places/ }));
  await click(await screen.findByRole("button", { name: /Kölner Dom.*Tower/ }));
  await screen.findByRole("article", { name: "Kölner Dom" });
  await click(button("Back"));
  await screen.findByRole("button", { name: "Rename" });
  await goBack();
  await screen.findByRole("button", { name: /Köln.*1 place/ });
  await goBack();
  expect(button("Settings")).not.toBeNull();
});

test("a list gets a new name and icon, and two become one", async () => {
  const mine = [...places(2, "Food"), { ...dom, list: "Köln" }];
  await openApp("/", { stored: { saved: mine } });
  await click(button("Food"));
  await click(await screen.findByRole("button", { name: "Rename" }));
  await fill(screen.getByRole("textbox", { name: "Name" }), "Restaurants");
  await click(button("🍽️"));
  await click(button("Save"));
  expect(summary()).toEqual(["P0 | 🍽️ Restaurants", "P1 | 🍽️ Restaurants", "Kölner Dom | Köln"]);
  screen.getByRole("heading", { name: "Restaurants" });
  await click(button("Rename"));
  await fill(screen.getByRole("textbox", { name: "Name" }), "köln");
  await click(button("No icon"));
  await click(button("Save"));
  expect(summary()).toEqual(["P0 | Köln", "P1 | Köln", "Kölner Dom | Köln"]);
  screen.getByText("“Restaurants” is now part of “Köln”.");
  await click(button("Undo"));
  expect(summary()[0]).toBe("P0 | 🍽️ Restaurants");
});

test("undoing a deletion keeps a new icon on the other list of a shared place", async () => {
  const mine = [...places(1, "Köln"), { ...dom, list: "Sights", moreLists: ["Köln"] }];
  await openApp("/", { stored: { saved: mine }, now: "2026-12-25T12:00:00Z" });
  await click(button("Sights"));
  await click(await screen.findByRole("button", { name: "Delete list" }));
  await click(button("Delete the list, keep its places"));
  await click(await screen.findByRole("button", { name: "Köln" }));
  await click(await screen.findByRole("button", { name: "Rename" }));
  await click(button("🏛️"));
  await click(button("Save"));
  expect(summary()).toEqual(["P0 | 🏛️ Köln", "Kölner Dom | 🏛️ Köln"]);
  screen.getByText("List “Sights” deleted.");
  await click(button("Undo"));
  expect(summary()).toEqual(["P0 | 🏛️ Köln", "Kölner Dom | Sights | 🏛️ Köln"]);
});

test("a list is deleted with or without its places, and comes back with Undo", async () => {
  const mine = [...places(2, "Food"), { ...dom, list: "Food", moreLists: ["Köln"] }];
  const { $$ } = await openApp("/", { stored: { saved: mine }, now: "2026-12-25T12:00:00Z" });
  const deleteList = async (how: string) => {
    await click(button("Food"));
    await click(await screen.findByRole("button", { name: "Delete list" }));
    await click(button(how));
    screen.getByText("List “Food” deleted.");
    // back on the home screen
    await screen.findByRole("button", { name: "Settings" });
  };
  await deleteList("Delete the list, keep its places");
  expect(summary()).toEqual(["P0", "P1", "Kölner Dom | Köln"]);
  await click(button("Undo"));
  expect(saved()).toEqual(mine);

  await deleteList("Delete the list and its places");
  expect(summary()).toEqual(["Kölner Dom | Köln"]);
  await click(button("Undo"));
  expect(saved()).toEqual(mine);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

  // one place off the list; the offer to undo goes away by itself
  await click($$('[aria-label="Remove P1"]')[0]);
  screen.getByText("P1 removed.");
  await click($$('[aria-label="Remove Kölner Dom"]')[0]);
  screen.getByText("Kölner Dom is no longer on “Food”.");
  await tick(11_000);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
  expect(summary()).toEqual(["P0 | Food", "Kölner Dom | Köln"]);
});
