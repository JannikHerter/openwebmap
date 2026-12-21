import { expect, test } from "./fixtures.ts";

/**
 * The service worker only exists in the production build (test:e2e:prod). Without
 * OWM_BASE_URL Playwright always starts the dev server; with it, the URL can be a dev server
 * too (a worktree's own Vite), so the test also looks at the page (below).
 */
test.skip(!process.env.OWM_BASE_URL, "needs the production build's service worker");
test.use({ serviceWorkers: "allow" });
// clearing the HTTP cache needs the Chrome DevTools protocol
test.skip(({ browserName }) => browserName !== "chromium", "Chromium only");

test("a saved area draws and finds named places without a connection, and can be deleted", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  // saved on the very first visit, before the service worker controlled the page
  await page.goto("/#map=13/48.139/11.566");
  // only the dev build has __owmLoadAll (main.tsx), and it registers no service worker
  test.skip(
    await page.evaluate(() => "__owmLoadAll" in window),
    "needs the production build's service worker (OWM_BASE_URL is a dev server)",
  );
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Save this view/ }).click();
  const saved = page.locator(".offline-areas li");
  await expect(saved).toHaveCount(1, { timeout: 90_000 });

  // nothing from the HTTP cache: only what the service worker kept
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  await cdp.detach();
  await context.setOffline(true);
  try {
    await page.reload();
    const canvas = page.locator("canvas.maplibregl-canvas");
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(page.locator(".offline-notice")).toContainText("You're offline");
    // the basemap and the road shields' own tiles (style.ts shieldsFromTiles)
    const status = await page.evaluate(async () =>
      Promise.all(
        ["basemap", "shields"].map(
          async (name) =>
            (await fetch(`/tiles/${name}.pmtiles`, { headers: { range: "bytes=0-16383" } })).status,
        ),
      ),
    );
    expect(status).toEqual([206, 206]);
    // a blank canvas compresses to almost nothing, a drawn map doesn't
    await expect
      .poll(async () => (await canvas.screenshot()).length, { timeout: 20_000 })
      .toBeGreaterThan(40_000);
    const search = page.getByRole("combobox", { name: "Search places and addresses" });
    const requests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/search/")) requests.push(req.url());
    });
    await search.fill("München Hauptbahnhof");
    const first = page.getByRole("option").first();
    await expect(first).toContainText("München Hauptbahnhof");
    await search.fill("Marienplatz München");
    await expect(first).toContainText("Marienplatz");
    expect(requests).toEqual([]);
    await first.click();
    await expect(page.getByRole("article", { name: /Marienplatz/ })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Delete / }).click();
  await expect(saved).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("owm-area-"))),
    )
    .toEqual([]);
});
