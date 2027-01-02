import { encodePolyline } from "@openwebmap/shared/polyline";
import type { Map as DevMap } from "maplibre-gl";
import { expect, jumpTo, mapIdle, type Page, test } from "./fixtures.ts";

/**
 * The map layers in the real MapLibre and from our real servers: each kind of tile once, and
 * what depends on the drawn map (popups, clicks on a line, labels behind buildings). What the
 * app adds to the map and asks for is tested in src (layers.app.test.ts and its neighbours).
 */

test.skip(({ devBuild }) => !devBuild, "needs window.__owmMap of the dev build");

async function mapReady(page: Page) {
  await page.waitForFunction(() => window.__owmMap?.loaded());
}

/** Waits until more than `count` features of a layer are drawn in the view. */
async function drawn(page: Page, layer: string, count = 0) {
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const map = window.__owmMap as DevMap;
          return map.getLayer(id) ? map.queryRenderedFeatures({ layers: [id] }).length : 0;
        }, layer),
      { message: `${layer} is drawn`, timeout: 20_000 },
    )
    .toBeGreaterThan(count);
}

const picker = (page: Page) => page.getByRole("dialog", { name: "Map layers" });

async function openLayers(page: Page) {
  await page.getByRole("button", { name: "Map layers" }).click();
  await expect(picker(page)).toBeVisible();
}

const closeLayers = (page: Page) =>
  picker(page).getByRole("button", { name: "Close", exact: true }).click();

