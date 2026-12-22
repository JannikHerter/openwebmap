import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, mapIdle, type Page, test } from "./fixtures.ts";

/**
 * Features built on further open data: our own route/indoor tiles, globe, historic imagery,
 * street-photo coverage, EV charging stops, eco routing, traffic lights, parking, sharing,
 * KNMI warnings and writing reviews.
 */

type DevMap = {
  loaded: () => boolean;
  getLayer: (id: string) => unknown;
  getLayoutProperty: (id: string, name: string) => unknown;
  getProjection: () => { type?: string } | undefined;
  getSource: (id: string) => { tiles?: string[] } | undefined;
  isSourceLoaded: (id: string) => boolean;
  querySourceFeatures: (id: string, o: { sourceLayer: string }) => unknown[];
  getStyle: () => { sources: Record<string, { tiles?: string[]; url?: string }> };
};

/** Whether this is the dev build (it has window.__owmMap, made once MapLibre has loaded). */
const devMap = async (page: Page) => {
  const dev = await page.evaluate(
    () => !!document.querySelector('script[src="/@vite/client"],meta[name="owm-e2e"]'),
  );
  if (!dev) return false;
  await page.waitForFunction(() => !!(window as never as { __owmMap?: DevMap }).__owmMap);
  return true;
};

async function mapReady(page: Page) {
  await page.waitForFunction(() => (window as unknown as { __owmMap?: DevMap }).__owmMap?.loaded());
}

async function openLayers(page: Page) {
  await page.getByRole("button", { name: "Map layers" }).click();
  await expect(page.getByRole("dialog", { name: "Map layers" })).toBeVisible();
}

const hasLayer = (page: Page, id: string) =>
  page.evaluate(
    (layer) => Boolean((window as unknown as { __owmMap?: DevMap }).__owmMap?.getLayer(layer)),
    id,
  );

/** Bodies of the /route requests the app sends from now on. */
function routeBodies(page: Page): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/route/route")) bodies.push(JSON.parse(r.postData() ?? "{}"));
  });
  return bodies;
}

test("hiking and cycling routes come from our own tiles and are remembered", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto("/#map=12/50.73/7.20"); // Siebengebirge: dense hiking network
  if (!(await devMap(page))) test.skip(true, "needs window.__owmMap of the dev build");
  await mapReady(page);
  await openLayers(page);
  const overlays = page.waitForResponse((r) => r.url().includes("/tiles/overlays.pmtiles"));
  await page.getByRole("button", { name: "Hiking routes" }).click();
  expect((await overlays).status()).toBeLessThan(400);
  await expect(page.getByRole("button", { name: "Hiking routes" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect.poll(() => hasLayer(page, "owm-routes-hiking")).toBe(true);
  // the routes are in the overlay tiles: there once they are loaded
  await mapIdle(page);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __owmMap: DevMap }).__owmMap.querySourceFeatures("owm-overlays", {
          sourceLayer: "routes",
        }).length,
    ),
  ).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Cycle routes" }).click();
  await expect.poll(() => hasLayer(page, "owm-routes-cycling")).toBe(true);
  await page.reload();
  await mapReady(page);
  await expect.poll(() => hasLayer(page, "owm-routes-hiking")).toBe(true);
});

