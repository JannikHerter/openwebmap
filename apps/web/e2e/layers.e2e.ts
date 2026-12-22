import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, jumpTo, mapIdle, type Page, test } from "./fixtures.ts";

/** Map layers: aerial imagery (places service proxy), terrain, contours, persistence. */

test.skip(({ devBuild }) => !devBuild, "needs window.__owmMap of the dev build");

type DevMap = {
  loaded: () => boolean;
  getLayer: (id: string) => unknown;
  getLayoutProperty: (id: string, p: string) => unknown;
  getTerrain: () => { source: string } | null;
  getPitch: () => number;
  isMoving: () => boolean;
  isSourceLoaded: (id: string) => boolean;
  querySourceFeatures: (id: string, o: { sourceLayer: string }) => unknown[];
};

async function mapReady(page: Page) {
  await page.waitForFunction(() => (window as unknown as { __owmMap?: DevMap }).__owmMap?.loaded());
}

/**
 * How many features the app has given a GeoJSON source. For `expect.poll`, not
 * `page.waitForFunction`: that one doesn't await an async predicate, its promise counts as a
 * truthy answer at once.
 */
function sourceDataCount(page: Page, id: string) {
  return page.evaluate(async (sourceId) => {
    const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
    const source = map?.getSource(sourceId) as import("maplibre-gl").GeoJSONSource | undefined;
    const data = (await source?.getData()) as { features?: unknown[] } | undefined;
    return data?.features?.length ?? 0;
  }, id);
}

function hasLayer(page: Page, id: string) {
  return page.evaluate(
    (layer) => Boolean((window as unknown as { __owmMap?: DevMap }).__owmMap?.getLayer(layer)),
    id,
  );
}

/**
 * Waits until the camera has stopped, bounded only by the test's timeout: a button's camera
 * animation (MapLibre's easeTo) is moving from the click on, until its last frame.
 */
function cameraAtRest(page: Page) {
  return page.waitForFunction(
    () => !(window as unknown as { __owmMap: DevMap }).__owmMap.isMoving(),
  );
}

function pitch(page: Page) {
  return page.evaluate(() => (window as unknown as { __owmMap: DevMap }).__owmMap.getPitch());
}

async function openLayers(page: Page) {
  await page.getByRole("button", { name: "Map layers" }).click();
  await expect(page.getByRole("dialog", { name: "Map layers" })).toBeVisible();
}

const imageryTile = /\/api\/places\/v1\/imagery\/\d+\/\d+\/\d+(\?v=\d+)?$/;

