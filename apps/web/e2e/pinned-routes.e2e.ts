import { expect, test } from "./fixtures.ts";

test("a pinned drive keeps its fixed start and can be removed from home", async ({ page }) => {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  await page.goto(
    `/?dir=13.3694,52.52508;13.413,52.521&names=Berlin%20Hauptbahnhof|Alexanderplatz&mode=auto&at=${tomorrow}&arrive=1`,
  );
  await page.getByRole("button", { name: "Pin route", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unpin route" })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  const open = page.getByRole("button", { name: "Alexanderplatz Car · Berlin Hauptbahnhof" });
  await expect(open).toBeVisible();
  await open.click();
  await expect(page.getByRole("combobox", { name: "Start", exact: true })).toHaveValue(
    "Berlin Hauptbahnhof",
  );
  await expect(page).not.toHaveURL(/[?&](at|arrive)=/);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Remove Alexanderplatz" }).click();
  await expect(open).toHaveCount(0);
});

test("a pinned bike route reopens from the phone's new location after a reload", async ({
  page,
  context,
}) => {
  await page.goto(
    "/?dir=;13.401,52.521;13.413,52.521&names=|Museum|Alexanderplatz&mode=bicycle&simulate=1",
  );
  await page.getByRole("combobox", { name: "Start", exact: true }).click();
  await context.setGeolocation({ longitude: 13.3694, latitude: 52.52508 });
  await page.getByRole("option", { name: "Your location" }).click();
  await page.getByRole("button", { name: "Pin route", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unpin route" })).toBeVisible();
  const stored = await page.evaluate(() => localStorage.getItem("owm:pinned-routes"));
  expect(stored).toContain("Alexanderplatz");
  expect(stored).not.toMatch(/13\.3694|52\.52508|simulate|#map/);

  await page.goto("/");
  const open = page.getByRole("button", { name: "Alexanderplatz Bike · Your location" });
  await expect(open).toBeVisible();
  await context.setGeolocation({ longitude: 13.3842, latitude: 52.517 });
  const request = page.waitForRequest(
    (r) => r.url().endsWith("/api/route/route") && r.postDataJSON().costing === "bicycle",
  );
  await open.click();
  expect((await request).postDataJSON().locations).toMatchObject([
    { lon: 13.3842, lat: 52.517 },
    { lon: 13.401, lat: 52.521 },
    { lon: 13.413, lat: 52.521 },
  ]);
  await expect(page.getByRole("combobox", { name: "Start", exact: true })).toHaveValue(
    "Your location",
  );
  await page.getByRole("button", { name: "Unpin route" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".home-panel")).toBeVisible();
  await expect(open).toHaveCount(0);
});