test("public transport lines come from our own tiles, a click names them", async ({ page }) => {
  // Keep the area card over the map even when the geocoder is unavailable. On mobile
  // it can cover the first tram line midpoint inside the usual control margins.
  await page.route("**/api/search/reverse?*radius=3", (route) =>
    route.fulfill({
      json: { features: [{ properties: { district: "Altstadt-Süd", city: "Cologne" } }] },
    }),
  );
  await page.goto("/#map=15/50.9365/6.9455"); // Köln Neumarkt: trams, Stadtbahn, buses
  if (!(await devMap(page))) test.skip(true, "needs window.__owmMap of the dev build");
  await mapReady(page);
  await openLayers(page);
  const tiles = page.waitForResponse((r) => r.url().includes("/tiles/transit.pmtiles"));
  await page.getByRole("button", { name: "Public transport" }).click();
  // built by scripts/data/build-transit-lines.sh, which a stack may not have run yet
  test.skip((await tiles).status() === 404, "no transit.pmtiles on this server");
  await expect.poll(() => hasLayer(page, "owm-pt-urban")).toBe(true);
  await expect.poll(() => hasLayer(page, "owm-pt-dim")).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".area-card")).toBeVisible();
  const pointOnLine = await page.waitForFunction(
    () => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      const canvas = map.getCanvas();
      const { left, top, width, height } = canvas.getBoundingClientRect();
      for (const f of map.queryRenderedFeatures({ layers: ["owm-pt-urban"] })) {
        if (f.geometry.type !== "LineString") continue;
        const at = f.geometry.coordinates[Math.floor(f.geometry.coordinates.length / 2)];
        const { x, y } = map.project(at as [number, number]);
        if (x < 50 || y < 120 || x > width - 80 || y > height - 50) continue;
        if (document.elementFromPoint(left + x, top + y) !== canvas) continue;
        // not at a POI: the line gives way to that (MapInteractions.transitLineYields)
        const near: [[number, number], [number, number]] = [
          [x - 8, y - 8],
          [x + 8, y + 8],
        ];
        if (!map.queryRenderedFeatures(near, { layers: ["pois"] }).length)
          return { x: left + x, y: top + y };
      }
      return null;
    },
    null,
    { timeout: 20_000 },
  );
  const xy = await pointOnLine.jsonValue();
  if (!xy) throw new Error("no line in view");
  await page.mouse.click(xy.x, xy.y);
  await expect(page.locator(".route-popup")).toContainText(
    /Tram|Light rail|Suburban rail|Metro|Train|Bus/,
  );
  // a stop on its line (from zoom 16 the stops are drawn right on the track): the stop's card,
  // not the lines there; the layer stays on after the reload
  await page.goto("/#map=16/50.9365/6.9455");
  await page.reload();
  await mapReady(page);
  await expect.poll(() => hasLayer(page, "owm-pt-urban")).toBe(true);
  await mapIdle(page);
  await expect(page.locator(".area-card")).toBeVisible();
  const stop = await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const canvas = map.getCanvas();
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const lines = ["owm-pt-urban", "owm-pt-rail", "owm-pt-bus"];
    for (const f of map.queryRenderedFeatures({ layers: ["pois"] })) {
      if (f.geometry.type !== "Point") continue;
      const { x, y } = map.project(f.geometry.coordinates as [number, number]);
      if (x < 50 || y < 120 || x > width - 80 || y > height - 50) continue;
      if (document.elementFromPoint(left + x, top + y) !== canvas) continue;
      if (map.queryRenderedFeatures([x, y], { layers: lines }).length)
        return { x: left + x, y: top + y };
    }
    return null;
  });
  if (!stop) throw new Error("no stop on a line in view");
  await page.mouse.click(stop.x, stop.y);
  await expect(page.locator(".place-card h2")).toBeVisible();
  await expect(page.locator(".route-popup")).toHaveCount(0);
});

test("indoor maps show a floor picker where buildings have levels", async ({ page }) => {
  await page.goto("/#map=17/52.5250/13.3694"); // Berlin Hauptbahnhof
  if (!(await devMap(page))) test.skip(true, "needs window.__owmMap of the dev build");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Indoor maps" }).click();
  await expect.poll(() => hasLayer(page, "owm-indoor-fill")).toBe(true);
  // on a phone the sheet would cover the picker
  await page
    .getByRole("dialog", { name: "Map layers" })
    .getByRole("button", { name: "Close" })
    .click();
  const picker = page.getByRole("group", { name: /Floor|Level/i });
  await expect(picker).toBeVisible({ timeout: 20_000 });
  await expect(picker).toContainText("Floor");
  const levels = picker.getByRole("button");
  expect(await levels.count()).toBeGreaterThan(1);

  // off the ground floor the street map underneath is dimmed, on it not
  const dim = () =>
    page.evaluate(() =>
      (window as unknown as { __owmMap: DevMap }).__owmMap.getLayoutProperty(
        "owm-indoor-dim",
        "visibility",
      ),
    );
  await picker.getByRole("button", { name: "0", exact: true }).click();
  await expect.poll(dim).toBe("none");
  await levels.filter({ hasNotText: /^0$/ }).first().click();
  await expect.poll(dim).toBe("visible");

  // the chosen floor's number stays readable on the accent in both themes (WCAG 1.4.3)
  const chosenContrast = () =>
    picker.locator('button[aria-pressed="true"]').evaluate((button) => {
      const style = getComputedStyle(button);
      const luminance = (css: string) => {
        const [r, g, b] = (css.match(/\d+(\.\d+)?/g) ?? []).map(Number).map((c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const [hi, lo] = [luminance(style.color), luminance(style.backgroundColor)].sort(
        (a, b) => b - a,
      );
      return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
    });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
      .toBe(colorScheme);
    expect(await chosenContrast()).toBeGreaterThanOrEqual(4.5);
  }
});

test("globe view switches the projection", { tag: "@desktop" }, async ({ page }) => {
  await page.goto("/#map=4/51/8");
  if (!(await devMap(page))) test.skip(true, "needs window.__owmMap of the dev build");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Globe" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __owmMap: DevMap }).__owmMap.getProjection()?.type,
      ),
    )
    .toBe("globe");
});