test("satellite layer loads aerial imagery tiles for Amsterdam and Köln", async ({ page }) => {
  await page.goto("/#map=15/52.373/4.893");
  await mapReady(page);
  await openLayers(page);
  const amsterdam = page.waitForResponse((r) => imageryTile.test(r.url()) && r.status() === 200);
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  const res = await amsterdam;
  expect(res.headers()["content-type"]).toMatch(/^image\//);
  expect(res.headers()["x-imagery-source"]).toBe("nl");
  await expect(page.getByRole("button", { name: "Satellite", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // (on phones the picker's sheet covers the credit)
  await page.getByRole("button", { name: "Close" }).click();
  const credit = page.locator(".imagery-credit");
  await expect(credit).toContainText("PDOK");
  // CC BY and Datenlizenz Deutschland ask for a link to the licence the credit names
  await expect(credit.getByRole("link", { name: "CC BY 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by/4.0/",
  );

  const koeln = page.waitForResponse(
    (r) => imageryTile.test(r.url()) && r.headers()["x-imagery-source"] === "de-nw",
  );
  await jumpTo(page, { center: [6.9583, 50.9413], zoom: 16 });
  const tile = await koeln;
  expect(tile.status()).toBe(200);
  expect(tile.headers()["content-type"]).toMatch(/^image\//);
  await expect(credit).toContainText("Land NRW");
  const licence = credit.getByRole("link", { name: "dl-de/zero-2-0" });
  await expect(licence).toHaveAttribute("href", "https://www.govdata.de/dl-de/zero-2-0");
  // a link on the box the map can be dragged through
  await licence.click({ trial: true });
});

test("zoomed out past the imagery, the credit doesn't ask about the area", {
  tag: "@desktop",
}, async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/places/v1/imagery/sources")) asked.push(r.url());
  });
  // on the globe: the only way out that far
  await page.addInitScript(() =>
    localStorage.setItem("owm:map-layers", JSON.stringify({ base: "satellite", globe: true })),
  );
  await page.goto("/#map=4/51/10");
  await mapReady(page);
  await expect(page.locator(".imagery-credit")).toHaveText("Zoom in to see satellite images");
  expect(asked).toEqual([]);
});

test("the imagery credit comes back after a failed request", { tag: "@desktop" }, async ({
  page,
}) => {
  // seen while other worktrees ran Docker containers: the request for the view's publishers
  // failed, and the credit stayed away until the map moved
  let requests = 0;
  await page.route(/\/api\/places\/v1\/imagery\/sources\?/, (route) =>
    requests++ === 0 ? route.abort("aborted") : route.continue(),
  );
  await page.goto("/#map=15/52.373/4.893");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await expect(page.locator(".imagery-credit")).toContainText("PDOK", { timeout: 10_000 });
  expect(requests).toBeGreaterThanOrEqual(2);
});

test("an aerial tile the publisher was too busy for is loaded again", { tag: "@desktop" }, async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const refused = new Set<string>();
  const retried: string[] = [];
  await page.route(imageryTile, async (route) => {
    const url = route.request().url();
    // every tile once: a single one might already be out of the view when its retry is due
    if (!refused.has(url)) {
      refused.add(url);
      await route.fulfill({ status: 503, headers: { "retry-after": "5" }, body: "busy" });
    } else {
      retried.push(url);
      // the map draws frames while the retry is on its way: a retried tile without an image
      // must not count as drawable (it threw "reading 'bind'" in every frame, MapLibre #8612)
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.continue();
    }
  });
  await page.goto("/#map=15/52.373/4.893");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await expect.poll(() => refused.size, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(() => retried.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await mapIdle(page);
  expect(errors).toEqual([]);
});

test("the map stays usable while aerial tiles are still loading", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto("/#map=15/52.373/4.893");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-imagery")).toBe(true);
  // a publisher that doesn't answer at all during the next page load
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(imageryTile, async (route) => {
    await held;
    await route.abort().catch(() => {});
  });
  try {
    await page.reload();
    await expect(page.locator(".imagery-credit")).toContainText("PDOK", { timeout: 10_000 });
    await openLayers(page);
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await expect.poll(() => hasLayer(page, "owm-imagery")).toBe(false);
  } finally {
    release();
  }
});

test("phones start with the attribution collapsed, the (i) button opens it", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "mobile layout only");
  // the relief credits too: the opened attribution runs over several lines
  await page.addInitScript(() =>
    localStorage.setItem("owm:map-layers", JSON.stringify({ terrain: true })),
  );
  await page.goto("/#map=12/47.47/11.06");
  await mapReady(page);
  const attribution = page.locator(".maplibregl-ctrl-attrib");
  await expect(attribution).toContainText("Mapterhorn");
  await expect(attribution).toHaveClass(/maplibregl-compact/);
  await expect(attribution).not.toHaveClass(/maplibregl-compact-show/);
  await attribution.locator("summary").click();
  await expect(attribution).toHaveClass(/maplibregl-compact-show/);
  // the opened attribution is several lines long: the map buttons move up above it
  const top = async () => (await attribution.boundingBox())?.y ?? 0;
  const buttonsBottom = async () => {
    const box = await page.locator(".map-controls").boundingBox();
    return box ? box.y + box.height : Number.POSITIVE_INFINITY;
  };
  await expect.poll(async () => (await top()) - (await buttonsBottom())).toBeGreaterThan(0);
  await expect(page.locator(".maplibregl-ctrl-scale")).toBeHidden();
});

/** The app's automatic choice on a browser that draws WebGL on the CPU. */
async function reportSoftwareRenderer(page: Page) {
  await page.addInitScript(() => {
    // The test suite normally forces full detail on every device.
    localStorage.removeItem("owm:map-detail");
    // Only the real map reports software rendering. A throwaway probe reports hardware.
    const original = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key) {
      if (key === this.RENDERER || key === 0x9246 /* UNMASKED_RENDERER_WEBGL */)
        return this.canvas instanceof HTMLCanvasElement && this.canvas.isConnected
          ? "SwiftShader"
          : "NVIDIA";
      return original.call(this, key);
    };
  });
}

test("the map detects software rendering on its own canvas and still permits full detail", {
  tag: "@sharp",
}, async ({ page }) => {
  await reportSoftwareRenderer(page);
  await page.goto("/#map=12/50.9413/6.9583");
  await mapReady(page);
  const detail = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      return {
        lite: map.getPaintProperty("water", "fill-antialias") === false,
        ratio: map.getPixelRatio(),
      };
    });
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  await expect.poll(detail).toEqual({ lite: true, ratio });
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radio", { name: /^Full/ }).check();
  await expect.poll(detail).toEqual({ lite: false, ratio });
});

test("the light map is drawn coarsely while it moves and sharply at rest", {
  tag: "@desktop",
}, async ({ page }) => {
  // larger than Full HD: the moving map gets fewer pixels than the window has
  await page.setViewportSize({ width: 2200, height: 1200 });
  await reportSoftwareRenderer(page);
  await page.goto("/#map=12/50.9413/6.9583");
  await mapReady(page);
  const canvas = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      return map.getCanvas().width / map.getContainer().clientWidth;
    });
  await expect.poll(canvas).toBeGreaterThanOrEqual(1);
  await page.evaluate(async () => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const events: string[] = [];
    Object.assign(window, { __events: events });
    for (const type of ["movestart", "moveend", "resize"] as const)
      map.on(type, () => events.push(type));
    // longer than any frame takes on a busy machine: stopped once it was drawn coarsely
    map.panBy([300, 0], { duration: 60_000 });
    await new Promise<void>((resolve) => {
      map.on("render", () => {
        if (map.getCanvas().width < map.getContainer().clientWidth) resolve();
      });
    });
    map.stop();
  });
  await expect.poll(canvas).toBeGreaterThanOrEqual(1);
  // changing the resolution is neither a move nor a new window size
  const events = await page.evaluate(() => (window as unknown as { __events: string[] }).__events);
  expect(events).toEqual(["movestart", "moveend"]);
});

test("the light map detail applies at once and is remembered", { tag: "@desktop" }, async ({
  page,
}) => {
  const antialias = () =>
    page.evaluate(() =>
      (
        window as unknown as { __owmMap: { getPaintProperty(id: string, p: string): unknown } }
      ).__owmMap.getPaintProperty("water", "fill-antialias"),
    );
  await page.goto("/#map=12/50.9413/6.9583");
  await mapReady(page);
  expect(await antialias()).not.toBe(false);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radio", { name: /^Light \(/ }).check();
  await expect.poll(antialias).toBe(false);
  await page.reload();
  await mapReady(page);
  expect(await antialias()).toBe(false);
});

