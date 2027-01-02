// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import { parsePlaces } from "../importer/geojson.ts";
import { mergePlaces, toGeoJSON } from "../lib/exchange.ts";
import { act, box, button, click, fill, openApp, option, screen } from "../test/app.tsx";
import { catchDownloads } from "../test/downloads.ts";
import { MAX_SAVED, type SavedPlace } from "./saved.ts";

const DOM = "/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom";
const places = (n: number, list?: string): SavedPlace[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    name: `P${i}`,
    lngLat: [6.95, 50.94],
    ...(list ? { list } : {}),
  }));
const saved = (): SavedPlace[] => JSON.parse(localStorage.getItem("owm:saved") ?? "[]");

const cathedral = {
  geometry: { type: "Point", coordinates: [6.958138, 50.9413035] },
  properties: { name: "Kölner Dom", osm_type: "W", osm_id: 4532022, extra: { wikidata: "Q4176" } },
};
const routes = { "/api/search/api": { features: [cathedral] } };
const note = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });

async function findCathedral() {
  await fill(box("Search places and addresses"), "Kölner Dom");
  await click(await option(/Kölner Dom/));
  await screen.findByRole("article", { name: "Kölner Dom" });
}

test("a place saved from search keeps its star and note when its link reopens", async () => {
  await openApp("/", { routes });
  await findCathedral();
  await click(button("Save"));
  await fill(note(), "South tower");
  await act(async () => note().blur());
  expect(saved()).toMatchObject([{ id: "W4532022", note: "South tower" }]);
  expect(new URL(location.href).searchParams.get("osm")).toBe("w4532022");

  await openApp(location.href, { keepStorage: true, routes });
  expect(button("Saved").getAttribute("aria-pressed")).toBe("true");
  expect(note().value).toBe("South tower");
  await fill(note(), "North tower");
  await click(button("Home"));
  expect(saved()).toMatchObject([{ id: "W4532022", note: "North tower", label: "home" }]);
  // Keep Undo available while the test saves the place again on a busy machine.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await click(button("Saved"));
  expect(saved()).toEqual([]);
  await click(button("Save"));
  await click(button("Undo"));
  expect(saved()).toMatchObject([{ id: "w4532022", note: "North tower", label: "home" }]);
  expect(note().value).toBe("North tower");
});

test("search recognises the place restored from a GeoJSON backup", async () => {
  const backup = toGeoJSON([
    {
      id: "W4532022",
      name: "Cologne Cathedral",
      lngLat: [6.958138, 50.9413035],
      osm: { type: "way", id: 4532022 },
      note: "Meet here",
      list: "Trip",
    },
  ]);
  const restored = mergePlaces([], parsePlaces(backup)).saved;
  await openApp("/", { routes, stored: { saved: restored } });
  await findCathedral();
  expect(button("Saved").getAttribute("aria-pressed")).toBe("true");
  expect(note().value).toBe("Meet here");
  await click(button("Trip"));
  expect(saved()).toMatchObject([{ id: "w4532022", note: "Meet here" }]);
  expect(saved()[0]).not.toHaveProperty("list");
});

/** `navigator.storage.persist`, as Chrome answers a site it doesn't know yet. */
function storageManager() {
  const persist = vi.fn(async () => false);
  Object.defineProperty(navigator, "storage", { configurable: true, value: { persist } });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "storage"));
  return persist;
}

test("a full list takes no new place, says so, and loses none", async () => {
  const mine = places(MAX_SAVED);
  await openApp(DOM, { stored: { saved: mine } });
  await click(button("Save"));
  expect(screen.getByRole("alert").textContent).toContain("you already have 3000 saved places");
  expect(button("Save").getAttribute("aria-pressed")).toBe("false");
  // home would save it too
  await click(button("Close"));
  expect(screen.queryByRole("alert")).toBeNull();
  await click(button("Home"));
  expect(screen.getByRole("alert").textContent).toContain("Not saved");
  expect(saved()).toEqual(mine);
});

test("a place the browser doesn't store isn't shown as saved", async () => {
  await openApp(DOM, { stored: { saved: places(1) } });
  const setItem = localStorage.setItem.bind(localStorage);
  const full = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === "owm:saved") throw new DOMException("full", "QuotaExceededError");
    setItem(key, value);
  });
  await click(button("Save"));
  expect(screen.getByRole("alert").textContent).toContain("this browser's storage is full");
  expect(button("Save").getAttribute("aria-pressed")).toBe("false");
  expect(saved()).toEqual(places(1));
  // room again: saved, and the message is gone
  full.mockRestore();
  await click(button("Save"));
  expect(button("Saved")).not.toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the first saved place asks the browser to keep the storage, the next ones don't", async () => {
  await openApp(DOM);
  const persist = storageManager();
  await click(button("Save"));
  expect(persist).toHaveBeenCalledTimes(1);
  await click(button("Saved"));
  await click(button("Save"));
  expect(persist).toHaveBeenCalledTimes(1);
  // (not a browser that deletes them: no warning)
  expect(screen.queryByText(/This browser can delete/)).toBeNull();
});

test("where the browser deletes unvisited sites, a backup is offered once", async () => {
  await openApp(DOM, { stored: { saved: places(2) } });
  vi.stubGlobal("GestureEvent", class {});
  onTestFinished(() => void vi.unstubAllGlobals());
  const files = catchDownloads();
  await click(button("Save"));
  expect(screen.getByText(/This browser can delete your saved places/)).not.toBeNull();
  await click(button("Export saved places (GeoJSON)"));
  expect(JSON.parse((await files[0]?.blob.text()) ?? "").features).toHaveLength(3);
  expect(screen.queryByText(/This browser can delete/)).toBeNull();
  await click(button("Saved"));
  await click(button("Save"));
  expect(screen.queryByText(/This browser can delete/)).toBeNull();
});

test("long lists open in parts, on the home screen and in the search", async () => {
  const { $$ } = await openApp("/", { stored: { saved: places(110, "Trip") } });
  const rows = () => $$(".home .place-list li").length;
  expect(rows()).toBe(50);
  await click(button("Show more (60)"));
  expect(rows()).toBe(110);

  await fill(box("Search places and addresses"), "trip");
  const found = () => $$("[role=option]").filter((o) => /P\d/.test(o.textContent)).length;
  const more = await option("Show more (10)");
  expect(found()).toBe(100);
  await click(more);
  expect(found()).toBe(110);
});

test("a list too long for a link says so instead of losing places on the way", async () => {
  const { $ } = await openApp("/", { stored: { saved: places(201, "Trip") } });
  await click(button("Share “Trip”"));
  expect($(".share-list-dialog")?.textContent).toContain("a link holds 200 at most");
  expect($(".share-list-dialog")?.dataset.url).toBeUndefined();
  expect(button("Copy link")).toHaveProperty("disabled", true);
});
