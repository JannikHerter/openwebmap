// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import { box, button, click, fill, openApp, option, screen } from "../test/app.tsx";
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
  const { $$ } = await openApp("/", { stored: { saved: places(320, "Trip") } });
  const rows = () => $$(".home .place-list li").length;
  expect(rows()).toBe(50);
  await click(button("Show more (270)"));
  expect(rows()).toBe(250);
  await click(button("Show more (70)"));
  expect(rows()).toBe(320);

  await fill(box("Search places and addresses"), "trip");
  await click(await option("Show more (220)"));
  await click(await option("Show more (20)"));
  expect(screen.getAllByRole("option", { name: /^P\d/ })).toHaveLength(320);
});

test("a list too long for a link says so instead of losing places on the way", async () => {
  const { $ } = await openApp("/", { stored: { saved: places(201, "Trip") } });
  await click(button("Share “Trip”"));
  expect($(".share-list-dialog")?.textContent).toContain("a link holds 200 at most");
  expect($(".share-list-dialog")?.dataset.url).toBeUndefined();
  expect(button("Copy link")).toHaveProperty("disabled", true);
});