test("aerial photos load from their publishers, today's and a past year's", {
  tag: "@desktop",
}, async ({ page }) => {
  const tileOf = (path: RegExp, source?: string) =>
    page.waitForResponse(
      (r) =>
        path.test(r.url()) &&
        r.status() === 200 &&
        (!source || r.headers()["x-imagery-source"] === source),
    );
  const today = /\/api\/places\/v1\/imagery\/\d+\/\d+\/\d+(\?v=\d+)?$/;
  const in2018 = /\/api\/places\/v1\/imagery\/history\/2018\/\d+\/\d+\/\d+(\?v=\d+)?$/;
  const isPhoto = async (tile: ReturnType<typeof tileOf>) =>
    expect((await tile).headers()["content-type"]).toMatch(/^image\//);

  // Narrow desktop: MapLibre's attribution wraps and must leave the licence link above it clickable.
  await page.setViewportSize({ width: 800, height: 720 });
  await page.goto("/#map=16/50.9413/6.9583");
  await mapReady(page);
  await openLayers(page);
  const koeln = tileOf(today, "de-nw");
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await isPhoto(koeln);
  await closeLayers(page);
  const credit = page.locator(".imagery-credit");
  await expect(credit).toContainText("Land NRW");
  // a link on the box the map can be dragged through
  await credit.getByRole("link", { name: "dl-de/zero-2-0" }).click({ trial: true });

  const amsterdam = tileOf(today, "nl");
  await jumpTo(page, { center: [4.893, 52.373], zoom: 16 });
  await isPhoto(amsterdam);
  await expect(credit).toContainText("PDOK");
  await openLayers(page);
  const past = tileOf(in2018);
  await page.getByLabel("Year (Netherlands)").selectOption("2018");
  await isPhoto(past);
});

test("the layers of our own servers are drawn", {
  // @workers: the contour lines are spread over two workers of their own, where the map has several
  tag: ["@desktop", "@workers"],
}, async ({ page }) => {
  const toggle = (name: string) => picker(page).getByRole("button", { name, exact: true }).click();

  await page.addInitScript(() => {
    localStorage.setItem("owm:always-show-scale", "false");
    localStorage.setItem("owm:distanceUnits", '"miles"');
  });

  await test.step("Amsterdam: the town's name and the measured traffic", async () => {
    const shapes = page.waitForResponse((r) => r.url().includes("/api/traffic/v1/flow/shapes"));
    await page.goto("/#map=12/52.3730/4.8900");
    await mapReady(page);
    expect((await shapes).url()).toContain("format=polyline");
    await drawn(page, "owm-flow-line", 10);
    await expect(page.locator(".area-name")).toContainText("Amsterdam");
  });

  await test.step("a scale limited to zooming is drawn only then, in miles", async () => {
    const scale = page.locator(".maplibregl-ctrl-scale");
    await expect(scale).toBeHidden();
    // longer than any check takes on a busy machine
    // in braces: MapLibre returns the map, which Playwright would serialize (see jumpTo)
    await page.evaluate(() => {
      (window.__owmMap as DevMap).easeTo({ zoom: 13, duration: 60_000 });
    });
    await expect(scale).toBeVisible();
    await expect(scale).toHaveText(/^\d+\s(mi|ft)$/);
    await page.evaluate(() => {
      (window.__owmMap as DevMap).stop();
    });
    await expect(scale).toBeHidden();
  });

  await test.step("Siebengebirge: marked routes and public transport lines", async () => {
    await jumpTo(page, { center: [7.2, 50.73], zoom: 12 });
    await openLayers(page);
    await toggle("Hiking routes");
    await drawn(page, "owm-routes-hiking");
    await toggle("Cycle routes");
    await drawn(page, "owm-routes-cycling");
    await toggle("Public transport");
    await drawn(page, "owm-pt-rail");
  });

  await test.step("the relief: shading, contour lines and the tilted map on it", async () => {
    const heights = page.waitForResponse(
      (r) => r.url().includes("/tiles/terrain.pmtiles") && r.status() < 300,
    );
    await toggle("Terrain");
    await heights;
    await toggle("Contour lines");
    await drawn(page, "owm-contour-lines");
    // drawn by our workers: a worker that fails is ended, and the page does its work instead
    expect(page.workers().some((worker) => worker.url().includes("contourTiles"))).toBe(true);
    await closeLayers(page);
    await page.getByRole("button", { name: "3D view" }).click();
    await page.waitForFunction(() => {
      const map = window.__owmMap as DevMap;
      return !map.isMoving() && map.getPitch() > 60 && map.getTerrain()?.source === "owm-terrain";
    });
  });

  await test.step("Berlin Hauptbahnhof: the floors of the building", async () => {
    await jumpTo(page, { center: [13.3694, 52.525], zoom: 17, pitch: 0 });
    await openLayers(page);
    await toggle("Indoor maps");
    await closeLayers(page);
    await drawn(page, "owm-indoor-fill");
    const floors = page.getByRole("group", { name: "Floor" }).getByRole("button");
    await expect.poll(() => floors.count()).toBeGreaterThan(1);
    // On a phone the expanded legends used to intercept taps on every floor.
    await page.setViewportSize({ width: 390, height: 765 });
    await expect(page.getByRole("region", { name: "Public transport" })).toBeVisible();
    await floors.first().click();
    await expect(floors.first()).toHaveAttribute("aria-pressed", "true");
  });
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
      const map = window.__owmMap as DevMap;
      return map.getCanvas().width / map.getContainer().clientWidth;
    });
  await expect.poll(canvas).toBeGreaterThanOrEqual(1);
  await page.evaluate(async () => {
    const map = window.__owmMap as DevMap;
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

test("tilted, the POIs behind 3D buildings hide; on their own building they stay", {
  // @workers: it counts POIs of many tiles, and notices when one worker's are missing
  tag: ["@desktop", "@workers"],
}, async ({ page }) => {
  // Munich's Frauenkirche, seen from the south-west: its towers stand in front of the old town
  await page.goto("/#map=17.6/48.1386/11.5736/60/70");
  await mapReady(page);
  const pois = () =>
    page.evaluate(() => {
      const map = window.__owmMap as DevMap;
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

test("a flow line's popup shows its speeds in the UI's language (Dutch)", {
  tag: ["@desktop", "@workers"],
}, async ({ page }) => {
  // one NDW segment in central Amsterdam, 32 km/h of 50 at free flow: the test is about the
  // popup, not about what the live feed measures right now
  await page.addInitScript(() => localStorage.setItem("owm:language", '"nl"'));
  // Keep the height of Home independent of today's weather and traffic.
  await page.route("**/api/search/reverse?*", (route) => route.fulfill({ json: { features: [] } }));
  // A detailed shape reused on the next speed refresh. Exercise the partial update
  // through MapLibre's workers and hit testing, not just the source's in-memory data.
  const line: Array<[number, number]> = Array.from({ length: 25 }, (_, i) => [
    4.884 + i * 0.0005,
    52.373,
  ]);
  let speed = 46;
  await page.route(/\/api\/traffic\/v1\/flow\/shapes(\?|$)/, (route) =>
    route.fulfill({
      json: {
        epoch: "e2e",
        precision: 5,
        sources: ["ndw-speed"],
        features: [[1, 0, encodePolyline(line, 5)]],
      },
    }),
  );
  await page.route(/\/api\/traffic\/v1\/flow\/speeds(\?|$)/, (route) =>
    route.fulfill({
      json: {
        epoch: "e2e",
        speeds: [[1, speed, 50, speed === 46 ? 0 : 2]],
        measuredAt: { "ndw-speed": new Date().toISOString() },
      },
    }),
  );
  await page.route(/\/api\/traffic\/v1\/events(\?|$)/, (route) =>
    route.fulfill({ json: { type: "FeatureCollection", features: [] } }),
  );
  await page.goto("/#map=15/52.3730/4.8900");
  await mapReady(page);
  await drawn(page, "owm-flow-line");
  const drawnSpeed = () =>
    page.evaluate(() => {
      const map = window.__owmMap as DevMap;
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
    const map = window.__owmMap as DevMap;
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
  // With the first popup still open, its click-to-close listener must spare the next popup.
  await page.mouse.click(x, y);
  await expect(page.locator(".traffic-popup .muted")).toHaveText(
    "≈ 50 km/u bij vrije doorstroming",
  );

  await test.step("the popup stays clickable as Home grows above it", async () => {
    // Pan the point just below where a trip pinned in another tab will appear.
    await page.evaluate(
      ({ x, y }) => {
        const map = window.__owmMap as DevMap;
        map.panBy([x - 90, y - 215], { animate: false });
      },
      { x, y },
    );
    await mapIdle(page);
    await page.evaluate(() => {
      const key = "owm:pinned-routes";
      localStorage.setItem(
        key,
        JSON.stringify(["dir=4.89,52.37;4.48,51.92&names=Amsterdam|Rotterdam&mode=auto"]),
      );
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    await expect(page.locator(".pinned-routes")).toBeVisible();
    await page.locator(".maplibregl-popup-close-button").click();
    await expect(page.locator(".traffic-popup")).toHaveCount(0);
  });
});

type TrafficEventMock = {
  id: string;
  geometry: { type: "LineString"; coordinates: [number, number][] };
  brief: Record<string, unknown>;
  details: Record<string, unknown>;
};

/**
 * One traffic event on the map, no live flow: the test is about the popup, not about what the
 * live feeds have right now.
 */
async function mockTrafficEvent(page: Page, { id, geometry, brief, details }: TrafficEventMock) {
  await page.route(/\/api\/traffic\/v1\/flow\/shapes(\?|$)/, (route) =>
    route.fulfill({ json: { epoch: "e2e", precision: 5, sources: [], features: [] } }),
  );
  await page.route(/\/api\/traffic\/v1\/flow\/speeds(\?|$)/, (route) =>
    route.fulfill({ json: { epoch: "e2e", speeds: [], measuredAt: {} } }),
  );
  await page.route(/\/api\/traffic\/v1\/events(\?|$)/, (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [{ type: "Feature", geometry, properties: { id, ...brief } }],
      },
    }),
  );
  await page.route(new RegExp(`/api/traffic/v1/events/${encodeURIComponent(id)}$`), (route) =>
    route.fulfill({
      json: { type: "Feature", id, geometry, properties: { id, ...brief, ...details } },
    }),
  );
}

test("on a phone, popups stay on the screen and above map buttons and legends", {
  tag: "@phone",
}, async ({ page }) => {
  // a narrow phone: a popup of 320 px is wider than half of it, MapLibre alone put it past an edge
  await page.setViewportSize({ width: 360, height: 740 });
  // Below the indoor zoom limit the legend is visible without adding other targets to the map.
  await page.addInitScript(() =>
    localStorage.setItem("owm:map-layers", JSON.stringify({ indoor: true })),
  );
  await page.route("**/api/search/reverse?*", (route) =>
    route.fulfill({ json: { features: [{ properties: { city: "Cologne" } }] } }),
  );
  await page.route("**/api/places/v1/warnings?*", (route) =>
    route.fulfill({ json: { warnings: [], coverage: ["covered"] } }),
  );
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
  await page.route(/\/api\/traffic\/v1\/events\/autobahn%3Ae2e-long(\?|$)/, async (route) => {
    await new Promise<void>((release) => held.push(release));
    await route.fallback();
  });
  await page.goto("/#map=11/50.94/6.96");
  await mapReady(page);
  await drawn(page, "owm-events-icon");
  await expect(page.getByRole("region", { name: "Indoor maps" })).toBeVisible();
  await mapIdle(page);
  // the icon at these points of the map: the popup ran off the right edge, off the left edge,
  // and under the map buttons
  for (const [fx, fy, over] of [
    [0.3, 0.45, "legends"],
    [0.7, 0.45, "legends"],
    [0.6, 0.6, "buttons"],
  ] as const) {
    const icon = await page.evaluate(
      async ([fx, fy]: [number, number]) => {
        const map = window.__owmMap as DevMap;
        const f = map.queryRenderedFeatures({ layers: ["owm-events-icon"] })[0];
        if (f?.geometry.type !== "Point") throw new Error("Missing traffic icon");
        const { width, height } = map.getCanvas().getBoundingClientRect();
        const at = map.project(f.geometry.coordinates as [number, number]);
        map.panBy([at.x - width * fx, at.y - height * fy], { animate: false });
        return map.project(f.geometry.coordinates as [number, number]);
      },
      [fx, fy] as [number, number],
    );
    await mapIdle(page);
    // A placement started before the pan can finish at idle with the icon still hit-tested
    // at its old position. Ask for another repaint until the click will hit the report.
    await page.waitForFunction(({ x, y }) => {
      const map = window.__owmMap as DevMap;
      if (map.queryRenderedFeatures([x, y], { layers: ["owm-events-icon"] }).length) return true;
      map.triggerRepaint();
      return false;
    }, icon);
    const box = await page.locator(".maplibregl-canvas").boundingBox();
    await page.mouse.click((box?.x ?? 0) + icon.x, (box?.y ?? 0) + icon.y);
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
      // The report can grow over a legend below the event, or over the map buttons.
      const under = (selector: string) =>
        [...document.querySelectorAll<HTMLElement>(selector)]
          .filter((b) => b.offsetParent)
          .map((b) => b.getBoundingClientRect())
          .filter(
            (r) => r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top,
          )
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
        buttons: under(".map-controls > .map-button"),
        legends: under(".layer-stack > .layer-legend"),
      };
    });
    expect(popup.left, `left at ${fx}`).toBeGreaterThanOrEqual(0);
    expect(popup.right, `right at ${fx}`).toBeLessThanOrEqual(360);
    expect(popup.top, `top at ${fx}`).toBeGreaterThanOrEqual(0);
    expect(popup.bottom, `bottom at ${fx}`).toBeLessThanOrEqual(740);
    expect(popup.closeOnTop, `× at ${fx}`).toBe(true);
    expect(popup.buttons, `over the map buttons at ${fx}`).not.toContain(false);
    expect(popup.legends, `over the legend at ${fx}`).not.toContain(false);
    expect(popup[over].length, `reaches over ${over} at ${fx}`).toBeGreaterThan(0);
    await page.locator(".maplibregl-popup-close-button").click();
    await expect(page.locator(".maplibregl-popup")).toHaveCount(0);
  }

  // The sources make the legend scroll. Even at the top its Hide button used to open
  // the traffic report in the area card instead.
  await page.setViewportSize({ width: 360, height: 568 });
  const now = new Date().toISOString();
  const checked = { dwd: now, meteoalarm: now, anm: now };
  await page.route("**/api/places/v1/warnings/map?*", (route) =>
    route.fulfill({ json: { shapes: [], warnings: [], gaps: [], checked } }),
  );
  await openLayers(page);
  await picker(page).getByRole("button", { name: "Indoor maps" }).tap();
  await picker(page).getByRole("button", { name: "Weather warnings" }).tap();
  await closeLayers(page);
  await page.getByText("Sources and age").tap();
  await expect(page.locator(".warnings-sources")).toContainText("MeteoAlarm");
  await page.locator(".area-weather").tap();
  await expect(page.locator(".area-credit").first()).toBeVisible();
  const hide = page.getByRole("button", { name: "Hide the legend: Weather warnings" });
  await hide.tap({ trial: true });
  // Rotated with the details still open, the area card must leave a row for the legend.
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(hide).toBeInViewport({ ratio: 1 });
  await hide.tap();
  await expect(
    page.getByRole("button", { name: "Show the legend: Weather warnings" }),
  ).toBeVisible();
});

test("on a phone, a long press on the map opens its menu, and lifting the finger keeps it", {
  tag: "@phone",
}, async ({ page }) => {
  await page.goto("/#map=17/50.9413/6.9583");
  // MapKeyboard sets this role once the map's interaction handlers are attached.
  const box = await page.getByRole("application", { name: "Map" }).boundingBox();
  if (!box) throw new Error("no map");
  const finger = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const here = page.locator(".context-menu").getByRole("button", { name: "What's here?" });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] });
  await expect(here).toBeVisible();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await here.tap();
  await expect(page.locator(".place-details")).toBeVisible();
});

test("phones start with the attribution collapsed, the (i) button opens it", {
  tag: "@phone",
}, async ({ page }) => {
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
