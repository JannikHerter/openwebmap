import { expect, test } from "./fixtures.ts";

const restaurant = (id: number, name: string, coordinates: number[]) => ({
  geometry: { coordinates },
  properties: {
    osm_type: "N",
    osm_id: id,
    osm_key: "amenity",
    osm_value: "restaurant",
    name,
    extra: { cuisine: "italian" },
  },
});
const torre = restaurant(1855614678, "La Torre da Angelo / Turm 33", [8.445044, 49.4813423]);
const bona = restaurant(1783242596, "Ristorante della Bona", [8.4582144, 49.4761779]);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:00Z"));
});

test("compare meal estimates in Nearby and follow the source on the card", async ({
  page,
}, testInfo) => {
  await page.route("**/api/search/reverse?*", (route) =>
    route.fulfill({ json: { features: [torre, bona] } }),
  );
  await page.goto("/#map=15/49.47935/8.45089");
  await page.getByRole("button", { name: "Restaurants", exact: true }).first().click();
  const rows = page.locator(".category .list-item");
  const first = rows.filter({ hasText: "La Torre" });
  await expect(first).toContainText("Meal for one ≈ €20–30 · Wikivoyage 2026");
  await expect(rows.filter({ hasText: "della Bona" })).toContainText("Meal for one ≈ €20–50");
  const rowsPath = `../../data/meal-${testInfo.project.name}-rows.png`;
  await page.locator(".category .place-list").screenshot({ path: rowsPath });
  await first.locator(".meal-price").click();
  const card = page.locator(".place-header");
  await expect(card).toContainText("Meal for one ≈ €20–30");
  await expect(card.getByRole("link", { name: "Wikivoyage 2026" })).toHaveAttribute(
    "href",
    "https://en.wikivoyage.org/wiki/Special:PermanentLink/5430805#Eat",
  );
  await expect(card.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  await card.screenshot({ path: `../../data/meal-${testInfo.project.name}-card.png` });
});

test("a name search and a venue directory show the estimate only for the listed restaurant", async ({
  page,
}) => {
  const features = [bona, restaurant(123, "Ristorante della Bona", [8.459, 49.477])];
  await page.route("**/api/search/api?*", (route) => route.fulfill({ json: { features } }));
  await page.goto("/#map=15/49.47935/8.45089");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("della Bona");
  await expect(page.locator(".place-results .meal-price")).toHaveText(
    "Meal for one ≈ €20–50 · Wikivoyage 2026",
  );

  await page.route("**/api/search/inside?*", (route) =>
    route.fulfill({ json: { features, venue: { bbox: [8.45, 49.47, 8.46, 49.48] } } }),
  );
  await page.goto("/?place=8.458,49.476&name=Test&osm=w123&cat=shop%3Dmall");
  await expect(page.locator(".at-this-place .meal-price")).toHaveText(
    "Meal for one ≈ €20–50 · Wikivoyage 2026",
  );
});