test("historic aerial photos (NL) load the chosen year through our proxy", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto("/#map=16/52.373/4.893");
  if (!(await devMap(page))) test.skip(true, "needs window.__owmMap of the dev build");
  await mapReady(page);
  await openLayers(page);
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  const year = page.waitForResponse((r) =>
    /\/api\/places\/v1\/imagery\/history\/2018\/\d+\/\d+\/\d+(\?v=\d+)?$/.test(r.url()),
  );
  await page.getByLabel("Year (Netherlands)").selectOption("2018");
  const tile = await year;
  expect(tile.status()).toBe(200);
  expect(tile.headers()["content-type"]).toMatch(/^image\//);
});

test("street photo coverage is drawn from Panoramax tiles through our service", {
  tag: "@desktop",
}, async ({ page }) => {
  // Panoramax is an outside service: the test checks our side, not whether it is up
  await page.route(/\/api\/places\/v1\/street\/tiles\/\d+\/\d+\/\d+$/, (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.goto("/#map=15/50.9413/6.9583");
  if (!(await devMap(page))) test.skip(true, "needs window.__owmMap of the dev build");
  await mapReady(page);
  await openLayers(page);
  const tile = page.waitForResponse((r) =>
    /\/api\/places\/v1\/street\/tiles\/\d+\/\d+\/\d+$/.test(r.url()),
  );
  await page.getByRole("button", { name: "Street photos" }).click();
  expect([200, 204]).toContain((await tile).status());
  await expect.poll(() => hasLayer(page, "owm-street-sequences")).toBe(true);
});

test("guidance keeps the chosen layers and a flat map at the next turn", async ({
  page,
  context,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await context.setGeolocation({ longitude: 6.9603, latitude: 50.9375, accuracy: 5 });
  await page.addInitScript(() => {
    localStorage.setItem("owm:map-layers", JSON.stringify({ streetPhotos: true }));
  });
  await page.route(/\/api\/places\/v1\/street\/tiles\//, (r) => r.fulfill({ status: 204 }));
  const response = page.waitForResponse(
    (r) =>
      r.ok() &&
      r.url().endsWith("/api/route/route") &&
      r.request().postDataJSON().costing === "auto" &&
      r.request().postDataJSON().directions_type !== "none",
  );
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto");
  const leg = (await (await response).json()).trip.legs[0];
  await page.locator(".start-button").click({ timeout: 20_000 });
  const turn = page.locator(".nav-main");
  await expect(turn).toBeVisible();
  const first = (await turn.textContent()) ?? "";
  await expect.poll(() => hasLayer(page, "owm-street-sequences")).toBe(true);
  await openLayers(page);
  const panel = page.getByRole("dialog", { name: "Map layers" });
  const tilt = panel.getByRole("button", { name: "3D", exact: true });
  await expect(tilt).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Street photos" }).click();
  await panel.getByRole("button", { name: "Live traffic" }).click();
  await panel.getByRole("button", { name: "Satellite" }).click();
  await tilt.click();
  await expect(tilt).toHaveAttribute("aria-pressed", "false");
  await panel.getByRole("button", { name: "Close" }).click();

  const point = decodePolyline(leg.shape, 6)[leg.maneuvers[1].begin_shape_index + 1];
  if (!point) throw new Error("Missing point after the first turn");
  await context.setGeolocation({ longitude: point[0], latitude: point[1], accuracy: 5 });
  await expect(turn).not.toHaveText(first);
  await mapIdle(page);
  expect(
    await page.evaluate(() => {
      const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
      return map.getLayoutProperty("owm-buildings-3d", "visibility");
    }),
  ).toBe("none");
  await expect(page.locator(".map-button.tilt")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".map-button.traffic")).toHaveAttribute("aria-pressed", "false");
  expect(await hasLayer(page, "owm-street-sequences")).toBe(false);
  expect(await hasLayer(page, "owm-imagery")).toBe(true);
  expect(await hasLayer(page, "owm-route")).toBe(true);
  await expect(page.locator(".nav-position")).toBeInViewport();
});

test("an electric car gets charging stops on a long drive, and can add them", {
  tag: "@desktop",
}, async ({ page }) => {
  const probe = await page.request.get("/api/places/v1/charging?bbox=8.9,51.9,9.2,52.1");
  const { fetched } = (await probe.json()) as { fetched?: { bnetza?: string } };
  test.skip(!fetched?.bnetza, "places service has no BNetzA charger register yet");
  const bodies = routeBodies(page);
  const lookups: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/places/v1/charging")) lookups.push(new URL(r.url()).pathname);
  });
  await page.goto("/?dir=6.9603,50.9375;13.3777,52.5163&names=Köln|Berlin&mode=auto&ev=250");
  const stops = page.getByRole("region", { name: "Charging stops" });
  await expect(stops).toContainText(/Charging stops: [1-9]/, { timeout: 60_000 });
  // one lookup along each stretch of the route, not a box every few km
  expect(lookups.length).toBeGreaterThan(0);
  expect(lookups.every((p) => p.endsWith("/charging/along"))).toBe(true);
  expect(lookups.length).toBeLessThan(10);
  await expect(stops).toContainText("kW");
  await stops.getByRole("button", { name: "Add them to the route" }).click();
  await expect
    .poll(() => Math.max(...bodies.map((b) => (b.locations as unknown[] | undefined)?.length ?? 0)))
    .toBeGreaterThan(2);
  await expect(stops).toContainText("cover the trip", { timeout: 30_000 });
  await expect(stops.getByRole("button")).toHaveCount(0);
  await expect(page.locator(".route-summary")).toContainText("Driving only");
  const total = stops.locator(".ev-total");
  await expect(total).toContainText(/driving .* charging\. Total with stops/);
  const estimates = await stops.getByRole("listitem").allTextContents();
  expect(estimates.length).toBeGreaterThan(0);
  for (const estimate of estimates) expect(estimate).toMatch(/≈ \d+ min charging/);

  await page.reload();
  // Live routing can change the distances on reload. Each stop still has its own estimate.
  await expect(stops.getByRole("listitem")).toHaveText(
    estimates.map(() => /kW.*≈ \d+ min charging/),
    { timeout: 30_000 },
  );
  await expect(total).toContainText(/driving .* charging\. Total with stops/);
});

test("changing the engine or typing an electric car's range keeps the route", {
  tag: "@desktop",
}, async ({ page }) => {
  const bodies = routeBodies(page);
  const drives = () => bodies.filter((b) => b.costing === "auto" && b.alternates).length;
  await page.goto("/?dir=6.9603,50.9375;7.0982,50.7374&names=Cologne|Bonn&mode=auto");
  const summary = page.locator(".route-summary").first();
  await expect(summary).toBeVisible({ timeout: 30_000 });
  const original = drives();
  expect(original).toBeGreaterThan(0);
  await page.locator(".options-toggle").click();
  const engine = page.getByLabel("Engine");
  const energy = page.locator(".route-facts .fact").filter({ hasText: "≈" });
  await expect(energy).toContainText("l petrol ·");
  await engine.selectOption("diesel");
  await expect(energy).toContainText(/l diesel · \d+ kg CO₂/);
  await engine.selectOption("hybrid");
  await expect(energy).toContainText(/l petrol \(hybrid\) · \d+ kg CO₂/);
  await expect(page).not.toHaveURL(/diesel|hybrid/);
  await engine.selectOption("electric");
  const range = page.getByLabel("Electric car: range (km)");
  // leaving without a range goes back to the fuel in effect
  await expect(range).toBeFocused();
  await range.blur();
  await expect(engine).toHaveValue("hybrid");
  await engine.selectOption("electric");
  // "3" and "30" are no range yet: the field keeps them, and the route stays
  await range.pressSequentially("30");
  await expect(range).toHaveValue("30");
  await expect(summary).toBeVisible();
  await range.pressSequentially("0");
  await expect(range).toHaveValue("300");
  await expect(page).toHaveURL(/[?&]ev=300\b/);
  await expect(energy).toContainText("kWh");
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await range.fill("");
  await expect(page).not.toHaveURL(/[?&]ev=/);
  await expect(energy).toContainText("petrol (hybrid)");
  await expect(summary).toBeVisible({ timeout: 30_000 });
  expect(drives()).toBe(original);
  await page.reload();
  await expect(energy).toContainText("petrol (hybrid)", { timeout: 30_000 });
});

test("fuel-saving routes cap the speed at 100 km/h", { tag: "@desktop" }, async ({ page }) => {
  const bodies = routeBodies(page);
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto&eco=1");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 30_000 });
  const auto = bodies
    .map((b) => (b.costing_options as Record<string, Record<string, unknown>> | undefined)?.auto)
    .find(Boolean);
  expect(auto?.top_speed).toBe(100);
});

test("a city route counts the traffic lights on the way", { tag: "@desktop" }, async ({ page }) => {
  // Köln Neumarkt → Ehrenfeld: through city streets with many signals
  await page.goto("/?dir=6.9475,50.9361;6.9150,50.9500&names=Neumarkt|Ehrenfeld&mode=auto");
  await expect(page.locator(".route-signals")).toContainText(/\d+ traffic lights on the way/, {
    timeout: 30_000,
  });
});

test("car parks show free spaces from the operators' feeds", async ({ page }) => {
  // (a 429, the rate limit all tests share, is no answer: not "no live data", ask again)
  const freiburg = "/api/places/v1/parking?bbox=7.83,47.98,7.87,48.01";
  let probe = await page.request.get(freiburg);
  while (probe.status() === 429) {
    await page.waitForTimeout(1_000);
    probe = await page.request.get(freiburg);
  }
  const { sites } = (await probe.json()) as { sites?: Array<{ free?: number }> };
  test.skip(!sites?.some((s) => s.free !== undefined), "no live parking data for Freiburg yet");
  await page.goto("/#map=16/47.9950/7.8490"); // Freiburg centre
  await page.getByRole("button", { name: "Parking" }).first().click();
  await expect(page.locator(".category .charging-badge").first()).toHaveText(
    /(\d+ spaces? free|Full)/,
    { timeout: 20_000 },
  );
});

test("a car park's card shows how full it usually is, from the operator's counts", async ({
  page,
}) => {
  const site = {
    id: "mobidata-bw:900",
    name: "P4 Am Bahnhof",
    lngLat: [7.8429173, 47.9989705],
    capacity: 300,
    free: 30,
    updated: new Date().toISOString(),
    source: "mobidata-bw",
  };
  await page.route("**/api/places/v1/parking?*", (route) =>
    route.fulfill({ json: { sites: [site] } }),
  );
  // usually 40 % taken at every hour from 6 to 22: 90 % now is fuller than usual
  const week = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, (_, h) => (h >= 6 && h <= 22 ? 40 : null)),
  );
  await page.route("**/api/places/v1/parking/typical?*", (route) =>
    route.fulfill({ json: { id: site.id, week, since: "2026-11-15" } }),
  );
  await page.goto(
    "/?place=7.8429173,47.9989705&name=P4%20Am%20Bahnhof&cat=amenity=parking#map=17/47.999/7.843",
  );
  const usual = page.locator(".usual-occupancy");
  await expect(usual).toContainText("How full it usually is");
  // 17 hours (6–22), one bar each, with the hour and value on hover
  await expect(usual.locator(".usual-col")).toHaveCount(17);
  await expect(usual.locator(".usual-col").first()).toHaveAttribute("title", /usually 40% full/);
  await expect(usual).toContainText("Learnt from the operator's live counts since");
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Berlin",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(new Date()),
  );
  if (hour >= 6 && hour <= 22) await expect(usual).toContainText("Fuller than usual");
  // another day keeps the same axis
  await usual.getByRole("combobox", { name: "Day" }).selectOption({ index: 2 });
  await expect(usual.locator(".usual-col")).toHaveCount(17);
});