test("rain radar shows one DWD image per frame with a time slider", async ({ page }) => {
  // DWD renders images in seconds and is not ours to load-test: frames and images are canned
  const base = Date.parse("2026-11-24T15:00:00Z");
  const frames = Array.from({ length: 13 }, (_, i) => {
    const time = new Date(base + (i - 4) * 15 * 60_000).toISOString();
    return { id: time.slice(0, 16).replace(/[-:T]/g, ""), time, forecast: i > 4 };
  });
  await page.route("**/api/places/v1/radar/frames", (route) =>
    route.fulfill({
      json: { frames, now: frames[4]?.id, minZoom: 4, maxZoom: 10, bounds: [1.5, 45.5, 18.5, 56] },
    }),
  );
  // 1×1 transparent PNG
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.route(/\/api\/places\/v1\/radar\/\d{12}\//, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: png }),
  );
  await page.goto("/#map=8/51.0/7.0");
  await mapReady(page);
  await openLayers(page);
  const image = page.waitForResponse(
    // (naming the national products it credits: they're drawn in only then)
    (r) =>
      /\/api\/places\/v1\/radar\/\d{12}\/image\?sources=meteoswiss,geosphere$/.test(r.url()) &&
      r.status() === 200,
    { timeout: 40_000 },
  );
  await page.getByRole("button", { name: "Rain radar", exact: true }).click();
  expect((await image).headers()["content-type"]).toBe("image/png");
  await expect.poll(() => hasLayer(page, "owm-radar")).toBe(true);
  // Switzerland's and Austria's products are drawn into the frames: credited with DWD
  await expect(page.locator(".maplibregl-ctrl-attrib")).toContainText(
    "Deutscher Wetterdienst (CC BY 4.0), MeteoSwiss (CC BY 4.0), GeoSphere Austria (CC BY 4.0)",
  );
  await expect(page.locator(".maplibregl-ctrl-attrib")).toContainText("Deutscher Wetterdienst");
  const slider = page.getByRole("slider", { name: "Radar time" });
  await expect(slider).toBeVisible();
  const last = await slider.getAttribute("max");
  await slider.fill(String(last));
  await expect(page.locator(".radar-time")).toContainText("forecast");
  await slider.fill("4");
  await expect(page.locator(".radar-time")).toContainText("Now");
  await page.getByRole("button", { name: "Rain radar", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-radar")).toBe(false);
  await expect(slider).toBeHidden();
});

test("rain radar asks again for a frame that loaded slowly", { tag: "@desktop" }, async ({
  page,
}) => {
  // the server gives the Swiss and Austrian data 6 s, then answers with DWD's image alone and
  // draws them in afterwards: a slow first answer is asked for again after 15 and 60 s (any
  // frame in the radar's first minute is too; radar-again.test.ts tells the two rules apart)
  await page.clock.install();
  const time = "2026-11-24T15:00:00.000Z";
  const frames = [{ id: "202611241500", time, forecast: false }];
  await page.route("**/api/places/v1/radar/frames", (route) =>
    route.fulfill({
      json: { frames, now: "202611241500", minZoom: 4, maxZoom: 10, bounds: [1.5, 45.5, 18.5, 56] },
    }),
  );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const asked: string[] = [];
  let answer = () => {};
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(/\/api\/places\/v1\/radar\/\d{12}\//, async (route) => {
    asked.push(new URL(route.request().url()).search);
    await slow;
    await route.fulfill({ status: 200, contentType: "image/png", body: png });
  });
  await page.goto("/#map=8/51.0/7.0");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Rain radar", exact: true }).click();
  const first = "?sources=meteoswiss,geosphere";
  await expect.poll(() => asked).toEqual([first]);
  await page.clock.fastForward(6_000);
  answer();
  // the frame is drawn: the two waits start
  await mapIdle(page);
  await page.clock.fastForward(15_000);
  await expect.poll(() => asked).toEqual([first, `${first}&again=1`]);
  await page.clock.fastForward(45_000);
  await expect.poll(() => asked).toEqual([first, `${first}&again=1`, `${first}&again=2`]);
});

test("air quality layer: a dot per station, a legend, and what was measured on click", async ({
  page,
}) => {
  const station = (id: string, name: string, lon: number, lat: number, index: number) => ({
    id,
    name,
    lon,
    lat,
    index,
    measuredAt: new Date(Date.now() - 3600_000).toISOString(),
    components: [{ code: "NO2", value: 61, unit: "µg/m³" }],
    source: "Umweltbundesamt",
    license: "dl-de/by-2-0",
  });
  await page.route("**/api/places/v1/air/stations", (route) =>
    route.fulfill({
      json: {
        stations: [
          station("uba:1", "Köln Turiner Straße", 6.9583, 50.9413, 2),
          station("uba:2", "Köln-Chorweiler", 6.8869, 51.0193, 0),
        ],
      },
    }),
  );
  await page.goto("/#map=12/50.9413/6.9583");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Air quality", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-air-stations")).toBe(true);
  const legend = page.getByRole("region", { name: "Air quality" });
  await expect(legend).toContainText("Very good");
  await expect(legend).toContainText("Very poor");
  await expect(legend).toContainText("Nothing is estimated between them");
  await expect(page.locator(".maplibregl-ctrl-attrib")).toContainText("IRCEL-CELINE");
  // on phones the credits are folded away: the link, not its role
  await expect(
    page.locator(".maplibregl-ctrl-attrib a", { hasText: "dl-de/by-2-0" }),
  ).toHaveAttribute("href", "https://www.govdata.de/dl-de/by-2-0");
  await page.keyboard.press("Escape"); // close the layer picker
  // the station in the middle of the map
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __owmMap: { queryRenderedFeatures: (o: { layers: string[] }) => unknown[] };
            }
          ).__owmMap.queryRenderedFeatures({ layers: ["owm-air-stations"] }).length,
      ),
    )
    .toBeGreaterThan(0);
  const box = await page.locator(".maplibregl-canvas").boundingBox();
  if (!box) throw new Error("no map");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const popup = page.locator(".air-popup");
  await expect(popup).toContainText("Air quality: Moderate");
  await expect(popup).toContainText("Köln Turiner Straße");
  await expect(popup).toContainText("NO2 61 µg/m³");
  await expect(popup).toContainText("Umweltbundesamt");
  // the licence's name links to its text, as CC BY and Datenlizenz Deutschland ask
  await expect(popup.getByRole("link", { name: "dl-de/by-2-0" })).toHaveAttribute(
    "href",
    "https://www.govdata.de/dl-de/by-2-0",
  );
  // the click is the station's, not a dropped pin
  await expect(page).not.toHaveURL(/[?&]place=/);
  await openLayers(page);
  await page.getByRole("button", { name: "Air quality", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-air-stations")).toBe(false);
  await expect(legend).toBeHidden();
});

