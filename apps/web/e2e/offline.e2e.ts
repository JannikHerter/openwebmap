import { expect, type Page, test } from "./fixtures.ts";

/**
 * The service worker only exists in the production build (test:e2e:prod). Without
 * OWM_BASE_URL Playwright always starts the dev server; with it, the URL can be a dev server
 * too (a worktree's own Vite), so the test also looks at the page (below).
 */
test.skip(!process.env.OWM_BASE_URL, "needs the production build's service worker");
test.use({ serviceWorkers: "allow" });
// clearing the HTTP cache needs the Chrome DevTools protocol
test.skip(({ browserName }) => browserName !== "chromium", "Chromium only");

/** A blank map with the buttons over it is about 50–130 kB as PNG, a city several hundred. */
const mapSize = (page: Page) =>
  expect.poll(async () => (await page.locator("canvas.maplibregl-canvas").screenshot()).length, {
    timeout: 20_000,
  });
const drawn = (page: Page) => mapSize(page).toBeGreaterThan(200_000);

test("a save goes on after the page was closed; the area opens on a stuck connection and without one, finds places by name, and can be deleted", {
  tag: ["@desktop", "@draws"],
}, async ({ page, context }) => {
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
  await page.getByRole("checkbox", { name: /only on detected Wi-Fi/ }).uncheck();
  // nothing after the archives' headers and indexes arrives, until the page has been left
  const tiles = (url: URL) => url.pathname.endsWith(".pmtiles") && !url.search;
  let ranges = 0;
  await context.route(tiles, async (route) => {
    if (++ranges <= 20) await route.continue();
  });
  await page.getByRole("button", { name: /^Save this view/ }).click();
  await expect.poll(() => ranges, { timeout: 60_000 }).toBeGreaterThan(20);
  const saved = page.locator(".offline-areas li");
  await expect(saved).toHaveCount(0);
  const pieces = () =>
    page.evaluate(async () => {
      const [name = ""] = (await caches.keys()).filter((n) => n.startsWith("owm-area-"));
      return (await (await caches.open(name)).keys())
        .map((request) => request.url)
        .filter((url) => url.includes(".pmtiles?"));
    });
  const before = await pieces();
  expect(before.length).toBeGreaterThan(5);
  await context.unroute(tiles);
  const again: string[] = [];
  context.on("request", (request) => {
    if (tiles(new URL(request.url())))
      again.push(`${new URL(request.url()).pathname} ${request.headers().range}`);
  });
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(saved).toHaveCount(1, { timeout: 90_000 });
  // of what was there, only the headers: is it still the same map?
  const twice = before.filter((url) => {
    const { pathname, searchParams } = new URL(url);
    return again.includes(`${pathname} ${searchParams.get("owm-range")}`);
  });
  expect(twice.every((url) => url.endsWith("bytes%3D0-16383"))).toBe(true);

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
    await drawn(page);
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
            (await fetch(`/tiles/${name}.pmtiles?r=`, { headers: { range: "bytes=0-16383" } }))
              .status,
        ),
      ),
    );
    expect(status).toEqual([206, 206]);
    await drawn(page);

    // The preview has its own camera and reads the download even on a fresh offline page.
    await page.getByRole("button", { name: "Settings" }).click();
    const show = saved.getByRole("button", { name: /^Show coverage of / });
    await show.click();
    const preview = page.getByRole("dialog");
    await expect(preview.locator(".offline-outline")).toBeVisible();
    await expect(preview).toContainText("zoom levels 8–15");
    await expect
      .poll(async () => (await preview.locator("canvas").screenshot()).length, { timeout: 20_000 })
      .toBeGreaterThan(40_000);
    await expect(preview.getByRole("alert")).toHaveCount(0);
    await preview.getByRole("button", { name: "Close", exact: true }).click();
    await expect(show).toBeFocused();
    await page.getByRole("button", { name: "Back", exact: true }).click();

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
  await expect(notice).toBeHidden({ timeout: 20_000 });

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

test("two areas saved from different versions both draw on a stuck connection and offline", {
  tag: ["@desktop", "@draws"],
}, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto("/#map=14/50.9413/6.9583");
  test.skip(
    await page.evaluate(() => "__owmLoadAll" in window),
    "needs the production build's service worker (OWM_BASE_URL is a dev server)",
  );
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  const saved = page.locator(".offline-areas li");
  const wifiOnly = page.getByRole("checkbox", { name: /only on detected Wi-Fi/ });
  for (const [i, view] of ["14/50.9413/6.9583", "14/50.7374/7.0982"].entries()) {
    await page.evaluate((hash) => {
      location.hash = `#map=${hash}`;
    }, view);
    await page.getByRole("button", { name: "Settings" }).click();
    await wifiOnly.uncheck();
    await page.getByRole("button", { name: /^Save this view/ }).click();
    await expect(saved).toHaveCount(i + 1, { timeout: 90_000 });
  }
  // the second area as if the archives had been rebuilt before it was saved
  const liveTag = await page.evaluate(async () => {
    const areas = (await caches.keys()).filter((name) => name.startsWith("owm-area-"));
    const cache = await caches.open(areas[1] as string);
    let tag: string | null = null;
    for (const request of await cache.keys()) {
      if (!request.url.includes(".pmtiles?")) continue;
      const response = (await cache.match(request)) as Response;
      const headers = new Headers(response.headers);
      if (request.url.includes("/tiles/basemap.pmtiles?")) tag = headers.get("etag");
      headers.set("etag", '"rebuilt"');
      await cache.put(request, new Response(await response.blob(), { headers }));
    }
    return tag;
  });
  expect(liveTag).toBeTruthy();

  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  // The live header matches Cologne. Bonn needs a different version, and every
  // request after the header hangs, including checks for a working connection.
  const basemap = (url: URL) => url.pathname === "/tiles/basemap.pmtiles";
  let release = () => {};
  const stuck = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = false;
  await context.route(basemap, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("r") !== "0-16383") {
      if (url.search) waiting = true;
      await stuck;
    }
    await route.continue();
  });
  const notice = page.locator(".offline-notice");
  let freshTag: string | undefined;
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (
      basemap(url) &&
      url.searchParams.has("v") &&
      url.searchParams.get("r") !== "0-16383" &&
      response.ok()
    )
      freshTag = response.headers().etag;
  });
  const move = async (view: string) => {
    await page.evaluate(() => {
      location.hash = "#map=14/52.52/13.4";
    });
    await mapSize(page).toBeLessThan(200_000);
    await page.evaluate((hash) => {
      location.hash = `#map=${hash}`;
    }, view);
    await drawn(page);
  };
  try {
    await page.reload();
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
    await expect.poll(() => waiting, { timeout: 20_000 }).toBe(true);
    await drawn(page);
    await expect(notice).toContainText("Showing a saved map");
    await move("14/50.9413/6.9583");
    await move("14/50.7374/7.0982");
  } finally {
    release();
    await context.unrouteAll({ behavior: "wait" });
  }
  // Even though the live header hasn't changed, Bonn must start reading live tiles.
  await expect.poll(() => freshTag, { timeout: 30_000 }).toBe(liveTag);
  await expect(notice).toBeHidden({ timeout: 20_000 });
  await drawn(page);

  await cdp.send("Network.clearBrowserCache");
  await cdp.detach();
  await context.setOffline(true);
  await page.reload(); // in the second area
  await drawn(page);
  // and on to the first one in the same session, across a place that isn't saved
  await move("14/50.9413/6.9583");
});
