import { expect, type Page, test } from "./fixtures.ts";

/** Hold the holidays parser while the list is on screen. Monday, 12:59:59 in Cologne. */
async function supermarkets(page: Page, fail = false) {
  await page.clock.setFixedTime(new Date("2026-12-21T11:59:59Z"));
  const hours = [
    "Mo-Fr 09:00-13:00",
    "Mo-Fr 13:00-17:00",
    "Mo-Fr 09:00-13:00; PH off",
    "Mo-Fr 09:00-17:00; Dec-Feb Mo-Fr 14:00-17:00",
  ];
  const features = Array.from({ length: 20 }, (_, i) => ({
    geometry: { type: "Point", coordinates: [6.958 + i * 0.0001, 50.941] },
    properties: {
      osm_type: "N",
      osm_id: i + 1,
      osm_key: "shop",
      osm_value: "supermarket",
      name: `Market ${i + 1}`,
      countrycode: "DE",
      extra: { opening_hours: hours[i] },
    },
  }));
  await page.route("**/api/search/reverse?*", (route) =>
    new URL(route.request().url()).searchParams.has("osm_tag")
      ? route.fulfill({ json: { features } })
      : route.fallback(),
  );
  await page.route("**/api/places/v1/reviews/summary", (route) =>
    route.fulfill({ json: { summaries: [] } }),
  );
  await page.goto("/#map=15/50.941/6.958");
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const parser = /\/opening_+hours[.-]/; // Vite dev names it opening___hours.js
  await page.route(parser, async (route) => {
    await waiting;
    return fail ? route.abort() : route.continue();
  });
  const requested = page.waitForRequest(parser);
  await page.getByRole("button", { name: "Supermarkets" }).first().click();
  await requested;
  return release;
}

test("nearby shows known hours with the rows and keeps them still when the rest arrive", async ({
  page,
}) => {
  const release = await supermarkets(page);
  const lines = page.locator(".category .result-open");
  const rows = page.locator(".category .list-item");
  const positions = () =>
    rows.evaluateAll((items) => items.map((item) => (item as HTMLElement).offsetTop));
  const early = ["Open now · closes 1:00 PM", "Closed · opens 1:00 PM"];
  let before: number[];
  try {
    await expect(rows).toHaveCount(20);
    await expect(lines).toHaveText(early);
    await expect(lines.first()).toBeInViewport();
    await rows.nth(12).scrollIntoViewIfNeeded();
    before = await positions();
    await page.clock.setFixedTime(new Date("2026-12-21T12:01:00Z"));
  } finally {
    release();
  }
  await expect(lines).toHaveText([
    ...early,
    "Open now · closes 1:00 PM",
    "Closed · opens 2:00 PM", // its winter hours
  ]);
  expect(await positions()).toEqual(before);
  await expect(rows.nth(12)).toBeInViewport();
});

test("Open now waits for all the hours even if enabled during the download", async ({ page }) => {
  const release = await supermarkets(page);
  const names = page.locator(".category .result-name");
  try {
    await expect(names).toHaveCount(20);
    await page.getByRole("button", { name: "Open now", exact: true }).click();
    await expect(page.locator(".category")).toContainText("Searching…");
    await expect(names).toHaveCount(0);
  } finally {
    release();
  }
  await expect(names).toHaveText(["Market 1", "Market 3"]);
});

test("a chosen hour waits for all the hours and never shows those of now", async ({ page }) => {
  const release = await supermarkets(page);
  const names = page.locator(".category .result-name");
  try {
    await expect(names).toHaveCount(20);
    await page.getByRole("button", { name: "Open at…" }).click();
    const dialog = page.getByRole("dialog", { name: "Opening hours" });
    await dialog.getByLabel("Time").selectOption("15");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.locator(".category")).toContainText("Searching…");
    await expect(names).toHaveCount(0);
  } finally {
    release();
  }
  await expect(names).toHaveText(["Market 2", "Market 4"]);
  await expect(page.locator(".category .result-open")).toHaveCount(0);
});

test("a failed parser download keeps known hours and leaves the other shops undecided", async ({
  page,
}) => {
  const release = await supermarkets(page, true);
  release();
  await expect(page.locator(".category .result-name")).toHaveCount(20);
  await expect(page.locator(".category .pending-hours")).toHaveCount(0);
  await expect(page.locator(".category .result-open")).toHaveText([/^Open now/, /^Closed/]);
  await page.getByRole("button", { name: "Open now", exact: true }).click();
  await expect(page.locator(".category .result-name")).toHaveText(["Market 1"]);
});
