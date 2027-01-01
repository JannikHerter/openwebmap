import { encodePolyline } from "@openwebmap/shared/polyline";
import { DARK, WARM_LIGHT } from "../src/map/basemap/palette.ts";
import { expect, mapIdle, type Page, test } from "./fixtures.ts";

/**
 * What the map looks like, in pixels: with the printed route (features) and the offline map
 * the only tests that draw it (`@draws`, e2e/fixtures.ts). All others ask MapLibre what it
 * placed, which it knows without drawing. Each kind of layer (fill, line, symbol, circle,
 * raster, hillshade, extrusion) has a shader of its own, and the globe and the relief draw them
 * all in another way: one check for each.
 */
test.describe(() => {
  // up to 30 s on CI, which has no GPU
  test.describe.configure({ timeout: 120_000 });
  test.skip(({ devBuild }) => !devBuild, "needs window.__owmMap of the dev build");

  let errors: string[] = [];
  test.beforeEach(async ({ page, isMobile }) => {
    // CI draws on the CPU: every pixel costs. Still the desktop's layout (768 px and up).
    if (!isMobile) await page.setViewportSize({ width: 800, height: 500 });
    errors = [];
    // a shader that doesn't compile throws in the frame that needs it first
    page.on("pageerror", (err) => errors.push(err.message));
  });
  test.afterEach(() => expect(errors).toEqual([]));

  test("the map shows its water, roads, buildings and labels, light and dark", {
    tag: "@draws",
  }, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/#map=15/50.9375/6.9640"); // Köln: the old town and the Rhine
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      const water = colorScheme === "dark" ? DARK.water : WARM_LIGHT.water;
      await page.waitForFunction(
        (color) =>
          (window as unknown as { __owmMap?: DevMap }).__owmMap?.getPaintProperty(
            "water",
            "fill-color",
          ) === color,
        water,
      );
      await mapIdle(page);
      // on the screen, not only in the canvas
      expect(
        difference(await colorOnScreen(page, await openWater(page)), water),
        `open water, ${colorScheme}`,
      ).toBeLessThan(12);
      // the dark map is the same layers in other colours
      if (colorScheme === "dark") continue;
      for (const layers of [/^water$/, /^roads_(minor|major|highway)$/, /^buildings$/, /label/])
        expect(await pixelsOf(page, layers), String(layers)).toBeGreaterThan(500);
    }
  });

  test("the satellite view shows the aerial photos, with an air quality station on top", {
    tag: ["@desktop", "@draws"],
  }, async ({ page }) => {
    await layersOn(page, { base: "satellite", air: true });
    // 1×1, red: the photos come from outside services
    const red = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    );
    await page.route(/\/api\/places\/v1\/imagery\/\d+\/\d+\/\d+/, (route) =>
      route.fulfill({ contentType: "image/png", body: red }),
    );
    const station = {
      id: "e2e:1",
      name: "Amsterdam",
      lon: 4.893,
      lat: 52.373,
      index: 2,
      measuredAt: new Date().toISOString(),
      components: [],
      source: "Umweltbundesamt",
      license: "dl-de/by-2-0",
    };
    const stations = [station, { ...station, id: "e2e:2", name: "West", lon: 4.888, lat: 52.3715 }];
    await page.route("**/api/places/v1/air/stations?eea=1&national=1&sensors=1", (route) =>
      route.fulfill({ json: { stations } }),
    );
    // No area card: a live weather warning can make it cover the first dot.
    await page.route("**/api/search/reverse?*", (route) =>
      route.fulfill({ json: { features: [] } }),
    );
    await page.goto("/#map=15/52.373/4.893");
    await layerThere(page, "owm-imagery");
    expect(await pixelsOf(page, /^owm-imagery$/)).toBeGreaterThan(100_000);
    await layerThere(page, "owm-air-stations"); // the app's dots are all circle layers
    expect(await pixelsOf(page, /^owm-air-stations$/)).toBeGreaterThan(100);

    // A click on a second dot closes the first popup and opens the second in the same event.
    await mapIdle(page);
    for (const s of stations) {
      const { x, y } = await page.evaluate(({ lon, lat }) => {
        const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
        return map.project([lon, lat]);
      }, s);
      await page.mouse.click(x, y);
      await expect(page.locator(".air-popup")).toContainText(s.name);
    }
  });

  test("the relief shows its shading and contour lines", {
    tag: ["@desktop", "@draws"],
  }, async ({ page }) => {
    await layersOn(page, { terrain: true, contours: true });
    await page.goto("/#map=12/47.47/11.06"); // Garmisch-Partenkirchen
    await layerThere(page, "owm-contour-lines");
    expect(await pixelsOf(page, /^owm-hillshade$/)).toBeGreaterThan(10_000);
    expect(await pixelsOf(page, /^owm-contour-lines$/)).toBeGreaterThan(5_000);
  });

  test("the relief in 3D shows its shading", { tag: ["@desktop", "@draws"] }, async ({ page }) => {
    // the most expensive picture by far without a GPU, so a small and only slightly tilted one
    await page.setViewportSize({ width: 400, height: 300 });
    await layersOn(page, { terrain: true });
    await page.goto("/#map=12/47.47/11.06/0/40");
    await page.waitForFunction(() =>
      Boolean((window as unknown as { __owmMap?: DevMap }).__owmMap?.getTerrain()),
    );
    expect(await pixelsOf(page, /^owm-hillshade$/)).toBeGreaterThan(10_000);
  });

  test("the 3D view draws buildings, trees, water and railways", {
    tag: ["@desktop", "@draws"],
  }, async ({ page }) => {
    // The railway viaduct crosses the canal by Berlin Zoo.
    await page.goto("/#map=17.57/52.5108/13.3351/22/55");
    await layerThere(page, "owm-buildings-3d");
    expect(await pixelsOf(page, /^owm-buildings-3d$/)).toBeGreaterThan(10_000);
    expect(await pixelsOf(page, /^owm-canopy$/)).toBeGreaterThan(5_000);
    expect(await pixelsOf(page, /^owm-transport-3d$/)).toBeGreaterThan(1_000);
    expect(await pixelsOf(page, /^water$/)).toBeGreaterThan(1_000);
  });

  test("the globe shows land and sea", { tag: ["@desktop", "@draws"] }, async ({ page }) => {
    await layersOn(page, { globe: true });
    await page.goto("/#map=3/51/8");
    await layerThere(page, "water");
    // the world's own copies of the layers lie below the region's (src/map/style.ts)
    expect(await pixelsOf(page, /^(\w+-)?water$/)).toBeGreaterThan(10_000);
    expect(await pixelsOf(page, /^(\w+-)?landcover$/)).toBeGreaterThan(10_000);
  });

  test("a route, live traffic and its reports show on top of the roads", {
    tag: ["@desktop", "@draws"],
  }, async ({ page }) => {
    const line: [number, number][] = [
      [6.94, 50.945],
      [6.98, 50.945],
    ];
    await page.route(/\/api\/traffic\/v1\/(flow\/(shapes|speeds)|events)(\?|$)/, (route) => {
      const { pathname } = new URL(route.request().url());
      const json = pathname.endsWith("shapes")
        ? {
            epoch: "e2e",
            precision: 5,
            sources: ["autobahn"],
            features: [[1, 0, encodePolyline(line, 5)]],
          }
        : pathname.endsWith("speeds")
          ? { epoch: "e2e", speeds: [[1, 20, 100, 2]], measuredAt: {} }
          : {
              type: "FeatureCollection",
              features: [
                {
                  type: "Feature",
                  geometry: { type: "Point", coordinates: [6.96, 50.935] },
                  properties: {
                    id: "autobahn:e2e",
                    kind: "jam",
                    active: true,
                    source: "autobahn",
                  },
                },
              ],
            };
      return route.fulfill({ json });
    });
    // room for the route beside the panel, or the map zooms out until the reports hide
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/?dir=6.9411,50.9367;6.9800,50.9400&mode=auto");
    await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
    for (const id of ["owm-route", "owm-flow-line", "owm-events-icon"])
      await expect
        .poll(async () => (await rendered(page, id)) && pixelsOf(page, new RegExp(`^${id}$`)), {
          message: id,
          timeout: 20_000,
        })
        .toBeGreaterThan(100);
  });
});

