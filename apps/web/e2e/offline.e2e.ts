import { expect, test } from "@playwright/test";

/** The service worker only exists in the production build (test:e2e:prod). */
test.skip(!process.env.OWM_BASE_URL, "needs the production build's service worker");
test.use({ serviceWorkers: "allow" });

test("a saved area opens and draws without a connection, and can be deleted", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await page.goto("/#map=14/50.9413/6.9583");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  // the first load isn't controlled yet
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Save this view/ }).click();
  const saved = page.locator(".offline-areas li");
  await expect(saved).toHaveCount(1, { timeout: 90_000 });

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.locator(".offline-notice")).toContainText("You're offline");
    const canvas = page.locator("canvas.maplibregl-canvas");
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    const status = await page.evaluate(
      async () =>
        (await fetch("/tiles/basemap.pmtiles", { headers: { range: "bytes=0-16383" } })).status,
    );
    expect(status).toBe(206);
    // a blank canvas compresses to almost nothing, a drawn map doesn't
    await expect
      .poll(async () => (await canvas.screenshot()).length, { timeout: 20_000 })
      .toBeGreaterThan(40_000);
  } finally {
    await context.setOffline(false);
  }

  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Delete / }).click();
  await expect(saved).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("owm-area-"))),
    )
    .toEqual([]);
});
