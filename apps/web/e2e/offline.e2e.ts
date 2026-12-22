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

test("a saved area opens on a stuck connection and without one, and can be deleted", {
  tag: ["@desktop", "@draws"],
}, async ({ page, context }) => {
  test.setTimeout(120_000);
  // saved on the very first visit, before the service worker controlled the page
  await page.goto("/#map=14/50.9413/6.9583");
  // only the dev build has __owmLoadAll (main.tsx), and it registers no service worker
  test.skip(
    await page.evaluate(() => "__owmLoadAll" in window),
    "needs the production build's service worker (OWM_BASE_URL is a dev server)",
  );
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("checkbox", { name: /only on detected Wi-Fi/ }).uncheck();
  await page.getByRole("button", { name: /^Save this view/ }).click();
  const saved = page.locator(".offline-areas li");
  await expect(saved).toHaveCount(1, { timeout: 90_000 });

  // nothing from the HTTP cache: only what the service worker kept
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  const canvas = page.locator("canvas.maplibregl-canvas");
  const notice = page.locator(".offline-notice");
  // The browser says it is online, but no page and no tile gets through. The service worker's
  // requests stay open until the saved map has been drawn, then the same ones are answered.
  let release = () => {};
  const stuck = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new Set<string>();
  await context.route(
    (url) => url.pathname === "/" || url.pathname.endsWith(".pmtiles"),
    async (route) => {
      waiting.add(new URL(route.request().url()).pathname);
      await stuck;
      await route.continue();
    },
  );
  try {
    await page.reload();
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
    await expect(notice).toContainText("Showing a saved map", { timeout: 20_000 });
    // a blank canvas compresses to almost nothing, a drawn map doesn't
    await expect
      .poll(async () => (await canvas.screenshot()).length, { timeout: 20_000 })
      .toBeGreaterThan(40_000);
    expect([...waiting]).toEqual(expect.arrayContaining(["/", "/tiles/basemap.pmtiles"]));
  } finally {
    release();
    await context.unrouteAll({ behavior: "wait" });
  }
  await expect(notice).toBeHidden({ timeout: 20_000 });

  await cdp.send("Network.clearBrowserCache");
  await cdp.detach();
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(notice).toContainText("You're offline");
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
    await expect
      .poll(async () => (await canvas.screenshot()).length, { timeout: 20_000 })
      .toBeGreaterThan(40_000);
  } finally {
    await context.setOffline(false);
  }
  await expect(notice).toBeHidden({ timeout: 20_000 });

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