test("Zürich pool cards show sensor counts and the city's level without inferring capacity", async ({
  page,
}, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-12-20T09:40Z")); // Sunday 10:40 in Zürich
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: {
        features: [
          {
            geometry: { type: "Point", coordinates: [8.5328679, 47.3720874] },
            properties: {
              osm_type: "W",
              osm_id: 10696509,
              name: "Hallenbad City",
              osm_key: "leisure",
              osm_value: "sports_centre",
              extra: { opening_hours: "Mo-Su 06:00-22:00" },
            },
          },
        ],
      },
    }),
  );
  const sunday = [20, 42, 75, 96, 142, 128, null, 65, 50, 93, 88, 52, 43, 61, 58, 15];
  const week = Array.from({ length: 7 }, (_, day) =>
    Array.from({ length: 24 }, (_, h) => (day === 6 ? (sunday[h - 6] ?? null) : null)),
  );
  await page.route("**/api/places/v1/zurich-pools", (route) =>
    route.fulfill({
      json: {
        "SSD-4": {
          live: { updated: "2026-12-20T09:32:28.512Z", level: 2, count: 88 },
          typical: { id: "SSD-4", since: "2026-12-06", week },
        },
      },
    }),
  );
  await page.goto(
    "/?place=8.5328679,47.3720874&name=Hallenbad%20City&osm=w10696509&cat=leisure%3Dsports_centre",
  );
  const pool = page.getByRole("region", { name: "Pool busyness" });
  await expect(pool).toContainText("Level 2 of 4 · Sensor count 88");
  await expect(pool).toContainText("now 88, usually 142");
  await expect(pool.locator(".usual-live")).toHaveCount(1);
  await expect(pool.locator(".usual-col.current")).toHaveAttribute(
    "title",
    /usual sensor count 142/,
  );
  await expect(pool.getByRole("link", { name: "CC0" })).toHaveCount(1);
  if (process.env.OWM_SHOTS) {
    await pool.screenshot({ path: `${process.env.OWM_SHOTS}/pool-${testInfo.project.name}.png` });
  }
  await pool.getByRole("combobox", { name: "Day" }).selectOption({ index: 0 });
  await expect(pool).toContainText("Not counted on this day yet");
  await expect(pool.locator(".usual-live")).toHaveCount(0);
});

