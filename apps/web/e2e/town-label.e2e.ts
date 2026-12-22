import { expect, jumpTo, mapIdle, type Page, test } from "./fixtures.ts";

type DevMap = import("maplibre-gl").Map;

/** A place's card, then the map zoomed out to where towns have names (opening it zooms in). */
async function openCard(page: Page) {
  await page.goto("/?place=6.958100,50.941300&name=Testplatz");
  await expect(heading(page)).toHaveText("Testplatz");
  await mapIdle(page);
  await jumpTo(page, { center: [6.9581, 50.9413], zoom: 9 });
}

/**
 * A town's name that the map shows clear of the app's panels, and where to tap it.
 * `translated`: one that has another name in English (Köln).
 */
async function townLabel(page: Page, translated = false) {
  await mapIdle(page);
  const label = await page.evaluate((translated) => {
    const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
    for (const f of map.queryRenderedFeatures({ layers: ["places_locality"] })) {
      if (f.geometry.type !== "Point" || !f.properties.name) continue;
      const at = f.geometry.coordinates as [number, number];
      const { x, y } = map.project(at);
      // the point itself must be on the map, and on this label only
      if (document.elementFromPoint(x, y) !== map.getCanvas()) continue;
      const hit = map.queryRenderedFeatures([x, y], { layers: ["places_locality"] });
      if (hit[0]?.properties.name !== f.properties.name) continue;
      const shown: string = f.properties["name:en"] ?? f.properties.name;
      if (translated && shown === f.properties.name) continue;
      return { name: String(f.properties.name), shown, at, x, y };
    }
    return undefined;
  }, translated);
  if (!label) throw new Error("no town's name on the map");
  return label;
}

/** Holds the search's answers until `release`, then answers with that town. */
async function holdSearch(page: Page) {
  let release!: (town: { name: string; at: [number, number] }) => void;
  const town = new Promise<{ name: string; at: [number, number] }>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/search/api?*", async (route) => {
    const { name, at } = await town;
    const properties = { name, osm_type: "R", osm_id: 7, osm_key: "place", osm_value: "town" };
    await route.fulfill({
      json: { features: [{ geometry: { type: "Point", coordinates: at }, properties }] },
    });
  });
  return release;
}

const heading = (page: Page) => page.locator(".place-header h2");
const preview = (page: Page) => page.locator(".place-card[aria-busy=true]");
const historyLength = (page: Page) => page.evaluate(() => window.history.length);

test.beforeEach(({ devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
});

test("Back while a tapped town is looked up closes its preview and stays on the page", async ({
  page,
}) => {
  await holdSearch(page);
  await openCard(page);
  const label = await townLabel(page);
  await page.mouse.click(label.x, label.y);
  await expect(preview(page).locator("h2")).toHaveText(label.shown);
  await page.goBack();
  await expect(preview(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText("Testplatz");
  expect(new URL(page.url()).searchParams.get("name")).toBe("Testplatz");
});

test("closing a town's preview returns to the page before, a re-tap still finds the town", async ({
  page,
}) => {
  const release = await holdSearch(page);
  await openCard(page);
  const label = await townLabel(page);
  const entries = await historyLength(page);

  await page.mouse.click(label.x, label.y);
  await expect(preview(page).locator("h2")).toHaveText(label.shown);
  // the map moved meanwhile stays where it is
  await jumpTo(page, { center: [6.9, 50.9] });
  await expect(page).toHaveURL(/#map=9\/50\.9\/6\.9$/);
  const popped = page.evaluate(
    () => new Promise((resolve) => window.addEventListener("hashchange", resolve, { once: true })),
  );
  await page.locator(".search-bar").getByRole("button", { name: "Back" }).click();
  await expect(heading(page)).toHaveText("Testplatz");
  await popped;
  await expect(page).toHaveURL(/name=Testplatz.*#map=9\/50\.9\/6\.9$/);

  // double-click: the second click dismisses the first one's preview and taps the label again
  const again = await townLabel(page);
  await page.mouse.dblclick(again.x, again.y);
  await expect(preview(page).locator("h2")).toHaveText(again.shown);
  release({ name: "Found Town", at: again.at });
  await expect(heading(page)).toHaveText("Found Town");
  await expect(preview(page)).toHaveCount(0);
  // one entry for the town, right after the card's
  expect(await historyLength(page)).toBe(entries + 1);
  await page.goBack();
  await expect(heading(page)).toHaveText("Testplatz");
});

test("a town the search can't find keeps the name the map shows", async ({ page }) => {
  await page.route("**/api/search/api?*", (route) => route.abort());
  await page.goto("/#map=9/50.9413/6.9581");
  const label = await townLabel(page, true);
  await page.mouse.click(label.x, label.y);
  await expect(page.locator(".place-actions")).toBeVisible();
  await expect(heading(page)).toHaveText(label.shown);
});