test("embed: the route's line shows on the map", { tag: ["@desktop", "@draws"] }, async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  const shape = encodePolyline(
    [
      [6.9603, 50.9375],
      [6.7735, 51.2277],
    ],
    5,
  );
  await page.goto(`/embed?dir=6.9603,50.9375;6.7735,51.2277&mode=auto&shape=${shape}`);
  await expect(page.locator(".embed-map[data-route=drawn]")).toBeAttached({ timeout: 30_000 });
  expect(await pixelsOf(page, /^embed-route-line$/)).toBeGreaterThan(500);
  expect(await pixelsOf(page, /^roads_highway$/)).toBeGreaterThan(500);
});

type DevMap = import("maplibre-gl").Map;

/** The layer picker's choice, before the page loads. */
function layersOn(page: Page, layers: Record<string, unknown>) {
  return page.addInitScript(
    (value) => localStorage.setItem("owm:map-layers", value),
    JSON.stringify(layers),
  );
}

function layerThere(page: Page, id: string) {
  return page.waitForFunction(
    (id) => Boolean((window as unknown as { __owmMap?: DevMap }).__owmMap?.getLayer(id)),
    id,
  );
}

function rendered(page: Page, id: string) {
  return page.evaluate((id) => {
    const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
    return map.getLayer(id) ? map.queryRenderedFeatures({ layers: [id] }).length : 0;
  }, id);
}