test("public transport can use shared bikes (GBFS through the transit service)", async ({
  page,
}) => {
  test.slow();
  // Berlin, Alexanderplatz → Görlitzer Park: nextbike/Call a Bike cover it
  await page.goto(
    "/?dir=13.4132,52.5219;13.4370,52.4968&names=Alexanderplatz|Görlitzer Park&mode=transit&rent=1",
  );
  // one option on: the Options button says so
  await expect(page.locator(".options-toggle")).toContainText("1");
  await page.locator(".options-toggle").click();
  await expect(page.getByLabel("Shared bikes and scooters")).toBeChecked();
  const options = page.locator(".itinerary-option");
  const failed = page.getByRole("alert").filter({ hasText: "not available" });
  // planning with rental vehicles takes MOTIS several seconds; a busy moment answers 5xx
  await expect(options.first().or(failed)).toBeVisible({ timeout: 45_000 });
  if (await failed.isVisible()) {
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect(options.first()).toBeVisible({ timeout: 45_000 });
  }
  const rental = page.locator(".itinerary-option .rental-chip");
  test.skip((await rental.count()) === 0, "no rental itinerary right now (GBFS feeds?)");
  await rental.first().click();
  await expect(page.locator(".rental-leg").first()).toBeVisible();
  await expect(page.locator(".transit-attribution")).toContainText(/nextbike|MobiData BW/);
});