test("terrain hillshade and contour lines appear", { tag: "@desktop" }, async ({ page }) => {
  await page.goto("/#map=12/47.47/11.06"); // Garmisch-Partenkirchen
  await mapReady(page);
  await openLayers(page);
  const dem = page.waitForResponse(
    (r) => r.url().includes("/tiles/terrain.pmtiles") && r.status() < 300,
  );
  await page.getByRole("button", { name: "Terrain", exact: true }).click();
  await dem;
  await expect.poll(() => hasLayer(page, "owm-hillshade")).toBe(true);
  await page.getByRole("button", { name: "Contour lines", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-contour-lines"), { timeout: 15_000 }).toBe(true);
  // contours are generated in the browser from the terrain tiles: there once they are loaded
  await mapIdle(page);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __owmMap: DevMap }).__owmMap.querySourceFeatures("owm-contours", {
          sourceLayer: "contours",
        }).length,
    ),
  ).toBeGreaterThan(0);
});

test("contour workers draw the same tiles as the page fallback", { tag: "@desktop" }, async ({
  page,
}) => {
  // Only contours read terrain here. Catch a worker script that silently falls back
  // to the page even in a browser with all the worker APIs.
  await page.addInitScript(() => {
    window.createImageBitmap = new Proxy(window.createImageBitmap, {
      apply(decode, receiver, args) {
        if (args[0] instanceof Blob && args[0].type === "image/webp") performance.mark("page-dem");
        return Reflect.apply(decode, receiver, args);
      },
    });
  });
  async function tiles(fallback: boolean) {
    if (fallback) await page.reload();
    else await page.goto("/#map=13/47.425/11.03");
    await mapReady(page);
    if (fallback) {
      // MapLibre has already started its own workers.
      await page.evaluate(() => {
        Object.defineProperty(window, "Worker", { value: undefined });
      });
    }
    await openLayers(page);
    const contours = page.getByRole("button", { name: "Contour lines", exact: true });
    await contours.click();
    await expect.poll(() => hasLayer(page, "owm-contour-labels"), { timeout: 15_000 }).toBe(true);
    await mapIdle(page);
    const result = await page.evaluate(async () => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      const manager = map.style.tileManagers["owm-contours"];
      if (!manager) throw new Error("Missing contour source");
      const ids = manager.getRenderableIds().sort();
      const hashes = await Promise.all(
        ids.map(async (id) => {
          const bytes = manager.getTileByID(id)?.latestRawTileData;
          if (!bytes?.byteLength) throw new Error(`Missing contour data for ${id}`);
          return [id, Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))];
        }),
      );
      return { hashes, decodedOnPage: performance.getEntriesByName("page-dem").length > 0 };
    });
    expect(result.decodedOnPage).toBe(fallback);
    expect(result.hashes.length).toBeGreaterThan(0);
    await contours.click();
    await expect.poll(() => hasLayer(page, "owm-contour-lines")).toBe(false);
    return result.hashes;
  }
  const generated = await tiles(false);
  expect(await tiles(true)).toEqual(generated);
});

