import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, mapIdle, type Page, test } from "./fixtures.ts";

/** Map layers: aerial imagery (places service proxy), terrain, contours, persistence. */

test.skip(({ devBuild }) => !devBuild, "needs window.__owmMap of the dev build");

type DevMap = {
  loaded: () => boolean;
  getLayer: (id: string) => unknown;
  getLayoutProperty: (id: string, p: string) => unknown;
  getTerrain: () => { source: string } | null;
  getPitch: () => number;
  jumpTo: (o: { center: [number, number]; zoom: number }) => void;
  isSourceLoaded: (id: string) => boolean;
  querySourceFeatures: (id: string, o: { sourceLayer: string }) => unknown[];
};

async function mapReady(page: Page) {
  await page.waitForFunction(() => (window as unknown as { __owmMap?: DevMap }).__owmMap?.loaded());
}

function hasLayer(page: Page, id: string) {
  return page.evaluate(
    (layer) => Boolean((window as unknown as { __owmMap?: DevMap }).__owmMap?.getLayer(layer)),
    id,
  );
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
  await page.evaluate(() =>
    (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({
      center: [6.9583, 50.9413],
      zoom: 16,
    }),
  );
  const tile = await koeln;
  expect(tile.status()).toBe(200);
  expect(tile.headers()["content-type"]).toMatch(/^image\//);
  await expect(credit).toContainText("Land NRW");
  const licence = credit.getByRole("link", { name: "dl-de/zero-2-0" });
  await expect(licence).toHaveAttribute("href", "https://www.govdata.de/dl-de/zero-2-0");
  // a link on the box the map can be dragged through
  await licence.click({ trial: true });
});

test("zoomed out past the imagery, the credit doesn't ask about the area", async ({ page }) => {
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

test("the imagery credit comes back after a failed request", async ({ page }) => {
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

test("an aerial tile the publisher was too busy for is loaded again", async ({ page }) => {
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

test("the map stays usable while aerial tiles are still loading", async ({ page }) => {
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

test("the light map detail applies at once and is remembered", async ({ page }) => {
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
    (r) => /\/api\/places\/v1\/radar\/\d{12}\/image$/.test(r.url()) && r.status() === 200,
    { timeout: 40_000 },
  );
  await page.getByRole("button", { name: "Rain radar", exact: true }).click();
  expect((await image).headers()["content-type"]).toBe("image/png");
  await expect.poll(() => hasLayer(page, "owm-radar")).toBe(true);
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

test("terrain hillshade and contour lines appear", async ({ page }) => {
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

test("layer choice is remembered after a reload", async ({ page }) => {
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
  // the terrain in the style first: a style change in the middle of the 3D button's animation
  // stops it half-way (src/map/MapView.tsx)
  await expect.poll(() => hasLayer(page, "owm-hillshade")).toBe(true);
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "3D view" }).click();
  await expect(page.getByRole("button", { name: "3D view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __owmMap: DevMap }).__owmMap.getTerrain()),
    )
    .toEqual(expect.objectContaining({ source: "owm-terrain" }));
  // without terrain the 3D button zooms to street level for the buildings; with it, not
  const zoom = await page.evaluate(() =>
    Number(window.location.hash.match(/map=([\d.]+)/)?.[1] ?? 0),
  );
  expect(zoom).toBeLessThan(14);
  await page.getByRole("button", { name: "3D view" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __owmMap: DevMap }).__owmMap.getTerrain()),
    )
    .toBeNull();
});

test("traffic flow lines are drawn from the compact road shapes (NDW, Amsterdam)", async ({
  page,
}) => {
  const shapes = page.waitForResponse((r) => r.url().includes("/api/traffic/v1/flow/shapes"));
  await page.goto("/#map=12/52.3730/4.8900");
  await mapReady(page);
  expect((await shapes).url()).toContain("format=polyline");
  // the lines are set once shapes and speeds are in, and drawn from the map's next idle on
  await page.waitForFunction(async () => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const source = map.getSource("owm-flow") as import("maplibre-gl").GeoJSONSource | undefined;
    const data = (await source?.getData()) as { features?: unknown[] } | undefined;
    return (data?.features?.length ?? 0) > 0;
  });
  await mapIdle(page);
  expect(
    await page.evaluate(() => {
      const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
      return (map.querySourceFeatures as (id: string) => unknown[])("owm-flow").length;
    }),
  ).toBeGreaterThan(50);
});

test("a flow line's popup shows its speeds in the UI's language (Dutch)", async ({ page }) => {
  // one NDW segment in central Amsterdam, 32 km/h of 50 at free flow: the test is about the
  // popup, not about what the live feed measures right now
  await page.addInitScript(() => localStorage.setItem("owm:language", '"nl"'));
  const line: Array<[number, number]> = [
    [4.884, 52.373],
    [4.896, 52.373],
  ];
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
          speeds: [[1, 32, 50, 2]],
          measuredAt: { "ndw-speed": new Date().toISOString() },
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/events",
    (route) => route.fulfill({ json: { type: "FeatureCollection", features: [] } }),
  );
  await page.goto("/#map=15/52.3730/4.8900");
  await page.waitForFunction(async () => {
    const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
    const source = map?.getSource("owm-flow") as import("maplibre-gl").GeoJSONSource | undefined;
    const data = (await source?.getData()) as { features?: unknown[] } | undefined;
    return (data?.features?.length ?? 0) > 0;
  });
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
  const box = await page.locator(".maplibregl-canvas").boundingBox();
  await page.mouse.click((box?.x ?? 0) + (at?.x ?? 0), (box?.y ?? 0) + (at?.y ?? 0));
  await expect(page.locator(".traffic-popup strong")).toHaveText("32 km/u");
  await expect(page.locator(".traffic-popup .muted")).toHaveText(
    "≈ 50 km/u bij vrije doorstroming",
  );
});

test("a traffic event's popup loads its details (the map has brief events)", async ({ page }) => {
  // one closure in central Amsterdam (an NDW one, shortened): the test is about the popup, not
  // about whether the live feed has an event there right now
  const id = "ndw-closures:NDW18_9b08e727-6275-41ee-8106-8a23faae3ee6";
  const geometry = {
    type: "LineString",
    coordinates: [
      [4.8895, 52.3765],
      [4.8905, 52.3755],
    ],
  };
  const brief = {
    id,
    source: "ndw-closures",
    kind: "closure",
    active: true,
    blocking: false,
    measure: "carriagewayClosures",
  };
  // the map sets the events together with the flow lines: no live flow needed for them either
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/shapes",
    (route) => route.fulfill({ json: { epoch: "e2e", precision: 5, sources: [], features: [] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/speeds",
    (route) => route.fulfill({ json: { epoch: "e2e", speeds: [], measuredAt: {} } }),
  );
  const asked: URL[] = [];
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/events",
    (route) => {
      asked.push(new URL(route.request().url()));
      return route.fulfill({
        json: {
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry, properties: brief }],
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/traffic/v1/events/${encodeURIComponent(id)}`,
    (route) =>
      route.fulfill({
        json: {
          type: "Feature",
          id,
          geometry,
          properties: {
            ...brief,
            title: "Carriageway closed – Gemeente Amsterdam",
            description: ["Gemeente Amsterdam"],
            cause: "roadMaintenance",
            startsAt: "2026-11-13T12:43:16Z",
            endsAt: "2099-12-18T06:00:00Z",
          },
        },
      }),
  );
  await page.goto("/#map=13/52.3730/4.8900");
  // the event is on the map (its data set, then drawn), and still where it is for the click
  await page.waitForFunction(async () => {
    const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
    const source = map?.getSource("owm-event-points") as
      | import("maplibre-gl").GeoJSONSource
      | undefined;
    const data = (await source?.getData()) as { features?: unknown[] } | undefined;
    return (data?.features?.length ?? 0) > 0;
  });
  await mapIdle(page);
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

test("light/dark switch keeps satellite, terrain and traffic layers", async ({ page }) => {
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
