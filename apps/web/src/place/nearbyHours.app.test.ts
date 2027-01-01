// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import {
  act,
  button,
  change,
  click,
  openApp,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";

const HOURS = [
  "Mo-Fr 09:00-13:00,16:00-18:00",
  "Mo-Fr 13:00-17:00",
  // for these two the opening_hours library is loaded
  "Mo-Fr 09:00-13:00,16:00-18:00; PH off",
  "Mo-Fr 09:00-17:00; Dec-Feb Mo-Fr 14:00-17:00",
];

/** Four shops with hours and one without, while the hours library is held back. */
async function supermarkets() {
  let settle: (loads: boolean) => void = () => {};
  const loads = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const asked = vi.fn();
  vi.doMock("opening_hours", async (original) => {
    asked();
    if (!(await loads)) throw new Error("the download failed");
    return original();
  });
  onTestFinished(() => void vi.doUnmock("opening_hours"));
  const features = [...HOURS, undefined].map((opening_hours, i) => ({
    geometry: { type: "Point", coordinates: [6.958 + i * 0.0001, 50.941] },
    properties: {
      osm_type: "N",
      osm_id: i + 1,
      osm_key: "shop",
      osm_value: "supermarket",
      name: `Market ${i + 1}`,
      countrycode: "DE",
      extra: { opening_hours },
    },
  }));
  const app = await openApp("/#map=15/50.941/6.958", {
    position: null,
    now: "2026-12-21T11:50:00Z", // a Monday, 12:50 in Cologne
    routes: {
      "/api/places/v1/reviews/summary": { summaries: [] },
      "/api/search/reverse": (_, url) => ({
        features: url.searchParams.has("osm_tag") ? features : [],
      }),
    },
  });
  await click(button("Supermarkets"));
  await waitFor(() => expect(asked).toHaveBeenCalled());
  const texts = (selector: string) =>
    app.$$(`.category ${selector}`).map((el) => el.textContent.trim());
  return {
    ...app,
    names: () => texts(".result-name"),
    lines: () => texts(".result-open"),
    /** Room kept for a line that isn't known yet. */
    waiting: () => app.$$(".category .pending-hours").length,
    library: (result: "loaded" | "failed") => act(async () => settle(result === "loaded")),
  };
}

const ALL = [1, 2, 3, 4, 5].map((n) => `Market ${n}`);
const EARLY = ["Open now · closes 1:00 PM", "Closed · opens 1:00 PM"];

test("nearby shows known hours with the rows, the rest when the library has loaded", async () => {
  const { names, lines, waiting, library, map } = await supermarkets();
  await waitFor(() => expect(names()).toEqual(ALL));
  expect(lines()).toEqual(EARLY);
  expect(waiting()).toBe(2);
  // Known rows stay current while waiting. The delayed answer must use the same time.
  await tick(11 * 60_000);
  const late = ["Closed · opens 4:00 PM", "Open now · closes 5:00 PM"];
  expect(lines()).toEqual(late);
  expect(
    map
      .data("owm-nearby")
      .slice(0, 2)
      .map((f) => f.properties.open),
  ).toEqual([false, true]);
  expect(waiting()).toBe(2);
  await library("loaded");
  await waitFor(() =>
    expect(lines()).toEqual([
      ...late,
      "Closed · opens 4:00 PM",
      "Closed · opens 2:00 PM", // its winter hours
    ]),
  );
  expect(waiting()).toBe(0);
});

test("Open now waits for all hours, then updates rows and pins without a new search", async () => {
  const { names, library, $, map, asked } = await supermarkets();
  await waitFor(() => expect(names()).toEqual(ALL));
  await click(button("Open now"));
  expect($(".category")?.textContent).toContain("Searching…");
  expect(names()).toEqual([]);
  await library("loaded");
  const pins = () => map.data("owm-nearby").map((f) => f.properties.name);
  await waitFor(() => expect(pins()).toEqual(["Market 1", "Market 3"]));
  expect(names()).toEqual(pins());
  const requests = asked("/api/search/*").length;
  await tick(11 * 60_000);
  expect(names()).toEqual(["Market 2"]);
  expect(pins()).toEqual(names());
  // An empty list still has to wake up when the next shop opens.
  const resume = async (time: string) => {
    vi.setSystemTime(new Date(time));
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  };
  await resume("2026-12-21T17:01:00Z");
  expect(names()).toEqual([]);
  expect(pins()).toEqual([]);
  await resume("2026-12-22T08:01:00Z");
  expect(names()).toEqual(["Market 1", "Market 3"]);
  expect(pins()).toEqual(names());
  expect(asked("/api/search/*")).toHaveLength(requests);
});

test("a chosen hour waits for all the hours and never shows those of now", async () => {
  const { names, lines, library, $ } = await supermarkets();
  await waitFor(() => expect(names()).toEqual(ALL));
  await click(button("Open at…"));
  const dialog = within(await screen.findByRole("dialog", { name: "Opening hours" }));
  await change(dialog.getByLabelText("Time"), "3:00 PM");
  await click(dialog.getByRole("button", { name: "Done" }));
  expect($(".category")?.textContent).toContain("Searching…");
  expect(names()).toEqual([]);
  await library("loaded");
  await waitFor(() => expect(names()).toEqual(["Market 2", "Market 4"]));
  await tick(11 * 60_000); // only Market 2 is open now
  expect(names()).toEqual(["Market 2", "Market 4"]);
  expect(lines()).toEqual([]);
});

test("a failed library download keeps known hours and leaves the other shops undecided", async () => {
  const { names, lines, waiting, library } = await supermarkets();
  await library("failed");
  await waitFor(() => expect(waiting()).toBe(0));
  expect(names()).toEqual(ALL);
  expect(lines()).toEqual(EARLY);
  await click(button("Open now"));
  await waitFor(() => expect(names()).toEqual(["Market 1"]));
});
