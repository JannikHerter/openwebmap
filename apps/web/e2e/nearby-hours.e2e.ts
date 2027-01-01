import { expect, type Page, test } from "./fixtures.ts";

/**
 * Hold the holidays parser while the list is on screen. Monday, 12:59:59 in Cologne. (What the
 * lines and filters say meanwhile: src/place/nearbyHours.app.test.ts.)
 */
async function supermarkets(page: Page) {
  await page.clock.setFixedTime(new Date("2026-12-21T11:59:59Z"));
  const hours = [
    "Mo-Fr 09:00-13:00,16:00-18:00",
    "Mo-Fr 13:00-17:00",
    "Mo-Fr 09:00-13:00,16:00-18:00; PH off",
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
    return route.continue();
  });
  const requested = page.waitForRequest(parser);
  await page.getByRole("button", { name: "Supermarkets" }).first().click();
  await requested;
  return release;
}

test("nearby keeps the rows still when the rest of the hours arrive", { tag: "@desktop" }, async ({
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
    "Closed · opens 4:00 PM",
    "Open now · closes 5:00 PM",
    "Closed · opens 4:00 PM",
    "Closed · opens 2:00 PM", // its winter hours
  ]);
  expect(await positions()).toEqual(before);
  await expect(rows.nth(12)).toBeInViewport();
});
