// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import {
  act,
  box,
  button,
  change,
  click,
  fill,
  openApp,
  option,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";

const HOURS = [
  "Mo-Fr 09:00-13:00,16:00-18:00",
  "Mo-Fr 13:00-17:00",
  "Mo-Fr 09:00-13:00,16:00-18:00; PH off",
  "Mo-Fr 09:00-17:00; Dec-Feb Mo-Fr 14:00-17:00",
];

/** Four shops with hours and one without, while what reads the hours is held back. */
async function supermarkets() {
  let settle: (loads: boolean) => void = () => {};
  const loads = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const asked = vi.fn();
  vi.doMock("../engine/core.ts", async (original) => {
    const real = await original<typeof import("../engine/core.ts")>();
    const loadCore = async () => {
      asked();
      if (!(await loads)) throw new Error("the download failed");
      return real.loadCore();
    };
    return { ...real, loadCore };
  });
  onTestFinished(() => void vi.doUnmock("../engine/core.ts"));
  const features = [...HOURS, undefined].map((opening_hours, i) => ({
    geometry: { type: "Point", coordinates: [6.958 + i * 0.0001, 50.941] },
    properties: {
      osm_type: "N",
      osm_id: i + 1,
      osm_key: "shop",
      osm_value: "supermarket",
      name: `Market ${i + 1}`,
      countrycode: "DE",
      extra: { brand: "Market", opening_hours },
    },
  }));
  const app = await openApp("/#map=15/50.941/6.958", {
    now: "2026-12-21T11:50:00Z", // a Monday, 12:50 in Cologne
    routes: {
      "/api/search/reverse": (_, url) => ({
        features: url.searchParams.has("osm_tag") ? features : [],
      }),
      "/api/search/brand": () => ({ features }),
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
    download: (result: "loaded" | "failed") => act(async () => settle(result === "loaded")),
  };
}

const ALL = [1, 2, 3, 4, 5].map((n) => `Market ${n}`);

test("nearby shows the rows at once, with room for their hours", async () => {
  const { names, lines, waiting, download, map } = await supermarkets();
  await waitFor(() => expect(names()).toEqual(ALL));
  expect(lines()).toEqual([]);
  expect(waiting()).toBe(4);
  // The download took a while: the lines are those of now, not of when it began.
  await tick(11 * 60_000);
  await download("loaded");
  await waitFor(() =>
    expect(lines()).toEqual([
      "Closed · opens 4:00 PM",
      "Open now · closes 5:00 PM",
      "Closed · opens 4:00 PM",
      "Closed · opens 2:00 PM", // its winter hours
    ]),
  );
  expect(waiting()).toBe(0);
  const pins = () => map.data("owm-nearby").map((f) => f.properties.open);
  await waitFor(() => expect(pins()).toEqual([false, true, false, false, true]));
  // They stay current: the last shop opens at two.
  await tick(60 * 60_000);
  expect(lines()[3]).toBe("Open now · closes 5:00 PM");
  await waitFor(() => expect(pins()).toEqual([false, true, false, true, true]));
});

test("Open now waits for all hours, then updates rows and pins without a new search", async () => {
  const { names, download, $, map, asked } = await supermarkets();
  await waitFor(() => expect(names()).toEqual(ALL));
  await click(button("Open now"));
  expect($(".category")?.textContent).toContain("Searching…");
  expect(names()).toEqual([]);
  await download("loaded");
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
  const { names, lines, download, $ } = await supermarkets();
  await waitFor(() => expect(names()).toEqual(ALL));
  await click(button("Open at…"));
  const dialog = within(await screen.findByRole("dialog", { name: "Opening hours" }));
  await change(dialog.getByLabelText("Time"), "3:00 PM");
  await click(dialog.getByRole("button", { name: "Done" }));
  expect($(".category")?.textContent).toContain("Searching…");
  expect(names()).toEqual([]);
  await download("loaded");
  await waitFor(() => expect(names()).toEqual(["Market 2", "Market 4"]));
  await tick(11 * 60_000); // only Market 2 is open now
  expect(names()).toEqual(["Market 2", "Market 4"]);
  expect(lines()).toEqual([]);
});

test("a failed download leaves the shops listed, and Open now says that it failed", async () => {
  const { names, lines, waiting, download, $ } = await supermarkets();
  await download("failed");
  await waitFor(() => expect(waiting()).toBe(0));
  expect(names()).toEqual(ALL);
  expect(lines()).toEqual([]);
  await click(button("Open now"));
  await waitFor(() => expect($(".category")?.textContent).toContain("Search is not available"));
  expect(document.querySelectorAll(".category .status.error")).toHaveLength(1);
  expect(names()).toEqual([]);

  // a chain's list too, where the filter stays on
  await fill(box("Search places and addresses"), "market");
  await click(await option(/All locations/));
  await waitFor(() => expect($(".category h2")?.textContent).toBe("Market"));
  await waitFor(() => expect($(".category")?.textContent).toContain("Search is not available"));
  expect(names()).toEqual([]);
  await click(button("Open now"));
  await waitFor(() => expect(names()).toEqual(ALL));
  expect($(".category")?.textContent).not.toContain("Search is not available");
});