test("layer choice is remembered after a reload", { tag: "@desktop" }, async ({ page }) => {
  await page.goto("/#map=14/52.373/4.893");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await page.getByRole("button", { name: "Terrain", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-imagery")).toBe(true);
  await page.reload();
  await mapReady(page);
  expect(await hasLayer(page, "owm-imagery")).toBe(true);
  expect(await hasLayer(page, "owm-hillshade")).toBe(true);
  await openLayers(page);
  await expect(page.getByRole("button", { name: "Satellite", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // back to the map
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-imagery")).toBe(false);
  expect(await hasLayer(page, "owm-hillshade")).toBe(true);
});

test("3D view with terrain tilts the map onto the relief", async ({ page }) => {
  await page.goto("/#map=12/47.47/11.06");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Terrain", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-hillshade")).toBe(true);
  await page.getByRole("button", { name: "Close" }).click();
  const button3d = page.getByRole("button", { name: "3D view" });
  // The button only shows the tilt once the camera got there, and the 3D terrain comes after
  // that (src/map/MapView.tsx). The animation's frames alone could outlast an assertion's 5 s
  // on a busy machine, so wait for the camera and then for the terrain, not for a time.
  await button3d.click();
  await cameraAtRest(page);
  expect(await pitch(page)).toBeGreaterThan(60);
  await page.waitForFunction(
    () =>
      (window as unknown as { __owmMap: DevMap }).__owmMap.getTerrain()?.source === "owm-terrain",
  );
  await expect(button3d).toHaveAttribute("aria-pressed", "true");
  // without terrain the 3D button zooms to street level for the buildings; with it, not
  const zoom = await page.evaluate(() =>
    Number(window.location.hash.match(/map=([\d.]+)/)?.[1] ?? 0),
  );
  expect(zoom).toBeLessThan(14);
  await button3d.click();
  await cameraAtRest(page);
  expect(await pitch(page)).toBe(0);
  await page.waitForFunction(
    () => (window as unknown as { __owmMap: DevMap }).__owmMap.getTerrain() === null,
  );
  await expect(button3d).toHaveAttribute("aria-pressed", "false");
});

test("tilted, the POIs behind 3D buildings hide; on their own building they stay", {
  tag: "@desktop",
}, async ({ page }) => {
  // Munich's Frauenkirche, seen from the south-west: its towers stand in front of the old town
  await page.goto("/#map=17.6/48.1386/11.5736/60/70");
  await mapReady(page);
  const pois = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      const seen = new Map<unknown, { name: string; hidden: boolean }>();
      for (const f of map.queryRenderedFeatures({ layers: ["pois"] }))
        seen.set(f.id, {
          name: String(f.properties.name ?? ""),
          hidden: f.state.occluded === true,
        });
      const all = [...seen.values()];
      return {
        count: all.length,
        hidden: all.filter((p) => p.hidden).length,
        church: all.find((p) => p.name === "Frauenkirche")?.hidden,
      };
    });
  await expect.poll(async () => (await pois()).hidden, { timeout: 30_000 }).toBeGreaterThan(20);
  const tilted = await pois();
  // the streets in view stay labelled, and so does the church under its own towers
  expect(tilted.hidden).toBeLessThan(tilted.count * 0.8);
  expect(tilted.church).toBe(false);
  // flat again: nothing hides
  await jumpTo(page, { pitch: 0 });
  await expect.poll(async () => (await pois()).hidden, { timeout: 15_000 }).toBe(0);
});

test("traffic flow lines are drawn from the compact road shapes (NDW, Amsterdam)", {
  tag: "@desktop",
}, async ({ page }) => {
  const shapes = page.waitForResponse((r) => r.url().includes("/api/traffic/v1/flow/shapes"));
  await page.goto("/#map=12/52.3730/4.8900");
  await mapReady(page);
  expect((await shapes).url()).toContain("format=polyline");
  // the lines are set once shapes and speeds are in, and drawn from the map's next idle on
  await expect
    .poll(() => sourceDataCount(page, "owm-flow"), { timeout: 15_000 })
    .toBeGreaterThan(0);
  await mapIdle(page);
  expect(
    await page.evaluate(() => {
      const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
      return (map.querySourceFeatures as (id: string) => unknown[])("owm-flow").length;
    }),
  ).toBeGreaterThan(50);
});

test("returning to a traffic grid restores both layers only while every reply is fresh", {
  tag: "@desktop",
}, async ({ page }) => {
  const start = Date.parse("2026-03-01T10:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.setFixedTime(start);
  const requests: number[] = [];
  let changed = false;
  // The first speeds after the change are still the ones for the old ids.
  let staleSpeeds = 1;
  const line: [number, number][] = [
    [4.88, 52.373],
    [4.9, 52.373],
  ];
  await page.route(
    (url) => /^\/api\/traffic\/v1\/(flow\/(shapes|speeds)|events)$/.test(url.pathname),
    (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      const zoom = Number(searchParams.get("zoom"));
      requests.push(zoom);
      const n = changed ? 32 : zoom;
      const speeds = pathname.endsWith("speeds");
      // The speeds have spent 26 of their 30 seconds in the HTTP cache already.
      const date = new Date(start - (speeds && zoom === 11 && !changed ? 26_000 : 0));
      const headers = { date: date.toUTCString(), "cache-control": "public, max-age=30" };
      const json = pathname.endsWith("shapes")
        ? {
            epoch: changed ? "new ids" : "e",
            precision: 5,
            sources: ["ndw-speed"],
            features: [[1, 0, encodePolyline(line, 5)]],
          }
        : speeds
          ? {
              epoch: changed && staleSpeeds-- <= 0 ? "new ids" : "e",
              speeds: [[1, n, 50, 2]],
              measuredAt: {},
            }
          : {
              type: "FeatureCollection",
              features: [
                {
                  type: "Feature",
                  geometry: { type: "Point", coordinates: [4.89, 52.373] },
                  properties: { id: `jam-${n}`, kind: "jam", active: true, source: "autobahn" },
                },
              ],
            };
      return route.fulfill({ json, headers });
    },
  );
  const drawn = (n: number) =>
    expect
      .poll(
        () =>
          page.evaluate(() => {
            const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
            const first = (layer: string) =>
              map.queryRenderedFeatures({ layers: [layer] })[0]?.properties;
            return [first("owm-flow-line")?.speedKph, first("owm-events-icon")?.id];
          }),
        { timeout: 15_000 },
      )
      .toEqual([n, `jam-${n}`]);
  await page.goto("/#map=11/52.3730/4.8900");
  await mapReady(page);
  await drawn(11);
  await jumpTo(page, { zoom: 12 });
  await drawn(12);
  await jumpTo(page, { zoom: 11 });
  await drawn(11);

  // Start the next gesture while a hit's debounce is still pending. Its timer
  // fires mid-zoom at 10.5, a grid that should never be requested.
  await page.clock.pauseAt(start + 1000);
  await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    map.jumpTo({ zoom: 12 });
    map.easeTo({ zoom: 9, duration: 600, easing: (t) => t });
  });
  await page.clock.runFor(700);
  await page.clock.resume();
  await drawn(9);
  expect(requests).toEqual([11, 11, 11, 12, 12, 12, 9, 9, 9]);

  changed = true;
  await page.clock.setFixedTime(start + 5_000);
  await jumpTo(page, { zoom: 11 });
  await drawn(32);
  // both halves of the flow once more, to get matching ids
  expect(requests.filter((zoom) => zoom === 11)).toHaveLength(8);
});

