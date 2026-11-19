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
  await page.getByRole("button", { name: "Traffic" }).click();
  await expect(page.getByText("Traffic data sources")).toBeVisible();
  await expect(page.locator(".sources li")).toHaveCount(4);
});
