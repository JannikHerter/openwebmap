import { expect, test } from "@playwright/test";

test("map loads and shows the search box", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/#map=12/52.52/13.405");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Search places and addresses" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("search finds a city", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Amsterdam");
  await page.getByRole("option").filter({ hasText: "Amsterdam" }).first().click();
  await expect(page.getByRole("article", { name: /Amsterdam/ })).toBeVisible();
});

test("directions from a shared link show a route with live traffic info", async ({ page }) => {
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto");
  await expect(page.locator(".route-option").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".route-time").first()).toContainText("min");
  await expect(page.locator(".traffic-summary")).toBeVisible();
});

test("traffic sources panel lists the feeds", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Traffic", exact: true }).click();
  await expect(page.getByText("Traffic data sources")).toBeVisible();
  await expect(page.locator(".sources li")).toHaveCount(4);
});

test("nearby category lists places from the map tiles", async ({ page }) => {
  await page.goto("/#map=14/50.9375/6.9603");
  await page.getByRole("button", { name: "Restaurants" }).click();
  await expect(page.locator(".category .list-item").first()).toBeVisible({ timeout: 15_000 });
});

test("a failing search does not cover the category chips", async ({ page }) => {
  await page.route("**/api/search/**", (route) => route.fulfill({ status: 502, body: "down" }));
  await page.goto("/#map=14/50.9375/6.9603");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Dom");
  await expect(page.getByText("Search is not available right now.")).toBeVisible();
  // must be clickable while the error is shown (no overlay on top of the chips)
  await page.getByRole("button", { name: "Restaurants" }).click({ timeout: 5_000 });
  await expect(page.getByRole("heading", { name: /Restaurants/ })).toBeVisible();
});

test("mobile: route and traffic toggle stay above the bottom sheet", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile layout only");
  await page.goto("/?dir=9.9858,53.4600;10.0517,53.4012&names=Harburg|Seevetal&mode=auto");
  await expect(page.locator(".route-option").first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500); // fitBounds animation + refit after the sheet grew
  const sheetTop = (await page.locator(".panel").boundingBox())?.y ?? 0;
  for (const selector of [".marker.start", ".marker.end"]) {
    const box = await page.locator(selector).boundingBox();
    expect(box, selector).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0), `${selector} above sheet`).toBeLessThanOrEqual(
      sheetTop,
    );
  }
  const toggle = page.getByRole("button", { name: "Show live traffic" });
  const t = await toggle.boundingBox();
  expect((t?.y ?? 0) + (t?.height ?? 0)).toBeLessThanOrEqual(sheetTop);
  await toggle.click({ timeout: 5_000 });
});