test("KNMI warnings show the publisher's text in the UI language", async ({ page }) => {
  await page.route("**/api/places/v1/warnings?*", (route) =>
    route.fulfill({
      json: {
        warnings: [
          {
            id: "knmi:1",
            group: "SLIPPERINESS",
            severity: "moderate",
            headline: "Code geel: gladheid",
            lang: "nl",
            translations: { en: { headline: "Code yellow: icy roads", description: "Take care." } },
            expires: "2099-01-01T08:00:00Z",
            source: "knmi",
          },
        ],
      },
    }),
  );
  await page.goto("/?place=4.8951,52.3731&name=Dam");
  const card = page.getByRole("region", { name: "Weather warnings" });
  await card.locator("summary").click();
  await expect(card).toContainText("Code yellow: icy roads");
  await expect(card).not.toContainText("Code geel");
  await expect(card).toContainText("KNMI");
});

test("a review is signed on the device and sent through our service (intercepted)", async ({
  page,
}) => {
  const sent: string[] = [];
  await page.route("**/api/places/v1/reviews?*", (route) =>
    route.fulfill({
      json: {
        reviews: [],
        count: 0,
        source: "Mangrove Reviews",
        license: "CC BY 4.0",
      },
    }),
  );
  await page.route("**/api/places/v1/reviews", async (route) => {
    sent.push((JSON.parse(route.request().postData() ?? "{}") as { jwt: string }).jwt);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  // nothing reviewed yet: tapping a star opens the form with it chosen
  await page.getByRole("button", { name: "4 stars" }).click();
  await expect(page.getByRole("radio", { name: "4 stars" })).toBeChecked();
  await page.getByLabel("What was it like? (optional)").fill("Worth the climb.");
  await page.getByRole("button", { name: "Publish review" }).click();
  await expect(page.getByRole("status").filter({ hasText: "review is published" })).toBeVisible();
  const [jwt] = sent;
  expect(jwt?.split(".")).toHaveLength(3);
  const payload = JSON.parse(
    Buffer.from((jwt ?? "").split(".")[1] ?? "", "base64url").toString("utf8"),
  );
  expect(payload).toMatchObject({ rating: 75, opinion: "Worth the climb." });
  expect(payload.sub).toMatch(/^geo:50\.941300,6\.958300\?q=/);
  // the key stays on this device
  const key = await page.evaluate(() => localStorage.getItem("owm:mangrove-key"));
  expect(key).toContain('"d"');
});

test("the end of a trip to a place asks for a rating, published only on a second tap (intercepted)", async ({
  page,
  context,
}) => {
  await context.setGeolocation({ latitude: 52.52, longitude: 13.405 });
  const sent: string[] = [];
  await page.route("**/api/places/v1/reviews", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent.push((JSON.parse(route.request().postData() ?? "{}") as { jwt: string }).jwt);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto(
    "/?simulate=1&place=13.4071636,52.5177268&name=Caf%C3%A9%20zur%20Alten%20Zicke&osm=n4962929345&cat=amenity=cafe",
  );
  await page.getByRole("button", { name: "Directions" }).first().click();
  await page.getByText("Your location").first().click();
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 30_000 });
  const banner = page.locator(".nav-banner");
  await expect(banner.getByText("How was Café zur Alten Zicke?")).toBeVisible({ timeout: 90_000 });
  await banner.getByRole("button", { name: "4 stars" }).click();
  // a tap on the stars sends nothing: it says the review is public first
  await expect(banner).toContainText("Published openly");
  expect(sent).toHaveLength(0);
  await banner.getByRole("button", { name: "Publish review" }).click();
  await expect(banner.getByRole("status")).toContainText("review is published");
  const payload = JSON.parse(
    Buffer.from((sent[0] ?? "").split(".")[1] ?? "", "base64url").toString("utf8"),
  );
  expect(payload).toMatchObject({
    rating: 75,
    metadata: { osm_id: "node/4962929345", is_personal_experience: true },
  });
  // not asked again for this place on this device
  expect(await page.evaluate(() => localStorage.getItem("owm:rated-places"))).toContain(
    "node/4962929345",
  );
});

test("nearby lists show open-review ratings where there are any (intercepted)", async ({
  page,
}) => {
  let asked = 0;
  await page.route("**/api/places/v1/reviews/summary", async (route) => {
    asked++;
    const { places } = JSON.parse(route.request().postData() ?? "{}") as {
      places: Array<{ name: string }>;
    };
    // the first place has three reviews, the others none
    await route.fulfill({
      json: { summaries: places.map((_, i) => (i === 0 ? { count: 3, average: 80 } : null)) },
    });
  });
  await page.goto("/#map=16/52.5225/13.4115");
  await page.getByRole("button", { name: "Hotels", exact: true }).click();
  await expect(page.locator(".category .list-item").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("img", { name: "4.2 of 5 stars, 3 open reviews" })).toHaveCount(1);
  await expect(page.locator(".result-rating").first()).toHaveText(/★ 4\.2 \(3\)/);
  // one request for the whole list
  expect(asked).toBe(1);
});

/** The places service's fuel answer with the hand-written MTS-K example (not real prices). */
const fuelAnswer = {
  stations: [
    {
      id: "mtsk:0e2a1c3b-0000-4000-8000-000000000001",
      name: "Esso Gneisenaustraße",
      brand: "ESSO",
      address: "Gneisenaustraße 106, 10961 Berlin",
      lngLat: [13.39012, 52.49287],
      prices: { e5: 1.789, e10: 1.729, diesel: 1.659 },
      updated: new Date(Date.now() - 20 * 60_000).toISOString(),
      source: "example",
    },
    {
      id: "mtsk:0e2a1c3b-0000-4000-8000-000000000002",
      name: "JET BERLIN KREUZBERGSTR. 41",
      brand: "JET",
      address: "Kreuzbergstr. 41, 10965 Berlin",
      lngLat: [13.37462, 52.48941],
      prices: { e5: 1.749, e10: 1.689, diesel: 1.619 },
      source: "example",
    },
    {
      id: "mtsk:0e2a1c3b-0000-4000-8000-000000000004",
      name: "Freie Tankstelle Hornstraße",
      address: "Hornstraße 3, 10963 Berlin",
      lngLat: [13.38072, 52.49668],
      prices: { diesel: 1.599 },
      source: "example",
    },
  ],
  max: [
    {
      country: "be",
      prices: { e10: 1.825, e5: 1.84, super98: 1.878, diesel: 2.223, lpg: 1.003 },
      validFrom: "2026-12-05",
      source: "statbel",
    },
    {
      country: "lu",
      prices: { e10: 1.604, super98: 1.698, diesel: 1.831, lpg: 0.877 },
      validFrom: "2026-12-04",
      source: "statec",
    },
  ],
};

test("gas stations show their prices and sort by the cheapest", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.route("**/api/places/v1/fuel?*", (route) => {
    const [w, s, e, n] = (new URL(route.request().url()).searchParams.get("bbox") ?? "")
      .split(",")
      .map(Number) as [number, number, number, number];
    const stations = fuelAnswer.stations.filter(({ lngLat: [x = 0, y = 0] }) => {
      return x >= w && x <= e && y >= s && y <= n;
    });
    return route.fulfill({ json: { ...fuelAnswer, stations } });
  });
  await page.goto("/#map=15/52.4925/13.3850"); // Berlin-Kreuzberg, Mehringdamm
  await page.getByRole("button", { name: "Gas stations" }).first().click();
  const list = page.locator(".category .place-list");
  await expect(list.getByText("Super E10 1.729 €")).toBeVisible({ timeout: 20_000 });
  // a station only the feed knows is listed too
  await expect(list.getByText("Freie Tankstelle Hornstraße")).toBeVisible();
  await expect(page.locator(".category .fuel-source")).toContainText(
    "Markttransparenzstelle für Kraftstoffe (MTS-K)",
  );

  await page.getByRole("button", { name: "Cheapest first" }).click();
  await expect(list.locator(".fuel-price").first()).toHaveText("Super E10 1.689 €");
  await page.getByRole("button", { name: "Diesel", exact: true }).click();
  await expect(list.locator(".fuel-price").first()).toHaveText("Diesel 1.599 €");

  await list.getByText("Esso", { exact: false }).first().click();
  const card = page.locator(".fuel-info");
  await expect(card).toContainText("Fuel prices");
  await expect(card).toContainText("Example data, not real prices");
  await expect(card).toContainText("Reported for Esso Gneisenaustraße, Gneisenaustraße 106");
  await expect(card).toContainText("Markttransparenzstelle für Kraftstoffe (MTS-K)");

  // wrong data goes to the complaints office (§ 7 MTSKraftV)
  let sent: unknown;
  await page.route("**/api/places/v1/fuel/complaints", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true } });
  });
  await card.getByRole("button", { name: "Report wrong data" }).click();
  const dialog = page.getByRole("dialog", { name: "Report wrong data" });
  await dialog.getByLabel("What is wrong?").selectOption({ label: "Price of Diesel" });
  await dialog.getByLabel("Price at the pump (€/l)").fill("1,639");
  await dialog.getByRole("button", { name: "Send report" }).click();
  await expect(dialog).toContainText("Thank you! Your report has been saved.");
  expect(sent).toEqual({
    station: "mtsk:0e2a1c3b-0000-4000-8000-000000000001",
    type: "wrongPriceDiesel",
    price: 1.639,
  });
});

