import { expect, type Page, test } from "./fixtures.ts";

/**
 * The start page's search box must lie exactly under the app's: src/first/first.css repeats what
 * styles.css says. Only a browser lays both out.
 */
const box = (page: Page, bar: string) =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector) as HTMLElement;
    const at = (element: Element | null) => {
      const { x, y, width, height } = (element as Element).getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    };
    const buttons = [...root.querySelectorAll("button")].filter((b) => b.offsetWidth);
    const input = root.querySelector("input") as HTMLInputElement;
    const { backgroundColor, borderRadius } = getComputedStyle(root);
    const { fontSize, fontFamily, color } = getComputedStyle(input);
    const text =
      input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft);
    return {
      bar: at(root),
      // (by name too: a button pressed on the start page is passed on by its position, handover.ts)
      buttons: buttons.map((button) => [button.ariaLabel, ...at(button.querySelector("svg"))]),
      text: Math.round(text),
      placeholder: input.placeholder,
      look: { backgroundColor, borderRadius, fontSize, fontFamily, color },
    };
  }, bar);

for (const [language, theme] of [
  ["de", "light"],
  ["ar", "dark"],
] as const)
  test(`the app's search box takes the start page's place (${language}, ${theme})`, {
    tag: "@phone",
  }, async ({ page }) => {
    await page.addInitScript(
      ([l, t]) => {
        localStorage.setItem("owm:language", JSON.stringify(l));
        localStorage.setItem("owm:theme", JSON.stringify(t));
      },
      [language, theme],
    );
    let start = () => {};
    const looked = new Promise<void>((resolve) => {
      start = resolve;
    });
    await page.route(/\/assets\/.*\.js$/, async (route) => {
      await looked;
      await route.continue();
    });
    const opened = page.goto("/");
    await page.waitForFunction(() => window.__owmFirst?.painted);
    const before = await box(page, "#first-bar");
    // it scrolls the same way in every language: its middle is the view's
    const middle = await page.evaluate(() => document.getElementById("first-map")?.scrollLeft);
    expect(Math.round(middle as number)).toBe(200);
    start();
    await opened;
    await expect(page.locator("#first-bar")).toHaveCount(0);
    expect(await box(page, ".search-bar")).toEqual(before);
    // the app's map has drawn the same place
    await expect(page.locator(".map[data-shown]")).toBeVisible();
    await expect(page.locator("#first-map")).toHaveCount(0);
  });

/** Which of them is on top, only a browser knows: the start map makes layers of the app's controls. */
test("results lie above the chips while the start map is still there", {
  tag: "@phone",
}, async ({ page }) => {
  // the app's map never gets to draw
  await page.route("**/tiles/**", () => {});
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: {
        features: ["Köln", "Kölleda", "Kölpin"].map((name, i) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [6.95 + i, 50.94] },
          properties: { osm_type: "N", osm_id: i + 1, osm_key: "place", osm_value: "city", name },
        })),
      },
    }),
  );
  await page.goto("/");
  await expect(page.locator("#first-bar")).toHaveCount(0);
  await expect(page.locator(".search-chips")).toBeVisible();
  await page.locator(".search-bar input").fill("Köl");
  // a trial: would a tap in its middle reach it?
  await page.locator(".place-results [role=option]").first().click({ trial: true });
  expect(await page.evaluate(() => !!window.__owmFirst)).toBe(true);
});