/**
 * How many of the map's pixels change when the layers with these names are hidden: what one
 * sees of them, with everything above them drawn. 0 for a blank map.
 */
async function pixelsOf(page: Page, layers: RegExp): Promise<number> {
  await mapIdle(page);
  return page.evaluate(async (pattern) => {
    const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
    const picture = async () => {
      await new Promise<void>((resolve) => {
        map.once("idle", () => resolve());
        map.triggerRepaint();
      });
      return new Promise<Uint32Array>((resolve) => {
        // the drawing buffer is only readable right after a frame was drawn
        map.once("render", () => {
          const { width, height } = map.getCanvas();
          const ctx = new OffscreenCanvas(width, height).getContext("2d");
          ctx?.drawImage(map.getCanvas(), 0, 0);
          resolve(new Uint32Array(ctx?.getImageData(0, 0, width, height).data.buffer ?? []));
        });
        map.triggerRepaint();
      });
    };
    const ids = map
      .getStyle()
      .layers.filter((l) => new RegExp(pattern).test(l.id) && l.layout?.visibility !== "none")
      .map((l) => l.id);
    if (!ids.length) throw new Error(`no visible layer ${pattern}`);
    const shown = await picture();
    // by their zooms: the app itself sets the visibility of some, again after each change
    const zooms = ids.map((id) => {
      const { minzoom = 0, maxzoom = 24 } = map.getLayer(id) ?? {};
      return [id, minzoom, maxzoom] as const;
    });
    for (const id of ids) map.setLayerZoomRange(id, 24, 24);
    const hidden = await picture();
    for (const [id, minzoom, maxzoom] of zooms) map.setLayerZoomRange(id, minzoom, maxzoom);
    return shown.reduce((n, pixel, i) => n + (pixel === hidden[i] ? 0 : 1), 0);
  }, layers.source);
}

/** A point of the page with nothing but water around it, not under a panel. */
function openWater(page: Page) {
  return page.evaluate(() => {
    const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
    // Shadows let clicks through to the canvas. Leave room for the controls'
    // 16 px blur and 4 px offset, including at the corners.
    const canvas = map.getCanvas();
    const offsets = [0, -24, 24];
    const clear = (x: number, y: number) =>
      offsets.every((dx) =>
        offsets.every((dy) => document.elementFromPoint(x + dx, y + dy) === canvas),
      );
    // Start below the phone's area card, which can still grow after map idle.
    for (let y = Math.floor(innerHeight / 2); y < innerHeight; y += 10)
      for (let x = 10; x < innerWidth; x += 10) {
        if (!clear(x, y)) continue;
        const near = map.queryRenderedFeatures([
          [x - 5, y - 5],
          [x + 5, y + 5],
        ]);
        if (
          near.some((f) => f.layer.id === "water") &&
          near.every((f) => ["water", "earth", "landcover"].includes(f.layer.id))
        )
          return { x, y };
      }
    throw new Error("no open water in view");
  });
}

/** How far two colours (#rrggbb) are apart, in the channel where it is most (of 255). */
function difference(a: string, b: string) {
  const channels = (color: string) =>
    [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
  const other = channels(b);
  return Math.max(...channels(a).map((c, i) => Math.abs(c - (other[i] ?? 0))));
}

/** The colour the visitor sees at this point of the page (#rrggbb). */
async function colorOnScreen(page: Page, { x, y }: { x: number; y: number }) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const ctx = new OffscreenCanvas(1, 1).getContext("2d");
    ctx?.drawImage(image, 0, 0);
    const [r = 0, g = 0, b = 0] = ctx?.getImageData(0, 0, 1, 1).data ?? [];
    return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  }, png.toString("base64"));
}