test("Belgian gas stations show the official maximum prices", async ({ page }) => {
  await page.route("**/api/places/v1/fuel?*", (route) =>
    route.fulfill({ json: { ...fuelAnswer, stations: [] } }),
  );
  await page.goto("/#map=15/50.8466/4.3528"); // Brussels centre
  await page.getByRole("button", { name: "Gas stations" }).first().click();
  const list = page.locator(".category .place-list");
  const badge = list.locator(".fuel-max").first();
  test.skip(
    !(await badge
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false)),
    "no gas station near Brussels centre in the search index",
  );
  await expect(badge).toHaveText("Super E10 max. price 1.825 €");
  await expect(page.locator(".category .fuel-source")).toContainText("Statbel");
  // no station prices: no sorting by them
  await expect(page.getByRole("button", { name: "Cheapest first" })).toHaveCount(0);
  await list.locator(".list-item").first().click();
  const card = page.locator(".fuel-info");
  await expect(card).toContainText("Maximum prices");
  await expect(card).toContainText("Official maximum prices in Belgium from Dec 5");
  await expect(card).toContainText("Diesel");
  await expect(card).toContainText("2.223 €");
  // the source's page and its licence, each a link
  await expect(card.getByRole("link", { name: "CC BY 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by/4.0/",
  );
  await expect(card.locator('a[href^="https://economie.fgov.be/"]').first()).toBeVisible();
});

test("place card: Wikidata's address instead of the nearest street, phone, copy buttons", async ({
  page,
  context,
}) => {
  // the media answer of the places service, as it is for the Rijksmuseum (its OSM area has no
  // addr:* and no phone; the geocoder answers the nearest street, Paulus Potterstraat)
  await page.route("**/api/places/v1/media?*", (route) =>
    route.fulfill({
      json: {
        photos: [],
        contact: {
          address: "Museumstraat 1",
          postcode: "1071XX",
          phone: "+31-20-674-7352",
          source: "Wikidata",
          url: "https://www.wikidata.org/wiki/Q190804",
        },
      },
    }),
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum");
  const details = page.locator(".place-details");
  const address = details.locator("li").filter({ hasText: "Museumstraat 1" });
  // (after the geocoder's lookup of the linked place: its city)
  await expect(address).toContainText("Museumstraat 1, 1071XX Amsterdam, Netherlands", {
    timeout: 15_000,
  });
  await expect(address.getByRole("link", { name: "Wikidata" })).toHaveAttribute(
    "href",
    "https://www.wikidata.org/wiki/Q190804",
  );
  await expect(details).not.toContainText("Paulus Potterstraat");
  await expect(details.getByRole("link", { name: "+31-20-674-7352" })).toHaveAttribute(
    "href",
    "tel:+31206747352",
  );
  await address.getByRole("button", { name: "Copy address" }).click();
  await expect(address.getByRole("status")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "Museumstraat 1, 1071XX Amsterdam, Netherlands",
  );
});

test("a dropped pin's card shows the address its lookup found", async ({ page, isMobile }) => {
  // the geocoder's answer at the spot, wherever that is
  await page.route("**/api/search/reverse?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [Number(q.get("lon")), Number(q.get("lat"))] },
            properties: {
              type: "house",
              name: "Kölner Dom",
              street: "Domkloster",
              housenumber: "4",
              postcode: "50667",
              city: "Köln",
              countrycode: "DE",
            },
          },
        ],
      },
    });
  });
  await page.goto("/#map=17/50.9413/6.9583");
  // MapKeyboard sets this role once the map's interaction handlers are attached.
  const box = await page.getByRole("application", { name: "Map" }).boundingBox();
  if (!box) throw new Error("no map");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const here = page.locator(".context-menu").getByRole("button", { name: "What's here?" });
  if (isMobile) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await expect(here).toBeVisible();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await here.tap();
  } else {
    await page.mouse.click(x, y, { button: "right" });
    await here.click();
  }
  await expect(page.locator(".place-details")).toContainText("Domkloster 4, 50667 Köln, Germany", {
    timeout: 15_000,
  });
});