test("a flow line's popup shows its speeds in the UI's language (Dutch)", async ({ page }) => {
  // one NDW segment in central Amsterdam, 32 km/h of 50 at free flow: the test is about the
  // popup, not about what the live feed measures right now
  await page.addInitScript(() => localStorage.setItem("owm:language", '"nl"'));
  // A detailed shape reused on the next speed refresh. Exercise the partial update
  // through MapLibre's workers and hit testing, not just the source's in-memory data.
  const line: Array<[number, number]> = Array.from({ length: 25 }, (_, i) => [
    4.884 + i * 0.0005,
    52.373,
  ]);
  let speed = 46;
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/shapes",
    (route) =>
      route.fulfill({
        json: {
          epoch: "e2e",
          precision: 5,
          sources: ["ndw-speed"],
          features: [[1, 0, encodePolyline(line, 5)]],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/speeds",
    (route) =>
      route.fulfill({
        json: {
          epoch: "e2e",
          speeds: [[1, speed, 50, speed === 46 ? 0 : 2]],
          measuredAt: { "ndw-speed": new Date().toISOString() },
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/events",
    (route) => route.fulfill({ json: { type: "FeatureCollection", features: [] } }),
  );
  await page.goto("/#map=15/52.3730/4.8900");
  await expect
    .poll(() => sourceDataCount(page, "owm-flow"), { timeout: 15_000 })
    .toBeGreaterThan(0);
  await mapIdle(page);
  const drawnSpeed = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      return map.queryRenderedFeatures({ layers: ["owm-flow-line"] })[0]?.properties.speedKph;
    });
  await expect.poll(drawnSpeed).toBe(46);
  speed = 32;
  await page.clock.setFixedTime(new Date(Date.now() + 90_000));
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(drawnSpeed).toBe(32);
  await mapIdle(page);
  // a point of the line without a label or POI icon on it (a click there opens the place),
  // on screen and not under a panel: the middle of the line's width, in whole pixels (the
  // line is drawn a few pixels beside its geometry, line-offset: the side of the road)
  const at = await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const canvas = map.getCanvas();
    const rect = canvas.getBoundingClientRect();
    for (let i = 1; i < 20; i++) {
      const p = map.project([4.884 + (0.012 * i) / 20, 52.373]);
      const x = Math.round(p.x);
      const on: number[] = [];
      for (let y = Math.round(p.y) - 10; y <= Math.round(p.y) + 10; y++) {
        if (document.elementFromPoint(rect.left + x, rect.top + y) !== canvas) continue;
        const hits = map.queryRenderedFeatures([x, y]);
        if (
          hits.some((f) => f.layer.id === "owm-flow-line") &&
          !hits.some((f) => f.layer.type === "symbol")
        )
          on.push(y);
      }
      const y = on[Math.floor(on.length / 2)];
      if (on.length >= 3 && y !== undefined) return { x, y };
    }
    return null;
  });
  expect(at).not.toBeNull();
  const canvas = page.locator(".maplibregl-canvas");
  const box = await canvas.boundingBox();
  const x = (box?.x ?? 0) + (at?.x ?? 0);
  const y = (box?.y ?? 0) + (at?.y ?? 0);
  await page.mouse.move(x, y);
  await expect(canvas).toHaveCSS("cursor", "pointer");
  await page.mouse.click(x, y);
  await expect(page.locator(".traffic-popup strong")).toHaveText("32 km/u");
  await expect(page.locator(".traffic-popup .muted")).toHaveText(
    "≈ 50 km/u bij vrije doorstroming",
  );
});

type TrafficEventMock = {
  id: string;
  geometry: { type: "LineString"; coordinates: [number, number][] };
  brief: Record<string, unknown>;
  details: Record<string, unknown>;
};

/**
 * One traffic event on the map, no live flow: the tests are about the popup, not about what the
 * live feeds have right now. Returns the URLs the map asked the event list from.
 */
async function mockTrafficEvent(
  page: Page,
  { id, geometry, brief, details }: TrafficEventMock,
  { flowDown = false } = {},
) {
  // no live flow either (or, with `flowDown`, a traffic service that can't give the flow lines)
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/shapes",
    (route) => route.fulfill({ json: { epoch: "e2e", precision: 5, sources: [], features: [] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/speeds",
    (route) =>
      flowDown
        ? route.fulfill({ status: 503, json: { error: "e2e: no flow" } })
        : route.fulfill({ json: { epoch: "e2e", speeds: [], measuredAt: {} } }),
  );
  const asked: URL[] = [];
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/events",
    (route) => {
      asked.push(new URL(route.request().url()));
      return route.fulfill({
        json: {
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry, properties: { id, ...brief } }],
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/traffic/v1/events/${encodeURIComponent(id)}`,
    (route) =>
      route.fulfill({
        json: { type: "Feature", id, geometry, properties: { id, ...brief, ...details } },
      }),
  );
  return asked;
}

/** Waits until the mocked event is drawn on the map and the map stands still. */
async function eventDrawn(page: Page) {
  await expect
    .poll(() => sourceDataCount(page, "owm-events"), { timeout: 15_000 })
    .toBeGreaterThan(0);
  await mapIdle(page);
}

test("a traffic event's popup loads its details (the map has brief events)", async ({ page }) => {
  // one closure in central Amsterdam (an NDW one, shortened)
  const id = "ndw-closures:NDW18_9b08e727-6275-41ee-8106-8a23faae3ee6";
  const asked = await mockTrafficEvent(page, {
    id,
    geometry: {
      type: "LineString",
      coordinates: [
        [4.8895, 52.3765],
        [4.8905, 52.3755],
      ],
    },
    brief: {
      source: "ndw-closures",
      kind: "closure",
      active: true,
      blocking: false,
      measure: "carriagewayClosures",
    },
    details: {
      title: "Carriageway closed – Gemeente Amsterdam",
      description: ["Gemeente Amsterdam"],
      cause: "roadMaintenance",
      startsAt: "2026-11-13T12:43:16Z",
      endsAt: "2099-12-18T06:00:00Z",
    },
  });
  await page.goto("/#map=13/52.3730/4.8900");
  // the event is on the map (its data set, then drawn), and still where it is for the click
  await eventDrawn(page);
  // the map asked for the brief events (no texts): the popup loads the one clicked
  expect(asked.some((u) => u.searchParams.get("brief") === "1")).toBe(true);
  const icon = await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const f = map.queryRenderedFeatures({ layers: ["owm-events-icon"] })[0];
    if (f?.geometry.type !== "Point") return null;
    const p = map.project(f.geometry.coordinates as [number, number]);
    return { x: p.x, y: p.y, hasText: "description" in f.properties };
  });
  expect(icon).not.toBeNull();
  expect(icon?.hasText).toBe(false);
  const box = await page.locator(".maplibregl-canvas").boundingBox();
  await page.mouse.click((box?.x ?? 0) + (icon?.x ?? 0), (box?.y ?? 0) + (icon?.y ?? 0));
  await expect(page.locator(".traffic-popup strong")).toHaveText(
    "Carriageway closed – Gemeente Amsterdam",
  );
  await expect(page.locator(".traffic-popup .source")).toContainText("NDW");
  // each feed line sits in a <bdi>: in an Arabic popup a German "gültig:" keeps its colon
  await expect(page.locator(".traffic-popup .description p > bdi")).toHaveText(
    "Gemeente Amsterdam",
  );
});

test("a traffic report shows before flow lines arrive and stays if they fail", {
  tag: "@desktop",
}, async ({ page }) => {
  // a closure is worth showing on its own: the flow lines failing took it off the map with them
  await mockTrafficEvent(
    page,
    {
      id: "autobahn:e2e-flow-down",
      geometry: {
        type: "LineString",
        coordinates: [
          [4.8895, 52.3765],
          [4.8905, 52.3755],
        ],
      },
      brief: { source: "autobahn", kind: "closure", active: true, blocking: true },
      details: { title: "E2E closure", description: [] },
    },
    { flowDown: true },
  );
  // Hold the failing response until we can see the closure. The reports used to wait
  // for both requests for flow data, even when the reports had arrived long before.
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/speeds",
    async (route) => {
      await held;
      await route.fallback();
    },
  );
  try {
    await page.goto("/#map=13/52.3730/4.8900");
    await eventDrawn(page);
  } finally {
    release();
  }
  await expect(
    page.getByRole("status").filter({ hasText: "Live traffic can't be loaded" }),
  ).toBeVisible();
  const drawn = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      return {
        marker: map.queryRenderedFeatures({ layers: ["owm-events-icon"] })[0]?.geometry.type,
        line: map.queryRenderedFeatures({ layers: ["owm-events-line"] })[0]?.geometry.type,
        flow: map.getLayoutProperty("owm-flow-line", "visibility"),
      };
    });
  await expect.poll(drawn).toEqual({ marker: "Point", line: "LineString", flow: "none" });
  // A later successful, empty response must retire both features.
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/events",
    (route) => route.fulfill({ json: { type: "FeatureCollection", features: [] } }),
  );
  await page.locator(".traffic-alert button").click();
  await expect.poll(drawn).toEqual({ marker: undefined, line: undefined, flow: "none" });
});

test("on a phone, popups stay on the screen and above the map buttons", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "mobile layout only");
  // a narrow phone: a popup of 320 px is wider than half of it, MapLibre alone put it past an edge
  await page.setViewportSize({ width: 360, height: 740 });
  await mockTrafficEvent(page, {
    id: "autobahn:e2e-long",
    geometry: {
      type: "LineString",
      coordinates: [
        [6.95, 50.94],
        [6.97, 50.945],
      ],
    },
    brief: {
      source: "autobahn",
      kind: "closure",
      active: true,
      blocking: true,
      measure: "carriagewayClosures",
    },
    details: {
      title:
        "A 3 Köln-Dellbrück → Köln-Mülheim: Vollsperrung zwischen Kreuz Köln-Ost und Köln-Dellbrück",
      description: [
        "Fahrbahnerneuerung, die Umleitung ist ausgeschildert über die U 12 und die U 14.",
        "Bitte beachten Sie die örtlichen Hinweise und rechnen Sie mit erheblichen Verzögerungen.",
        "Zusätzlich ist die Auffahrt Köln-Merheim in Richtung Frankfurt gesperrt.",
      ],
      cause: "roadMaintenance",
      startsAt: "2026-12-01T21:00:00Z",
      endsAt: "2099-12-15T04:00:00Z",
      updatedAt: "2026-12-01T21:00:00Z",
    },
  });
  // each report waits until the test has looked at the popup that says "Loading"
  const held: (() => void)[] = [];
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/events/autobahn%3Ae2e-long",
    async (route) => {
      await new Promise<void>((release) => held.push(release));
      await route.fallback();
    },
  );
  await page.goto("/#map=11/50.94/6.96");
  await eventDrawn(page);
  // the icon at these points of the map: the popup ran off the right edge, off the left edge,
  // and under the map buttons
  for (const [fx, fy, overButtons] of [
    [0.3, 0.45, false],
    [0.7, 0.45, false],
    [0.6, 0.6, true],
  ] as const) {
    const icon = await page.evaluate(
      async ([fx, fy]: [number, number]) => {
        const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
        const f = map.queryRenderedFeatures({ layers: ["owm-events-icon"] })[0];
        if (f?.geometry.type !== "Point") return null;
        const { width, height } = map.getCanvas().getBoundingClientRect();
        const at = map.project(f.geometry.coordinates as [number, number]);
        map.panBy([at.x - width * fx, at.y - height * fy], { animate: false });
        return map.project(f.geometry.coordinates as [number, number]);
      },
      [fx, fy] as [number, number],
    );
    expect(icon).not.toBeNull();
    await mapIdle(page);
    const box = await page.locator(".maplibregl-canvas").boundingBox();
    await page.mouse.click((box?.x ?? 0) + (icon?.x ?? 0), (box?.y ?? 0) + (icon?.y ?? 0));
    // a narrow "Loading" fits on the screen as MapLibre puts it: over its tip, not moved by
    // as much as the last popup was (MapLibre reuses the content element)
    await expect(page.locator(".traffic-popup.muted")).toHaveText("Loading…");
    const loading = await page.evaluate(async () => {
      // the popup is fitted in a ResizeObserver, by the frame after this one
      await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
      const c = document.querySelector(".maplibregl-popup-content")?.getBoundingClientRect();
      const tip = document.querySelector(".maplibregl-popup-tip")?.getBoundingClientRect();
      return c && tip && Math.abs(c.left + c.width / 2 - (tip.left + tip.width / 2));
    });
    expect(loading, `"Loading" over its tip at ${fx}`).toBeLessThan(1);
    await expect.poll(() => held.length).toBeGreaterThan(0);
    for (const release of held.splice(0)) release();
    await expect(page.locator(".traffic-popup .description")).toContainText("Fahrbahnerneuerung");
    const popup = await page.evaluate(async () => {
      await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
      const content = document.querySelector(".maplibregl-popup-content") as HTMLElement;
      const c = content.getBoundingClientRect();
      const close = document.querySelector(".maplibregl-popup-close-button") as HTMLElement;
      const x = close.getBoundingClientRect();
      // a map button the popup reaches over: the popup is the top element there
      const under = [...document.querySelectorAll<HTMLElement>(".map-controls > .map-button")]
        .filter((b) => b.offsetParent)
        .map((b) => b.getBoundingClientRect())
        .filter((r) => r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top)
        .map((r) => {
          // the middle of where they overlap
          const px = (Math.max(r.left, c.left) + Math.min(r.right, c.right)) / 2;
          const py = (Math.max(r.top, c.top) + Math.min(r.bottom, c.bottom)) / 2;
          return Boolean(document.elementFromPoint(px, py)?.closest(".maplibregl-popup"));
        });
      return {
        left: c.left,
        right: c.right,
        top: c.top,
        bottom: c.bottom,
        closeOnTop: document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2) === close,
        under,
      };
    });
    expect(popup.left, `left at ${fx}`).toBeGreaterThanOrEqual(0);
    expect(popup.right, `right at ${fx}`).toBeLessThanOrEqual(360);
    expect(popup.top, `top at ${fx}`).toBeGreaterThanOrEqual(0);
    expect(popup.bottom, `bottom at ${fx}`).toBeLessThanOrEqual(740);
    expect(popup.closeOnTop, `× at ${fx}`).toBe(true);
    expect(popup.under, `over the map buttons at ${fx}`).not.toContain(false);
    if (overButtons) expect(popup.under.length, "reaches over a map button").toBeGreaterThan(0);
    await page.locator(".maplibregl-popup-close-button").click();
    await expect(page.locator(".maplibregl-popup")).toHaveCount(0);
  }
});

test("light/dark switch keeps satellite, terrain and traffic layers", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto("/#map=13/50.9413/6.9583");
  await mapReady(page);
  await expect.poll(() => hasLayer(page, "owm-flow-line"), { timeout: 15_000 }).toBe(true);
  await openLayers(page);
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await page.getByRole("button", { name: "Terrain", exact: true }).click();
  await expect.poll(() => hasLayer(page, "owm-hillshade")).toBe(true);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
  await mapReady(page);
  for (const id of ["owm-imagery", "owm-hillshade", "owm-flow-line"]) {
    expect(await hasLayer(page, id), id).toBe(true);
  }
});

test("an open category hides the basemap's own POIs of its kind on every map look", {
  tag: "@desktop",
}, async ({ page }) => {
  const poiFilter = (layer = "pois") =>
    page.evaluate(
      (layer) =>
        JSON.stringify(
          (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap?.getFilter(
            layer,
          ),
        ),
      layer,
    );
  // the extra POI layer (offices, practices) hides the category's kinds too
  const extraFilter = () => poiFilter("pois_extra");
  const restaurants = page.getByRole("button", { name: "Restaurants", exact: true });
  await page.goto("/#map=17/50.9375/6.9603");
  await mapReady(page);
  await restaurants.click();
  await expect(page.locator(".category .list-item").first()).toBeVisible({ timeout: 15_000 });
  // the category's part of the filter: leave out the POIs of its kinds; the transit map's stops
  const category = '["!",["in",["get","kind"],["literal",';
  const transit = '["station","halt","bus_station"';
  await expect.poll(poiFilter).toContain(category);
  await expect.poll(extraFilter).toContain(category);

  // the transit map's style has its own POI filter: the category's goes in again
  await openLayers(page);
  await page.getByRole("button", { name: "Public transport", exact: true }).click();
  await expect.poll(poiFilter).toContain(transit);
  await expect.poll(poiFilter).toContain(category);
  await expect.poll(extraFilter).toContain(category);
  const layers = page.getByRole("dialog", { name: "Map layers" });
  await layers.getByRole("button", { name: "Close", exact: true }).click();

  // closed, the category leaves the transit map's filter, not the one from before
  await restaurants.click();
  await expect.poll(poiFilter).not.toContain(category);
  await expect.poll(extraFilter).not.toContain(category);
  expect(await poiFilter()).toContain(transit);
});
