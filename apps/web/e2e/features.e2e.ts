import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { expect, jumpTo, mapIdle, type Page, type Route, test } from "./fixtures.ts";

const COLOGNE_DUESSELDORF =
  "/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto";

/** Bodies of the /route requests the app sends from now on. */
function routeBodies(page: Page): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/route/route")) bodies.push(JSON.parse(r.postData() ?? "{}"));
  });
  return bodies;
}

test("navigation shows the speed limit and the current speed", async ({ page, isMobile }) => {
  if (isMobile) {
    await page.setViewportSize({ width: 338, height: 750 });
    // The warning waits for both requests, even when the events request fails.
    await page.route(
      (url) =>
        url.pathname === "/api/traffic/v1/events" ||
        url.pathname.startsWith("/api/traffic/v1/flow/"),
      (route) => route.fulfill({ status: 503 }),
    );
  }
  await page.goto(`${COLOGNE_DUESSELDORF.replace("?", "?simulate=1&")}`);
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  await expect(page.locator(".navigation .speed-sign")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".navigation .speed-sign")).toHaveText(/^\d+$/);
  await expect(page.locator(".navigation .speedometer")).toContainText("km/h");
  if (isMobile) {
    // The sign used to cover the last line of the traffic warning on narrow phones.
    const alert = page.locator(".traffic-alert");
    await expect(alert).toContainText("Live traffic can't be loaded");
    const bottom = await alert.evaluate((el) => el.getBoundingClientRect().bottom);
    const top = await page.locator(".nav-speed").evaluate((el) => el.getBoundingClientRect().top);
    expect(bottom).toBeLessThanOrEqual(top);
  }
});

test("short landscape screens keep both turns, speed and position in view", async ({
  page,
  isMobile,
}) => {
  await page.addInitScript(() => localStorage.setItem("owm:language", '"de"'));
  if (isMobile) {
    await page.route(/\/api\/traffic\/v1\/(events\?|flow\/)/, (route) =>
      route.fulfill({ status: 503 }),
    );
    await page.addInitScript(() =>
      localStorage.setItem("owm:map-layers", JSON.stringify({ streetPhotos: true })),
    );
    await page.route("**/api/places/v1/street/tiles/**", (route) => route.fulfill({ status: 503 }));
  }
  // Keep the exit within 600 m so its sign and the following turn show together.
  const shape = encodePolyline(
    [
      [6.958, 50.943],
      [6.951, 50.943],
      [6.951, 50.947],
      [6.946, 50.947],
    ],
    6,
  );
  const maneuvers = [
    { type: 1, instruction: "Richtung Westen fahren." },
    {
      type: 20,
      instruction: "An der Ausfahrt abfahren Richtung Zoobrücke/Nippes.",
      sign: {
        exit_toward_elements: [{ text: "Zoobrücke" }, { text: "Nippes" }, { text: "Lindenthal" }],
      },
    },
    { type: 15, instruction: "Links abbiegen." },
    { type: 4, instruction: "Ziel erreicht." },
  ].map((turn, i) => ({
    ...turn,
    begin_shape_index: i,
    end_shape_index: Math.min(i + 1, 3),
    length: 0.4,
    time: 400,
  }));
  // 22 minutes, like real trips: from 10 minutes the arrival time takes a line of its own.
  const trip = { summary: { length: 1.3, time: 1300 }, legs: [{ shape, maneuvers }] };
  await page.route("**/api/route/route", (route) => route.fulfill({ json: { trip } }));
  await page.route("**/api/route/trace_attributes", (route) =>
    route.fulfill({ json: { edges: [{ speed_limit: 50, length: 1.3 }] } }),
  );
  // the page's clock, to stop the simulated drive below
  await page.clock.install();
  await page.goto("/?simulate=1&dir=6.958,50.943;6.946,50.947&names=Start|Ziel&mode=auto");
  await page.locator(".start-button").click({ timeout: 20_000 });
  await expect(page.locator(".nav-main")).toContainText("Zoobrücke", { timeout: 20_000 });
  await expect(page.locator(".speed-sign")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".nav-then")).toBeVisible();
  const alert = page.locator(".traffic-alert");
  if (isMobile) await expect(alert).toBeVisible();
  // `?simulate=1` drives 4 m a second here (4× the trip's pace), and the exit's sign goes
  // once it is passed. So that a slow, CPU-rendered browser (CI) can't get there during the
  // viewports below, the page's time stops here and goes on by a second (one step of the
  // drive, 4 m) for the map to follow each size.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  for (const viewport of [
    { width: 750, height: 338 },
    { width: 320, height: 256 },
    { width: 450, height: 350 },
    { width: 568, height: 320 },
  ]) {
    await page.setViewportSize(viewport);
    await page.clock.runFor(1000);
    for (const selector of [".nav-main", ".nav-sign", ".nav-then", ".speed-sign", ".speedometer"]) {
      await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
    }
    const turn = await page.locator(".nav-then").boundingBox();
    const speed = await page.locator(".nav-speed").boundingBox();
    expect(turn && speed && turn.y + turn.height <= speed.y).toBe(true);
    // Inside the viewport can still mean behind the banner or trip bar.
    const banner = await page.locator(".nav-banner").boundingBox();
    const footer = await page.locator(".nav-footer").boundingBox();
    await expect(page.locator(".nav-position")).toBeInViewport({ ratio: 1 });
    const marker = await page.locator(".nav-position").boundingBox();
    if (!banner || !speed || !footer || !marker) throw new Error("Missing navigation overlay");
    expect(marker.y >= banner.y + banner.height || marker.x >= banner.x + banner.width).toBe(true);
    expect(marker.x).toBeGreaterThanOrEqual(speed.x + speed.width);
    expect(marker.x + marker.width).toBeLessThanOrEqual(footer.x);
    for (const button of await page.locator(".nav-footer :is(button, select)").all()) {
      await button.click({ trial: true });
    }
    if (isMobile) {
      // The warning can be in the viewport but hidden behind the turn banner.
      await expect(alert).toBeInViewport({ ratio: 1 });
      await alert.locator("span").click({ trial: true });
      await alert.getByRole("button").click({ trial: true });
      await page
        .getByText("Straßenfotos können gerade nicht geladen werden.")
        .click({ trial: true });
    }
  }
});

test("starting navigation cancels the map pick and its lookup", async ({ page, isMobile }) => {
  const routes = routeBodies(page);
  await page.goto(
    "/?simulate=1&dir=13.38,52.51;13.4,52.53;13.41,52.54&names=Origin|Via|Destination#map=15/52.517/13.39",
  );
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  const canvas = page.locator("canvas.maplibregl-canvas");
  await page.getByRole("button", { name: "Click on the map to choose" }).last().click();
  await expect(canvas).toHaveCSS("cursor", "crosshair");

  // Hold the first click's address until after another click during navigation.
  const reverse = "**/api/search/reverse?*";
  const picks: Route[] = [];
  await page.route(reverse, (route) => {
    picks.push(route);
  });
  await canvas.click({ position: isMobile ? { x: 120, y: 145 } : { x: 930, y: 330 } });
  await expect.poll(() => picks.length).toBe(1);
  await page.locator(".start-button").click();
  await expect(page.locator(".navigation")).toBeVisible();
  await expect(canvas).not.toHaveCSS("cursor", "crosshair");
  await canvas.click({ position: isMobile ? { x: 120, y: 315 } : { x: 930, y: 330 } });
  const reply = page.waitForResponse(reverse);
  await picks[0]?.fulfill({ json: { features: [] } });
  await (await reply).finished();

  // Check while driving: ending navigation restores the original trip even after a reroute.
  await page.evaluate(
    () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))),
  );
  expect(picks).toHaveLength(1);
  expect(routes.length).toBeGreaterThan(0);
  for (const { locations } of routes)
    expect((locations as unknown[]).at(-1)).toMatchObject({ lon: 13.41, lat: 52.54 });
});

test("navigation keeps the speed limit when the exact route match fails", {
  tag: "@desktop",
}, async ({ page }) => {
  const matches: string[] = [];
  await page.route("**/api/route/trace_attributes", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { shape_match?: string };
    matches.push(body.shape_match ?? "");
    if (body.shape_match === "walk_or_snap")
      return route.fulfill({
        status: 400,
        json: { error_code: 443, error: "Exact route match algorithm failed to find path" },
      });
    return route.continue();
  });
  await page.goto(`${COLOGNE_DUESSELDORF.replace("?", "?simulate=1&")}`);
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  await expect(page.locator(".navigation .speed-sign")).toBeVisible({ timeout: 20_000 });
  expect(matches).toContain("map_snap");
});

test("route details show exit numbers and toll/ferry badges come from the route", async ({
  page,
}) => {
  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  // Köln → Düsseldorf leaves the A 3 / A 46 at numbered exits
  await expect(page.locator(".maneuvers .exit-number").first()).toContainText("Exit");
});

test("refresh asks for the route again from where the user is now", { tag: "@desktop" }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["geolocation"]);
  const bodies = routeBodies(page);
  const starts = () =>
    bodies.map((b) => (b.locations as Array<{ lon: number; lat: number }>)[0]?.lon);
  await page.goto("/?dir=;6.7735,51.2277&names=|Düsseldorf&mode=auto");
  await page.getByRole("combobox", { name: "Start", exact: true }).click();
  // Chromium timestamps the fix when set. Loading the page can take longer than its lifetime.
  await context.setGeolocation({ longitude: 6.9603, latitude: 50.9375 });
  await page.getByRole("option", { name: "Your location" }).click();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  expect(starts()).toContain(6.9603);
  // from here already: nothing to say about where navigation starts
  await expect(page.locator(".start-from-here")).toHaveCount(0);
  // a few kilometres on: the start moves along with the refresh
  await context.setGeolocation({ longitude: 6.9, latitude: 51.0 });
  await page.getByRole("button", { name: "Refresh route" }).click();
  await expect.poll(starts, { timeout: 20_000 }).toContain(6.9);
  // the old route stays shown while the new one loads: wait for it to be in
  await expect(page.getByRole("status").filter({ hasText: "Finding routes" })).toBeHidden({
    timeout: 20_000,
  });
  await expect(page.locator(".route-summary")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Start", exact: true })).toHaveValue(
    "Your location",
  );
});

test("bike type is sent to the router and remembered on this device", async ({ page }) => {
  const bodies = routeBodies(page);
  await page.goto("/?dir=6.9603,50.9375;7.0982,50.7374&names=Cologne|Bonn&mode=bicycle");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await page.locator(".options-toggle").click();
  // the select's accessible name includes the chosen option ("Bike City / trekking bike")
  await page.getByLabel(/^Bike/).selectOption("road");
  await expect
    .poll(() =>
      bodies.some(
        (b) =>
          (b.costing_options as { bicycle?: { bicycle_type?: string } })?.bicycle?.bicycle_type ===
          "Road",
      ),
    )
    .toBe(true);
  // the button counts changed settings: the bike type is one
  await expect(page.locator(".options-toggle .chip-value")).toHaveText("1");
  await page.reload();
  await expect(page.locator(".options-toggle .chip-value")).toHaveText("1");
  await page.locator(".options-toggle").click();
  await expect(page.getByLabel(/^Bike/)).toHaveValue("road");
});

test("switching from a fuel-saving car to a moped keeps the moped speed", {
  tag: "@desktop",
}, async ({ page }) => {
  const bodies = routeBodies(page);
  await page.goto(`${COLOGNE_DUESSELDORF}&eco=1`);
  await page.locator(".options-toggle").click();
  const eco = page.getByLabel("Fuel-saving (at most 100 km/h)");
  await expect(eco).toBeChecked();
  await page.getByLabel("Vehicle").selectOption("scooter");
  await expect(eco).toHaveCount(0);
  await expect(page.locator(".options-toggle .chip-value")).toHaveText("1");
  await expect(page).not.toHaveURL(/eco=1/);
  const scooter = () => bodies.find((b) => b.costing === "motor_scooter");
  await expect.poll(scooter).toBeDefined();
  expect(scooter()).not.toHaveProperty("costing_options.motor_scooter.top_speed");
  await page.getByLabel("Vehicle").selectOption("car");
  await expect(eco).toBeChecked();
});

test("truck routing sends the truck costing with its dimensions", { tag: "@desktop" }, async ({
  page,
}) => {
  const bodies = routeBodies(page);
  await page.goto(COLOGNE_DUESSELDORF);
  await page.locator(".options-toggle").click();
  await page.getByLabel("Vehicle").selectOption("truck");
  await page.getByLabel("Height (m)").fill("3.5");
  await expect
    .poll(() =>
      bodies.some(
        (b) =>
          b.costing === "truck" &&
          (b.costing_options as { truck?: { height?: number } })?.truck?.height === 3.5,
      ),
    )
    .toBe(true);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("truck routing waits for valid dimensions and shares the exact decimals", {
  tag: "@desktop",
}, async ({ page }) => {
  const bodies = routeBodies(page);
  const trip = "/?dir=13.413636,52.521981;13.369661,52.524945&mode=auto&veh=truck";
  await page.goto(`${trip}&th=4&tw=18`);
  const summary = page.locator(".route-summary");
  await expect(summary).toBeVisible({ timeout: 20_000 });
  await page.locator(".options-toggle").click();
  const height = page.getByLabel("Height (m)");
  const weight = page.getByLabel("Weight (t)");
  const replace = async (field: typeof height, value: string) => {
    await field.press("Control+a");
    await field.pressSequentially(value);
    await field.press("Tab");
  };
  await replace(height, "6");
  await expect(height).toHaveAttribute("aria-invalid", "true");
  await expect(height).toHaveAccessibleDescription(/1\.5.*5/);
  await expect(summary).toBeHidden();
  await expect(page).not.toHaveURL(/th=6/);
  await weight.fill("184.5");
  await expect(weight).toHaveAccessibleDescription(/2.*60/);
  await page.getByRole("tab", { name: /^Bike/ }).click();
  await expect(summary).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: /^Truck/ }).click();
  await expect(summary).toBeHidden();
  await page.reload();
  await expect(page.getByText("Check the truck dimensions in Options.")).toBeVisible();
  // An old link must not route with this device's previous (smaller) truck either.
  await page.goto(`${trip}&th=43.2&tw=184.5`);
  await page.locator(".options-toggle").click();
  await expect(height).toHaveAttribute("aria-invalid", "true");
  await expect(weight).toHaveAttribute("aria-invalid", "true");
  await replace(height, "3.05");
  await expect(summary).toBeHidden();
  for (const body of bodies.filter((b) => b.costing === "truck")) {
    expect(body.costing_options).toMatchObject({ truck: { height: 4, weight: 18 } });
  }
  await replace(weight, "18.25");
  await expect(summary).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/th=3\.05&tw=18\.25/);
  await page.reload();
  await expect(summary).toBeVisible({ timeout: 20_000 });
  expect(bodies.filter((b) => b.costing === "truck").at(-1)?.costing_options).toMatchObject({
    truck: { height: 3.05, weight: 18.25 },
  });
});

test("choosing the same stop again ignores the cancelled map click", async ({ page, isMobile }) => {
  await page.goto(
    "/?dir=13.38,52.51;13.4,52.53;13.41,52.54&names=Origin|Via|Destination#map=15/52.517/13.39",
  );
  const destination = page.getByRole("combobox", { name: "Destination" });
  const pin = page.getByRole("button", { name: "Click on the map to choose" }).last();
  const hint = page.getByText("Click on the map to choose", { exact: true });
  const canvas = page.locator(".maplibregl-canvas");
  const position = isMobile ? { x: 120, y: 145 } : { x: 930, y: 330 };
  await pin.click();
  await expect(hint).toBeVisible();
  await expect(canvas).toHaveCSS("cursor", "crosshair");

  // Cancel and start again while the first click is still waiting for its address.
  const reverse = "**/api/search/reverse?*";
  let lookups = 0;
  await page.route(reverse, async (route) => {
    const cancelled = ++lookups === 1;
    if (cancelled) {
      await pin.click();
      await expect(hint).toBeHidden();
      await pin.click();
      await expect(hint).toBeVisible();
    }
    const params = new URL(route.request().url()).searchParams;
    const coordinates = [Number(params.get("lon")), Number(params.get("lat"))];
    const properties = { name: cancelled ? "Cancelled pick" : "Fresh pick" };
    await route.fulfill({ json: { features: [{ geometry: { coordinates }, properties }] } });
  });
  const first = page.waitForResponse(reverse);
  await canvas.click({ position });
  await (await first).finished();
  // Give the handler a paint to apply the response before checking that nothing changed.
  await page.evaluate(
    () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))),
  );
  await expect(destination).toHaveValue("Destination");
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await expect(hint).toBeVisible();

  await canvas.click({ position: { x: position.x + 60, y: position.y } });
  await expect(destination).toHaveValue("Fresh pick");
  await expect(pin).toHaveAttribute("aria-pressed", "false");
});

test("optimise stop order puts the nearer stop first", { tag: "@desktop" }, async ({ page }) => {
  // Köln → Amsterdam → Düsseldorf → Utrecht: visiting Düsseldorf first is much shorter
  await page.goto(
    "/?dir=6.9603,50.9375;4.9003,52.3791;6.7735,51.2277;5.1101,52.0894&names=Köln|Amsterdam|Düsseldorf|Utrecht&mode=auto",
  );
  await page.getByRole("button", { name: "Optimise stop order" }).click({ timeout: 20_000 });
  // the router may be busy with the other parallel tests' long multi-stop routes
  await expect
    .poll(() => new URL(page.url()).searchParams.get("names"), { timeout: 20_000 })
    .toBe("Köln|Düsseldorf|Amsterdam|Utrecht");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("reachable within: switches minutes and plans from the place in the shown mode", {
  tag: "@desktop",
}, async ({ page }) => {
  const isochrones: number[] = [];
  page.on("response", (r) => {
    if (r.url().endsWith("/api/route/isochrone")) isochrones.push(r.status());
  });
  await page.goto("/?reach=6.958300,50.941300&name=K%C3%B6lner%20Dom&mode=bicycle&min=15");
  await expect(page.getByRole("heading", { name: "Reachable in 15 min" })).toBeVisible();
  // Both calculations can outlast Playwright's 5 s default. The app allows 15 s per request.
  await expect.poll(() => isochrones, { timeout: 20_000 }).toContain(200);
  await expect(page.locator(".reach .status")).toBeHidden({ timeout: 20_000 });
  await page.getByRole("button", { name: "30 min" }).click();
  await expect(page.getByRole("heading", { name: "Reachable in 30 min" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("min")).toBe("30");
  await expect.poll(() => isochrones.length, { timeout: 20_000 }).toBeGreaterThan(1);
  expect(isochrones.every((s) => s === 200)).toBe(true);

  await page.getByRole("button", { name: "Directions from here" }).click();
  await expect(page.getByRole("combobox", { name: "Start" })).toHaveValue("Kölner Dom");
  await expect(page.getByRole("combobox", { name: "Destination" })).toHaveValue("");
  await expect(page.getByRole("tab", { name: "Bike" })).toHaveAttribute("aria-selected", "true");
});

test("place card opens the reachable view", async ({ page }) => {
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Reachable within" }).click();
  await expect(page.locator(".reach")).toBeVisible();
  // back returns to the place
  await page.getByRole("button", { name: "Back" }).first().click();
  await expect(page.getByRole("article", { name: "Kölner Dom" })).toBeVisible();
});

test("3D view tilts the map and shows extruded buildings", async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.goto("/#map=16/50.9413/6.9583");
  await page.waitForFunction(() =>
    (window as unknown as { __owmMap?: { loaded: () => boolean } }).__owmMap?.loaded(),
  );
  await page.getByRole("button", { name: "3D view" }).click();
  await expect(page.getByRole("button", { name: "3D view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const visibility = await page.evaluate(() => {
    const map = (
      window as unknown as {
        __owmMap?: { getLayoutProperty: (id: string, p: string) => unknown };
      }
    ).__owmMap;
    return map?.getLayoutProperty("owm-buildings-3d", "visibility");
  });
  expect(visibility).toBe("visible");
});

test("saved places can be exported and imported as files", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() =>
    localStorage.setItem(
      "owm:saved",
      JSON.stringify([{ id: "w1", name: "Früh am Dom", lngLat: [6.9578, 50.9405] }]),
    ),
  );
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export saved places (GPX)" }).click();
  const file = await downloadPromise;
  expect(file.suggestedFilename()).toMatch(/^openwebmap-places-\d{4}-\d{2}-\d{2}\.gpx$/);

  await page.getByLabel("Import places (GeoJSON, GPX, KML)").setInputFiles({
    name: "from-another-app.gpx",
    mimeType: "application/gpx+xml",
    buffer: Buffer.from(
      '<gpx><wpt lat="52.3791" lon="4.9003"><name>Amsterdam Centraal</name></wpt><wpt lat="50.9405" lon="6.9578"><name>dup</name></wpt></gpx>',
    ),
  });
  await expect(page.getByRole("status")).toHaveText("2 places imported.");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("owm:saved") ?? "[]"));
  expect(saved.map((p: { name: string }) => p.name)).toContain("Amsterdam Centraal");
});

test("a full list imports only the places that fit", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "owm:saved",
      JSON.stringify(
        Array.from({ length: 99 }, (_, i) => ({
          id: `n${i}`,
          name: `P${i}`,
          lngLat: [6.95, 50.94],
        })),
      ),
    ),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByLabel("Import places (GeoJSON, GPX, KML)").setInputFiles({
    name: "many.gpx",
    mimeType: "application/gpx+xml",
    buffer: Buffer.from(
      '<gpx><wpt lat="52.3791" lon="4.9003"><name>A</name></wpt><wpt lat="52.37" lon="4.9"><name>B</name></wpt><wpt lat="52.36" lon="4.9"><name>C</name></wpt></gpx>',
    ),
  });
  await expect(page.getByRole("status")).toHaveText(
    "1 imported, no room for 2: you can save 100 places at most.",
  );
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("owm:saved") ?? "[]"));
  expect(saved).toHaveLength(100);
});

test("the settings link to the imprint and privacy pages", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const about = page.getByRole("navigation", { name: "About" });
  await about.scrollIntoViewIfNeeded();
  await expect(about.getByRole("link", { name: "Legal notice" })).toHaveAttribute(
    "href",
    "/legal-notice",
  );
  await expect(about.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
  await expect(about.getByRole("link", { name: "Source code" })).toBeVisible();
  // written by the build (third-party-licenses.ts; scripts/ci/smoke-gateway.sh checks it's served)
  await expect(about.getByRole("link", { name: "Open-source licences" })).toHaveAttribute(
    "href",
    "/third-party-licenses.txt",
  );
});

test("the offline save button and its size estimate fit narrow settings panels", async ({
  page,
}) => {
  await page.setViewportSize({ width: 280, height: 480 });
  await page.addInitScript(() => localStorage.setItem("owm:language", '"nl"'));
  await page.goto("/#map=12/52.52/13.405");
  await page.getByRole("button", { name: "Instellingen" }).click();
  const save = page.getByRole("button", { name: /^Deze weergave bewaren \(~/ });
  await save.focus();
  for (const element of [save, page.locator(".settings-panel")]) {
    expect(await element.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test("a saved area opens its outline and warns when the browser has evicted its tiles", async ({
  page,
}) => {
  // The list can outlive the Cache Storage entry. An online basemap would hide the loss.
  await page.addInitScript(() => {
    localStorage.setItem(
      "owm:offline-areas",
      JSON.stringify([
        {
          id: "evicted",
          name: "Old town",
          bbox: [6.94, 50.93, 6.97, 50.95],
          minZoom: 9,
          maxZoom: 15,
          bytes: 12345,
          tiles: 10,
          savedAt: "2026-01-01",
        },
      ]),
    );
  });
  await page.goto("/#map=12/52.52/13.405");
  await page.getByRole("button", { name: "Settings" }).click();
  const show = page.getByRole("button", { name: "Show coverage of Old town" });
  await show.click();
  const preview = page.getByRole("dialog", { name: "Old town" });
  await expect(preview.locator(".offline-outline")).toBeVisible();
  await expect(preview.getByRole("alert")).toContainText("can't be loaded");
  await page.keyboard.press("Escape");
  await expect(show).toBeFocused();
});

test("offline map names stay with their saved area across edits and reloads", async ({ page }) => {
  await page.goto("/");
  // Two views can have the same automatic name. Only the chosen id should change.
  await page.evaluate(() => {
    const area = {
      name: "Köln",
      bbox: [6.9, 50.9, 7, 51],
      minZoom: 9,
      maxZoom: 15,
      tiles: 20,
      bytes: 2000000,
      savedAt: "2026-01-01",
    };
    localStorage.setItem(
      "owm:offline-areas",
      JSON.stringify([
        { ...area, id: "one" },
        { ...area, id: "two" },
      ]),
    );
  });
  const settings = page.getByRole("button", { name: "Settings" });
  await settings.click();
  const rows = page.locator(".offline-areas li");
  const edit = rows.last().getByRole("button", { name: /^Rename / });
  const field = page.getByRole("textbox", { name: "Map name on this device" });
  await edit.click();
  await expect(field).toHaveValue("Köln");
  await field.fill("  Family visits  ");
  await field.press("Enter");
  await expect(edit).toHaveAccessibleName("Rename Family visits");
  await page.reload();
  await settings.click();
  await expect(rows.first().getByRole("button", { name: "Rename Köln" })).toBeVisible();
  await expect(rows.last().getByRole("button", { name: "Delete Family visits" })).toBeVisible();
  await edit.click();
  await field.fill("");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(edit).toHaveAccessibleName("Rename Köln");
  await rows.last().getByRole("button", { name: "Delete Köln" }).click();
  await expect(rows).toHaveCount(1);
});

test("the settings show the Android app version and link to that exact APK", async ({ page }) => {
  const url = "https://github.com/example/maps/releases/download/android-v1.2.3/maps.apk";
  await page.route("**/api/places/v1/android/release", (route) =>
    route.fulfill({ json: { version: "1.2.3", url } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const group = page.getByRole("group", { name: "Android app" });
  await group.scrollIntoViewIfNeeded();
  await expect(group.getByText("1.2.3")).toBeVisible();
  await expect(group.getByRole("link", { name: "Download the app (APK)" })).toHaveAttribute(
    "href",
    url,
  );
});

test("the Android download fits narrow settings when no release is known", async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 480 });
  await page.addInitScript(() => localStorage.setItem("owm:language", '"fr"'));
  await page.route("**/api/places/v1/android/release", (route) => route.fulfill({ status: 404 }));
  await page.goto("/");
  await page.getByRole("button", { name: "Paramètres" }).click();
  const link = page.getByRole("link", { name: "Télécharger l'application (APK)" });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeVisible();
  const panel = page.locator(".settings-panel");
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const href = await link.getAttribute("href");
  expect(href).toBe("/api/places/v1/android/latest");
  // the places service sends the browser on to the APK (or GitHub's releases page)
  const res = await page.request.get(href as string, { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases/);
});

test("the parked car shows on the home screen and can be forgotten", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() =>
    localStorage.setItem(
      "owm:parking",
      JSON.stringify({ lngLat: [6.9578, 50.9405], at: new Date().toISOString() }),
    ),
  );
  await page.reload();
  await page.getByRole("button", { name: /Parked car/ }).click();
  await expect(page.getByRole("article", { name: "Parked car" })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).first().click();
  await page.getByRole("button", { name: "Forget parking spot" }).click();
  await expect(page.getByRole("button", { name: /Parked car/ })).toBeHidden();
});

test("bike routes show an elevation profile with climb and a hover readout", async ({ page }) => {
  // inject heights into the real response, so this doesn't depend on the graph's DEM data
  await page.route("**/api/route/route", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { elevation_interval?: number };
    const res = await route.fetch();
    const json = await res.json();
    if (body.elevation_interval) {
      for (const trip of [
        json.trip,
        ...(json.alternates ?? []).map((a: { trip: unknown }) => a.trip),
      ])
        for (const leg of trip.legs)
          leg.elevation = leg.elevation.map((_: number, i: number) => 150 + 60 * Math.sin(i / 40));
    }
    await route.fulfill({ response: res, json });
  });
  await page.goto("/?dir=6.0839,50.7753;6.2417,50.5556&names=Aachen|Monschau&mode=bicycle");
  const chart = page.getByRole("img", { name: /^Elevation: \d+ m up · \d+ m down/ });
  await expect(chart).toBeVisible({ timeout: 20_000 });
  await chart.hover();
  await expect(page.locator(".elevation-tooltip")).toContainText(" m");
  if (process.env.OWM_SHOTS)
    await page.screenshot({ path: `${process.env.OWM_SHOTS}/elevation.png` });
});

test("Back from a place along the route returns to the chosen walk", async ({ page, devBuild }) => {
  await page.goto(
    "/?dir=13.413636,52.521981;13.369661,52.524945&names=Alexanderplatz|Berlin+Hauptbahnhof&mode=pedestrian",
  );
  const alternative = page.locator(".route-option").nth(1);
  await alternative.click({ timeout: 20_000 });
  const along = page.getByRole("region", { name: "Along the route" });
  await along.getByRole("button", { name: "Cafés" }).click({ timeout: 20_000 });
  await along.locator(".list-item").first().click({ timeout: 20_000 });
  await expect(page.locator(".place-card")).toBeVisible();
  if (devBuild) await mapIdle(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Start", exact: true })).toHaveValue(
    "Alexanderplatz",
  );
  await expect(page.getByRole("combobox", { name: "Destination" })).toHaveValue(
    "Berlin Hauptbahnhof",
  );
  await expect(page.getByRole("tab", { name: /Walk/, selected: true })).toBeVisible();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  if (devBuild) await mapIdle(page);
  await expect(alternative).toHaveClass(/selected/);
  await expect(page.locator(".marker.start")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".marker.end")).toBeInViewport({ ratio: 1 });
});

test("fuel along the route can be added as a stop", { tag: "@desktop" }, async ({ page }) => {
  await page.goto(COLOGNE_DUESSELDORF);
  const along = page.getByRole("region", { name: "Along the route" });
  await along.getByRole("button", { name: "Gas stations" }).click({ timeout: 20_000 });
  const add = along.getByRole("button", { name: /^Add as stop: / }).first();
  await expect(add).toBeVisible({ timeout: 20_000 });
  await add.click();
  // the station becomes the stop between start and destination
  await expect.poll(() => new URL(page.url()).searchParams.get("dir")?.split(";").length).toBe(3);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  if (process.env.OWM_SHOTS) await page.screenshot({ path: `${process.env.OWM_SHOTS}/along.png` });
});

test("typing a category word (in German) offers the nearby category", async ({ page }) => {
  await page.goto("/#map=14/50.9413/6.9583");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Apotheke");
  const option = page.getByRole("option").first();
  await expect(option).toContainText("Pharmacies");
  await option.click();
  await expect(page.locator(".category")).toBeVisible();
  await expect(page.getByRole("button", { name: /Pharmacies/ }).first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("Back from a nearby pharmacy returns to the filtered list at its original centre", async ({
  page,
}) => {
  const centres = new Set<string>();
  await page.route("**/api/search/reverse?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.getAll("osm_tag").includes("amenity:pharmacy")) return route.fallback();
    centres.add(`${params.get("lon")},${params.get("lat")}`);
    const features = ["Markt-Apotheke", "Park-Apotheke"].map((name, i) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [9.48 + i * 0.005, 48.276] },
      properties: {
        osm_type: "N",
        osm_id: i + 1,
        osm_key: "amenity",
        osm_value: "pharmacy",
        name,
        extra: { opening_hours: i === 0 ? "off" : "24/7" },
      },
    }));
    return route.fulfill({ json: { type: "FeatureCollection", features } });
  });
  await page.goto("/#map=15/48.276/9.478");
  await page.getByRole("combobox").fill("Apotheke");
  await page.getByRole("option").filter({ hasText: "Pharmacies" }).click();
  const names = page.locator(".category .result-name");
  await expect(names).toHaveText(["Markt-Apotheke", "Park-Apotheke"]);
  const open = page.getByRole("button", { name: "Open now", exact: true });
  await open.click();
  await expect(names).toHaveText(["Park-Apotheke"]);
  await names.click();
  await expect(page.locator(".place-card h2")).toHaveText("Park-Apotheke");
  await page.locator(".search-bar").getByRole("button", { name: "Back" }).click();
  await expect(open).toHaveAttribute("aria-pressed", "true");
  await expect(names).toHaveText(["Park-Apotheke"]);
  // The card is still reachable with Forward. Escape follows the same path as its arrow.
  await page.goForward();
  await expect(page.locator(".place-card h2")).toHaveText("Park-Apotheke");
  await page.keyboard.press("Escape");
  await expect(names).toHaveText(["Park-Apotheke"]);
  expect(centres.size).toBe(1);
  // One step back from the list leaves it, without reopening the same card.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();
});

test("typing a chain's name offers all its stores, nearest first (IKEA)", {
  tag: "@desktop",
}, async ({ page }) => {
  // the geocoder's /brand (stubbed: the dev gateway may not pass it on yet)
  const store = (id: number, city: string, lon: number, lat: number) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [lon, lat] },
    properties: {
      osm_type: "W",
      osm_id: id,
      osm_key: "shop",
      osm_value: "furniture",
      type: "house",
      name: "IKEA",
      city,
      countrycode: "DE",
      extra: { brand: "IKEA", opening_hours: "Mo-Sa 10:00-20:00" },
    },
  });
  const brandRequests: string[] = [];
  await page.route("**/api/search/brand?*", (route) => {
    brandRequests.push(route.request().url());
    const q = new URL(route.request().url()).searchParams.get("q")?.toLowerCase();
    return route.fulfill({
      json: {
        type: "FeatureCollection",
        features:
          q === "ikea"
            ? [store(1, "Ulm", 10.0249, 48.3903), store(2, "Sindelfingen", 9.0036, 48.6935)]
            : [],
      },
    });
  });
  await page.goto("/#map=12/48.1554/9.4746");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("ikea");
  const first = page.getByRole("option").first();
  await expect(first).toContainText("IKEA", { timeout: 15_000 });
  await expect(first).toContainText("All locations");
  // the nearest store comes right after it
  await expect(page.getByRole("option").nth(1)).toContainText("Ulm");
  // asked near the map
  expect(new URL(brandRequests.at(-1) ?? "http://x").searchParams.get("lat")).toBeTruthy();
  await first.click();
  await expect(page.locator(".category h2")).toHaveText("IKEA");
  await expect(page.locator(".place-list li")).toHaveCount(2);
  // where each store is tells them apart
  await expect(page.locator(".place-list li").first()).toContainText("Ulm");
  await expect(page.locator(".place-list li").first()).toContainText("km");

  // a route to "IKEA": the nearest store first, no "All locations" (the field picks a place).
  // The search goes by the map's view: pinned to Riedlingen, the default view depends on the
  // region's camera bounds
  await page.goto("/?dir=9.4746,48.1554;&names=Riedlingen|#map=12/48.1554/9.4746");
  const to = page.getByRole("combobox", { name: "Destination" });
  await to.fill("ikea");
  await expect(page.getByRole("option").first()).toContainText("Ulm", { timeout: 15_000 });
  await expect(page.getByRole("option").filter({ hasText: "All locations" })).toHaveCount(0);
});

test("natural-language search: pizza near me lists pizza places around the user", async ({
  page,
}) => {
  // the user is in Berlin (playwright.config.ts), the map elsewhere
  await page.goto("/#map=14/50.9413/6.9583");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("pizza near me");
  const option = page.getByRole("option").first();
  await expect(option).toContainText("Pizza");
  await expect(option).toContainText("Nearby");
  await option.click();
  await expect(page.locator(".category")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pizza", pressed: true })).toBeVisible();
  const items = page.locator(".category .list-item");
  await expect(items.first()).toBeVisible({ timeout: 20_000 });
  // around Berlin's centre, each one a pizza place (by cuisine or name)
  for (const text of await items.allTextContents()) expect(text).toMatch(/pizz/i);
  // (once the map has flown there from Köln)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const m = /map=[\d.]+\/([\d.]+)\//.exec(window.location.hash);
        return m ? Number(m[1]) : 0;
      }),
    )
    .toBeGreaterThan(52);
});

test("nearby cuisine searches by name while the radius is still being decided", async ({
  page,
  devBuild,
  isMobile,
}) => {
  const asked = new Set<string>();
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/search/**", async (route) => {
    const url = new URL(route.request().url());
    const params = url.searchParams;
    if (!params.getAll("osm_tag").includes("amenity:restaurant"))
      return route.fulfill({ json: { features: [] } });
    const restaurant = (id: number, name: string, offset: number) => ({
      geometry: { coordinates: [Number(params.get("lon")) + offset, Number(params.get("lat"))] },
      properties: {
        osm_type: "N",
        osm_id: id,
        osm_key: "amenity",
        osm_value: "restaurant",
        name,
        ...(id === 1 ? { city: "Köln" } : { locality: "Kalk" }),
      },
    });
    if (url.pathname.endsWith("/reverse")) {
      asked.add("radius");
      await wait;
      return route.fulfill({ json: { features: [restaurant(1, "Pizza Napoli", 0)] } });
    }
    const word = params.get("q") ?? "";
    asked.add(word);
    if (word === "pizza") return route.fulfill({ status: 503 });
    return route.fulfill({
      json: {
        features: [
          restaurant(1, "Pizzeria duplicate", 0),
          restaurant(2, "Pizzeria Roma", 0.05), // beyond 1 km, inside the final radius
          restaurant(3, "Pizzeria too far", 1),
        ],
      },
    });
  });
  await page.goto("/#map=15/50.941/6.958");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("pizza");
  await page
    .getByRole("option", { name: /Nearby/ })
    .first()
    .click();
  const pizza = page.getByRole("button", { name: "Pizza", exact: true });
  try {
    await expect.poll(() => [...asked].sort()).toEqual(["pizza", "pizzeria", "radius"]);
    // On phones the sheet used to grow under the pointer, moving the filter away mid-click.
    if (isMobile) {
      await pizza.hover();
      await page.mouse.down();
    }
  } finally {
    release();
  }
  await expect(page.locator(".category .result-name")).toHaveText([
    "Pizza Napoli",
    "Pizzeria Roma",
  ]);
  await expect(page.locator(".category .result-address")).toHaveText([/Köln · /, /Kalk · /]);
  if (isMobile) {
    await page.mouse.up();
    await expect(pizza).toHaveAttribute("aria-pressed", "false");
  } else if (devBuild) {
    const highlighted = () =>
      page.evaluate(() => {
        const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
        const source = "owm-nearby";
        if (!map?.getSource(source)) return;
        return ["N1", "N2"].filter((id) => map.getFeatureState({ source, id }).hover);
      });
    const list = page.locator(".category .list-item");
    await list.first().hover();
    await expect.poll(highlighted).toEqual(["N1"]);
    await list.last().hover();
    await expect.poll(highlighted).toEqual(["N2"]);
    await page.mouse.move(0, 0);
    await expect.poll(highlighted).toEqual([]);
  }
});

test("natural-language search: modifiers become filters, words OSM can't answer a note", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto("/#map=15/50.9413/6.9583");
  const search = page.getByRole("combobox", { name: "Search places and addresses" });
  await search.fill("günstiges Café mit Terrasse jetzt geöffnet");
  const option = page.getByRole("option").first();
  await expect(option).toContainText("Cafés");
  await expect(option).toContainText("Outdoor seating");
  await expect(option).toContainText("Open now");
  await option.click();
  await expect(page.getByRole("button", { name: "Open now", pressed: true })).toBeVisible();
  const terrace = page.getByRole("button", { name: "Outdoor seating", pressed: true });
  await expect(terrace).toBeVisible();
  await expect(page.locator(".intent-note")).toContainText("Prices aren't in OpenStreetMap");
  // The pizza test clicks as results arrive. Here, switch the filter off after the search,
  // even when no cafés are open.
  await expect(page.locator(".category").getByText("Searching…", { exact: true })).toBeHidden({
    timeout: 20_000,
  });
  await terrace.click();
  await expect(page.getByRole("button", { name: "Outdoor seating", pressed: false })).toBeVisible();
});

test("natural-language search: a name with a category word stays a name search", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto("/#map=15/50.9413/6.9583");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Pizza Hut");
  await expect(page.getByRole("option").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("option", { name: /Nearby/ })).toHaveCount(0);
});

test("route: send to phone (QR), GPX export and print", { tag: "@desktop" }, async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed++;
    };
  });
  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "Send to phone" }).click();
  const dialog = page.getByRole("dialog", { name: "Send to phone" });
  await expect(dialog.getByRole("img", { name: "QR code with the link" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "GPX file" }).click();
  const file = await downloadPromise;
  expect(file.suggestedFilename()).toMatch(/^openwebmap-route-.*\.gpx$/);

  // the picture needs the map (under load the route can be there before the map style)
  await page.waitForFunction(() =>
    (window as unknown as { __owmMap?: { loaded: () => boolean } }).__owmMap?.loaded(),
  );
  await page.getByRole("button", { name: "Print" }).click();
  // Taking the map picture can outlast expect.poll's 5 s under load. Wait in the page
  // for the print call within the test's timeout, as for the map above.
  await page.waitForFunction(() => (window as unknown as { printed: number }).printed === 1);
  // the printout has a picture of the map and the turn list, no map controls
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("img.print-map")).toBeVisible();
  await expect(page.locator(".map-controls")).toBeHidden();
  await expect(page.locator(".maneuvers")).toBeVisible();
  if (process.env.OWM_SHOTS)
    await page.screenshot({ path: `${process.env.OWM_SHOTS}/print.png`, fullPage: true });
});

test("place card: send to phone fits the whole QR code on a short screen", async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 240 });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Send to phone" }).click();
  const dialog = page.getByRole("dialog", { name: "Send to phone" });
  const code = dialog.getByRole("img", { name: "QR code with the link" });
  await expect(code.locator("path")).toBeAttached();
  // A clipped SVG still counts as visible. Check before any click can scroll the dialog.
  await expect(code).toBeInViewport({ ratio: 1 });
  const box = await code.boundingBox();
  expect(box?.width).toBe(box?.height);
  const close = dialog.getByRole("button", { name: "Close" });
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.click();
  await expect(dialog).toBeHidden();
});

test("measure distance from the map menu", async ({ page, isMobile, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  test.skip(isMobile, "right-click menu; touch uses long press");
  await page.goto("/#map=14/50.9413/6.9583");
  await page.waitForFunction(() =>
    (window as unknown as { __owmMap?: { loaded: () => boolean } }).__owmMap?.loaded(),
  );
  const canvas = page.locator(".maplibregl-canvas");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no map");
  const y = box.y + box.height / 2;
  await page.mouse.click(box.x + box.width / 2, y, { button: "right" });
  await page.getByRole("button", { name: "Measure distance" }).click();
  await page.mouse.move(box.x + box.width / 2 + 200, y);
  await expect(canvas).toHaveCSS("cursor", "crosshair");
  await page.mouse.click(box.x + box.width / 2 + 200, y);
  const bar = page.getByRole("status", { name: "Measure distance" });
  // 200 px at zoom 14 (512 px tiles) around 51° N ≈ 600 m
  await expect(bar.locator(".measure-total")).toHaveText(/^[5-7]\d0 m$/);
  await bar.getByRole("button", { name: "Undo" }).click();
  await expect(bar.locator(".measure-total")).toHaveText("0 m");
  await bar.getByRole("button", { name: "Done" }).click();
  await expect(bar).toBeHidden();
});

test("bike route shows way types and surface with shares", async ({ page }) => {
  await page.goto("/?dir=6.0839,50.7753;6.2417,50.5556&names=Aachen|Monschau&mode=bicycle");
  const ways = page.locator("figure.breakdown").filter({ hasText: "Way types" });
  await expect(ways).toBeVisible({ timeout: 20_000 });
  await expect(ways.locator(".breakdown-legend li").first()).toContainText("%");
  await expect(page.locator("figure.breakdown").filter({ hasText: "Surface" })).toContainText(
    "Paved",
  );
});

test("a hike takes mountain paths up to its SAC limit and shows its hardest path", async ({
  page,
}) => {
  // Hammersbach → Zugspitzplatt: mountain paths up to T3 (Reintal)
  await page.goto("/?dir=11.0447,47.4577;10.9853,47.4211&mode=pedestrian&walk=hike&sac=4");
  const hardest = page.locator(".route-difficulty");
  await expect(hardest).toContainText(/Hardest path: T[2-4]/, { timeout: 30_000 });
  await expect(
    page.locator("figure.breakdown").filter({ hasText: "Difficulty (SAC scale)" }),
  ).toContainText("T2 mountain hiking");
  // T4 gets there
  await expect(page.locator(".route-ends-short")).toHaveCount(0);
  await page
    .locator(".route-toolbar")
    .getByRole("button", { name: /^Options/ })
    .click();
  await expect(page.getByLabel("Hardest paths")).toHaveValue("4");
});

test("a hike whose limit stops it short of the destination says so", { tag: "@desktop" }, async ({
  page,
}) => {
  // at T1 the paths end ~2 km below the Zugspitzplatt: Valhalla "arrives" there
  await page.goto("/?dir=11.0447,47.4577;10.9853,47.4211&mode=pedestrian&walk=hike&sac=1");
  await expect(page.locator(".route-ends-short")).toContainText(
    "may be harder than your hiking limit allows",
    { timeout: 30_000 },
  );
});

test("a hike that turns round below its summit stop says so", { tag: "@desktop" }, async ({
  page,
}) => {
  // there and back: the destination is reached, but the summit (stop 1) is 2 km away
  await page.goto(
    "/?dir=11.0447,47.4577;10.9853,47.4211;11.0447,47.4577&mode=pedestrian&walk=hike&sac=1",
  );
  await expect(page.locator(".route-ends-short")).toContainText("from stop 1", {
    timeout: 30_000,
  });
});

/** Next Saturday at 08:00 (local), inside the imported timetable's days. */
function nextSaturdayMorning(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T08:00:00`;
}

// Schierke → Brocken on foot, as an Outing from Hannover on a Saturday morning
const OUTING =
  "/?dir=10.6630,51.7656;10.6157,51.7991&names=Schierke|Brocken&mode=pedestrian" +
  `&ofrom=9.7409,52.3766&oname=Hannover&at=${nextSaturdayMorning()}`;

test("an outing by public transport plans the way there and back", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto(`${OUTING}&outing=transit`);
  const card = page.locator(".outing-card");
  await expect(card.locator(".outing-total")).toContainText("door to door", { timeout: 45_000 });
  await expect(card).toContainText("from Hannover");
  await expect(card).toContainText("4 km/h on level ground");
  const navigation = await page.locator(".route-summary-main strong").textContent();
  await expect(card).toContainText(`Navigation estimates ${navigation} for the same route`);
  await expect(card.locator(".leg-chips").first()).toBeVisible();
  await expect(card).toContainText("Last connection home leaves at");
  // the walk starts when the Approach arrives on Saturday: no "arrive" counted from now
  await expect(page.locator(".route-summary")).not.toContainText("arrive");
  expect(new URL(page.url()).searchParams.get("outing")).toBe("transit");
});

test("an outing starts from the trip tools and goes by car", async ({ page }) => {
  await page.goto(OUTING);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 25_000 });
  await page.locator(".route-toolbar").getByText("Trip tools").click();
  await page.getByRole("button", { name: "By car" }).click();
  const card = page.locator(".outing-card");
  await expect(card.locator(".outing-total")).toContainText("door to door", { timeout: 45_000 });
  await expect(card.locator(".outing-part").first()).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("outing")).toBe("car");
  // the time of an Outing is its Approach's: the clock appears for a walk
  await expect(page.locator(".route-toolbar select").first()).toHaveValue("depart");
  await card.getByRole("button", { name: "End the outing" }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).searchParams.get("outing")).toBeNull();
});

test("an outing by park and ride asks for a drive on the way there only", {
  tag: "@desktop",
}, async ({ page }) => {
  const plans: URL[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/transit/v6/plan")) plans.push(new URL(r.url()));
  });
  await page.goto(`${OUTING}&outing=transit`);
  const card = page.locator(".outing-card");
  await expect(card.locator(".outing-total")).toContainText("door to door", { timeout: 45_000 });
  const before = plans.length;
  await card.getByRole("button", { name: "Park and ride" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("outing")).toBe("parkride");
  await expect(card.locator(".outing-total, .status.error")).toBeVisible({ timeout: 45_000 });
  const drives = (u: URL) => u.searchParams.get("preTransitModes")?.includes("CAR") ?? false;
  // the way there asks for a drive, the way back (and the last connection) doesn't
  await expect.poll(() => plans.slice(before).filter(drives).length).toBe(1);
  await expect.poll(() => plans.slice(before).filter((u) => !drives(u)).length).toBe(2);
});

test("a summit's card designs a Tour to it and makes it a hike with an Outing", {
  tag: "@desktop",
}, async ({ page }) => {
  // where Tours to the Brocken start (the transit service's answer, fixed); plans are real
  await page.route("**/api/transit/v1/tour-starts?*", (route) =>
    route.fulfill({
      json: {
        stops: [
          { id: "s", name: "Schierke", lat: 51.7656, lon: 10.663, timeS: 7200 },
          { id: "t", name: "Torfhaus", lat: 51.804, lon: 10.5385, timeS: 9000 },
        ],
        carParks: [],
      },
    }),
  );
  await page.goto("/?place=10.615637,51.799125&name=Brocken&osm=n26862634&cat=natural=peak");
  await page.getByRole("button", { name: "Hike up here" }).click();
  const tour = page.getByRole("region", { name: "A hike to here" });
  const options = tour.locator(".design-tour-option");
  await expect(options.first()).toBeVisible({ timeout: 60_000 });
  await expect(options.first()).toContainText("door to door");
  const name = (await options.first().locator("strong").textContent()) ?? "";
  await options.first().click();
  await expect.poll(() => new URL(page.url()).searchParams.get("outing")).toBe("transit");
  const url = new URL(page.url());
  expect(url.searchParams.get("mode")).toBe("pedestrian");
  expect(url.searchParams.get("walk")).toBe("hike");
  // start → summit → end
  expect(url.searchParams.get("dir")?.split(";")).toHaveLength(3);
  expect(url.searchParams.get("names")?.split("|")[1]).toBe("Brocken");
  expect(name).toMatch(/Schierke|Torfhaus/);
});

test("hikes by train and bus: a Stage of a waymarked route becomes a hike with an Outing", {
  tag: "@desktop",
}, async ({ page }) => {
  // the Stages the transit service found (fixed: a real answer for Bonn); plans are real
  const stage = {
    route: {
      id: "r11173945",
      name: "Rheinsteig Etappe 01 [Bonn - Königswinter]",
      ref: "R",
      network: "rwn",
    },
    from: {
      stopId: "de_de:05314:61101",
      name: "Bonn Hbf",
      lat: 50.73200800000001,
      lon: 7.097135999999999,
      travelS: 46,
    },
    to: {
      stopId: "de_de:05382:56510:2:81",
      name: "Königswinter Oberdollendorf Nord",
      lat: 50.700821,
      lon: 7.1838630000000006,
      travelS: 2467,
    },
    lengthM: 11886,
    ascentM: 261,
    descentM: 194,
    hikeS: 12962,
    shape:
      "mgttHoajj@|F}MXcHmB{GHaHeM`D{BlAm@`C_E}k@ZtCnIaA~YkJjJqFbK_MrR}a@hKid@rBwBjOu}@g@gCaDHXeB{@gDg@hBoEaCmY}]mF}JeDbDyDOcBmIdA_GxFaMgLyPvFqQtDpCpCMOuH}BgM\\eDiAiF`@oDbA]~BzDzDoObFyFfJoArDtBrNcF~G{OvCoB`BsKzFs@vEaFd@cFlEmInAaJ_AcDmBAHuBnA{CpEzAtE_ErKc^@iFoAyFtIu@rI{EfGhF~QfG",
  };
  const asked: URL[] = [];
  await page.route("**/api/transit/v1/hikes?*", (route) => {
    asked.push(new URL(route.request().url()));
    return route.fulfill({ json: { stages: [stage] } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Hikes" }).click();
  const panel = page.getByRole("region", { name: "Hikes by train and bus" });
  const option = panel.locator(".design-tour-option");
  await expect(option).toContainText("Bonn Hbf → Königswinter", { timeout: 30_000 });
  await expect(panel).toContainText("exclude the walks to and from the stops");
  // the trip there of 1–2 h by default, a Stage of 3–6 h
  expect(asked[0]?.searchParams.get("mintravel")).toBe("3600");
  expect(asked[0]?.searchParams.get("max")).toBe("21600");
  await panel.getByRole("button", { name: "up to 1 h" }).click();
  await expect.poll(() => asked.at(-1)?.searchParams.get("mintravel") ?? null).toBe(null);
  const traced = page.waitForRequest((r) => r.url().includes("/api/route/trace_route"));
  await option.click();
  await expect.poll(() => new URL(page.url()).searchParams.get("outing")).toBe("transit");
  const url = new URL(page.url());
  expect(url.searchParams.get("mode")).toBe("pedestrian");
  expect(url.searchParams.get("walk")).toBe("hike");
  expect(url.searchParams.get("names")).toBe("Bonn Hbf|Königswinter Oberdollendorf Nord");
  // along the route (the Stage's line as a track), with heights for its DIN time
  const body = (await traced).postDataJSON() as { shape: unknown[]; elevation_interval?: number };
  expect(body.shape.length).toBeGreaterThan(2);
  expect(body.elevation_interval).toBeGreaterThan(0);
  const summary = page.locator(".route-summary");
  await expect(summary).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(stage.route.name)).toBeVisible();
  await expect(page.getByText(/may differ from the marked trail/)).toBeVisible();
  await page.locator(".route-toolbar").getByText("Trip tools").click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText(stage.route.name)).toHaveCount(0);
});

test("hikes by train and bus: a Stage without heights shows no climb, not 0 m", async ({
  page,
}) => {
  // the transit service had no heights for the second one (no elevation data there): no
  // ascentM/descentM, its time the one on the flat
  const stage = (id: string, name: string, climb: boolean) => ({
    route: { id, name, network: "rwn" },
    from: { stopId: `${id}a`, name: "Bonn Hbf", lat: 50.732, lon: 7.0971, travelS: 46 },
    to: { stopId: `${id}b`, name: "Königswinter", lat: 50.7008, lon: 7.1839, travelS: 2467 },
    lengthM: 11886,
    ...(climb ? { ascentM: 261, descentM: 194 } : {}),
    hikeS: climb ? 12962 : 10697,
    shape: "mgttHoajj@|F}MXcHmB{GHaHeM`D{BlAm@`C",
  });
  await page.route("**/api/transit/v1/hikes?*", (route) =>
    route.fulfill({
      json: { stages: [stage("r1", "Rheinsteig", true), stage("r2", "Rheinhöhenweg", false)] },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Hikes" }).click();
  const options = page
    .getByRole("region", { name: "Hikes by train and bus" })
    .locator(".design-tour-option");
  await expect(options.nth(0)).toContainText("↑ 261 m ↓ 194 m", { timeout: 30_000 });
  await expect(options.nth(1)).toContainText("At least 2 h 58 min · 12 km · climb unknown");
  await expect(options.nth(1)).not.toContainText("↑");
});

test("a wheelchair walk from a hike's link can still be switched off", async ({ page }) => {
  await page.goto("/?dir=6.9583,50.9413;6.9389,50.9366&mode=pedestrian&walk=hike&wc=1");
  await page
    .locator(".route-toolbar")
    .getByRole("button", { name: /^Options/ })
    .click();
  const wheelchair = page.getByLabel("Wheelchair-accessible route");
  await expect(wheelchair).toBeChecked();
  // (the switch goes away with it: a hike has none)
  await wheelchair.click();
  // back to the hike the link asked for
  await expect(page.getByLabel("Hardest paths")).toHaveValue("3");
});

test("car routes warn about low-emission zones (Umweltzone, ZE zones for trucks)", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto(COLOGNE_DUESSELDORF);
  const zones = page.getByRole("list", { name: "Low-emission zones" });
  await expect(zones).toContainText("Umweltzone Köln", { timeout: 20_000 });
  await expect(zones).toContainText("green sticker required");

  // Dutch zero-emission zones only concern vans and trucks
  await page.goto(
    "/?dir=4.9003,52.3791;5.1101,52.0894&names=Amsterdam%20Centraal|Utrecht%20Centraal&mode=auto",
  );
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("list", { name: "Low-emission zones" })).not.toContainText("ZE ");
  await page.locator(".options-toggle").click();
  await page.getByLabel("Vehicle").selectOption("truck");
  await expect(page.getByRole("list", { name: "Low-emission zones" })).toContainText(
    "zero-emission zone",
    { timeout: 20_000 },
  );
  // reset the remembered profile for other tests
  await page.getByLabel("Vehicle").selectOption("car");
});

test("charging stations show live availability (NL feed) in the list and on the card", async ({
  page,
}) => {
  // depends on the live NDW feed having been fetched by the places service at least once
  const probe = await page.request.get("/api/places/v1/charging?bbox=4.88,52.36,4.91,52.38");
  const { fetched } = (await probe.json()) as { fetched?: { ndw?: string } };
  test.skip(!fetched?.ndw, "places service has no NDW charging data yet (feed unreachable?)");
  await page.goto("/#map=16/52.3739/4.8951"); // Amsterdam, Dam
  await page.getByRole("button", { name: "Charging" }).first().click();
  const badge = page.locator(".category .charging-badge").first();
  await expect(badge).toHaveText(/(\d+ of \d+ free|none of \d+ free)/, { timeout: 20_000 });
  // the counts name their publisher under the list
  await expect(page.locator(".category .charging-source")).toContainText("Source: NDW (DOT-NL)");
  await page
    .locator(".category .list-item")
    .filter({ has: page.locator(".charging-badge") })
    .first()
    .click();
  const card = page.getByRole("region", { name: "Charging points" });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("kW");
  await expect(card).toContainText("NDW (DOT-NL)");
});

test("charging stations in Germany show live availability and prices (MobiData BW)", {
  tag: "@desktop",
}, async ({ page }) => {
  // depends on the places service having an OCPDB snapshot (charging.md#germany-live)
  const probe = await page.request.get("/api/places/v1/charging?bbox=13.36,52.50,13.39,52.52");
  const { fetched } = (await probe.json()) as { fetched?: { ocpdb?: string } };
  test.skip(!fetched?.ocpdb, "places service has no OCPDB charging data yet");
  await page.goto("/#map=16/52.5096/13.3760"); // Berlin, Potsdamer Platz
  await page.getByRole("button", { name: "Charging" }).first().click();
  const badge = page.locator(".category .charging-badge").first();
  await expect(badge).toHaveText(/(\d+ of \d+ free|none of \d+ free)/, { timeout: 20_000 });
  await page
    .locator(".category .list-item")
    .filter({ has: page.locator(".charging-badge") })
    .first()
    .click();
  const card = page.getByRole("region", { name: "Charging points" });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("MobiData BW (OCPDB)");
  // most German operators publish an ad-hoc price
  const price = card.locator(".charging-price");
  if (await price.count()) await expect(price).toContainText(/Without a contract/);
});

test("charging stations in Belgium show plugs and prices (Eco-Movement)", {
  tag: "@desktop",
}, async ({ page }) => {
  // depends on the places service having Eco-Movement's token and one walk of its API
  // (charging.md#belgium)
  const probe = await page.request.get(
    "/api/places/v1/charging?bbox=4.34,50.83,4.38,50.85&sources=ecomovement",
  );
  const { fetched } = (await probe.json()) as { fetched?: { ecomovement?: string } };
  test.skip(!fetched?.ecomovement, "places service has no Eco-Movement charging data");
  await page.goto("/#map=16/50.8385/4.3612"); // Brussels, Porte de Namur
  await page.getByRole("button", { name: "Charging" }).first().click();
  await expect(page.locator(".category .charging-source")).toContainText(
    "Eco-Movement (CC BY 4.0)",
    { timeout: 20_000 },
  );
  await page.locator(".category .list-item").first().click();
  // no live counts in Belgium: "Charge points", not "Charging points"
  const card = page.getByRole("region", { name: "Charge points" });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("kW");
  await expect(card).toContainText("Eco-Movement (CC BY 4.0)");
});

test("report a problem sends an OSM note through our service (intercepted)", async ({ page }) => {
  const sent: Array<{ lat: number; lon: number; text: string }> = [];
  await page.route("**/api/places/v1/notes", async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({ json: { id: 1, url: "https://www.openstreetmap.org/note/1" } });
  });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Report a problem" }).click();
  const dialog = page.getByRole("dialog", { name: "Report a problem" });
  const send = dialog.getByRole("button", { name: "Send to OpenStreetMap" });
  await expect(send).toBeDisabled();
  await dialog
    .getByLabel("What is wrong or missing here?")
    .fill("The south portal entrance is closed for works.");
  await send.click();
  await expect(dialog.getByRole("status")).toHaveText(/Thank you/);
  expect(sent[0]).toMatchObject({ lat: 50.9413, lon: 6.9583 });
  expect(sent[0]?.text).toBe("Kölner Dom: The south portal entrance is closed for works.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("a place from Overture Maps names its source and licence, and its note says it isn't in OSM", async ({
  page,
}) => {
  // as the search index has it (scripts/data/build-overture.sh): no OSM id, the source as a tag
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [7.0612, 50.8853] },
            properties: {
              osm_key: "amenity",
              osm_value: "dentist",
              type: "other",
              name: "Zahnarztpraxis Testmann",
              street: "Kaiserstraße 11",
              postcode: "51145",
              city: "Köln",
              countrycode: "DE",
              extra: { "overture:id": "08f1fa0b4a1c2d3e", "overture:source": "Foursquare" },
            },
          },
        ],
      },
    }),
  );
  const sent: Array<{ text: string }> = [];
  await page.route("**/api/places/v1/notes", async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({ json: { id: 1, url: "https://www.openstreetmap.org/note/1" } });
  });
  await page.goto("/#map=14/50.8853/7.0612");
  await page
    .getByRole("combobox", { name: "Search places and addresses" })
    .fill("Zahnarztpraxis Testmann");
  await page.getByRole("option").filter({ hasText: "Zahnarztpraxis Testmann" }).first().click();
  const card = page.getByRole("article", { name: "Zahnarztpraxis Testmann" });
  const source = card.locator(".place-source");
  await expect(source).toHaveText(
    "Not in OpenStreetMap yet. Data: Overture Maps Foundation · Foursquare (Apache-2.0)",
  );
  await expect(source.getByRole("link", { name: "Apache-2.0" })).toHaveAttribute(
    "href",
    "https://www.apache.org/licenses/LICENSE-2.0",
  );
  // nothing in OSM to edit
  await expect(card.getByRole("link", { name: "Improve this place on OpenStreetMap" })).toHaveCount(
    0,
  );
  // a reload (or the shared link) still knows where the place comes from
  await expect(page).toHaveURL(/[?&]ov=Foursquare&ovid=08f1fa0b4a1c2d3e(&|$)/);
  await page.reload();
  await expect(source).toHaveText(
    "Not in OpenStreetMap yet. Data: Overture Maps Foundation · Foursquare (Apache-2.0)",
  );
  await card.getByRole("button", { name: "Report a problem" }).click();
  const dialog = page.getByRole("dialog", { name: "Report a problem" });
  await dialog
    .getByLabel("What is wrong or missing here?")
    .fill("The practice moved away in 2025.");
  await dialog.getByRole("button", { name: "Send to OpenStreetMap" }).click();
  await expect(dialog.getByRole("status")).toHaveText(/Thank you/);
  expect(sent[0]?.text).toBe(
    "Zahnarztpraxis Testmann: The practice moved away in 2025.\n(Overture Maps place, not in OSM: 08f1fa0b4a1c2d3e)",
  );
});

test("a translated place card shows the local name below the heading", async ({ page }) => {
  await page.route("**/api/search/api?*", (route) => {
    const english = new URL(route.request().url()).searchParams.get("lang") === "en";
    return route.fulfill({
      json: {
        features: [
          {
            geometry: { coordinates: [13.3392306, 52.5084494] },
            properties: {
              osm_type: "W",
              osm_id: 9393789,
              osm_key: "tourism",
              osm_value: "zoo",
              ...(english
                ? { name: "Berlin Zoo", local_name: "Zoo Berlin" }
                : { name: "Zoo Berlin" }),
            },
          },
        ],
      },
    });
  });
  // The link keeps its title when the recipient's search already answers in German.
  for (const language of ["en", "de"]) {
    if (language === "de")
      await page.addInitScript(() => localStorage.setItem("owm:language", '"de"'));
    await page.goto("/?place=13.3392306,52.5084494&name=Berlin+Zoo&osm=w9393789");
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    const header = page.locator(".place-header");
    await expect(header.getByRole("heading", { name: "Berlin Zoo", exact: true })).toBeVisible();
    await expect(header.getByText("Zoo Berlin", { exact: true })).toBeInViewport({ ratio: 1 });
  }
});

/** A restaurant as the search service returns it, with these OSM tags. */
function restaurantFeature(id: number, extra: Record<string, string>) {
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [13.38769, 52.49349] },
        properties: {
          osm_type: "N",
          osm_id: id,
          osm_key: "amenity",
          osm_value: "restaurant",
          type: "house",
          name: "Testlokal",
          street: "Mehringdamm",
          housenumber: "36",
          postcode: "10961",
          city: "Berlin",
          countrycode: "DE",
          extra,
        },
      },
    ],
  };
}

test("a restaurant's card links its menu and says how to reserve (OSM tags)", async ({ page }) => {
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: restaurantFeature(900001, {
        "website:menu": "https://testlokal.example/speisekarte.pdf",
        reservation: "recommended",
        delivery: "Mo-Su 17:00-22:00",
        outdoor_seating: "sidewalk",
      }),
    }),
  );
  await page.goto("/?place=13.38769,52.49349&name=Testlokal&osm=n900001");
  const card = page.locator(".place-card");
  await expect(card.getByRole("link", { name: "Menu", exact: true })).toHaveAttribute(
    "href",
    "https://testlokal.example/speisekarte.pdf",
  );
  const features = card.getByRole("list", { name: "Features" });
  await expect(features).toContainText("Reservation recommended");
  await expect(features).toContainText("Delivery");
  await expect(features).toContainText("Outdoor seating");
  await expect(card.getByRole("button", { name: "Add the menu" })).toHaveCount(0);
});

function airportFeatures(
  places: Array<{
    id: number;
    name: string;
    at: readonly [number, number];
    value: string;
    extra?: object;
  }>,
) {
  return {
    type: "FeatureCollection",
    features: places.map((p) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: p.at },
      properties: {
        osm_type: "W",
        osm_id: p.id,
        osm_key: p.value === "city" ? "place" : "aeroway",
        osm_value: p.value,
        type: p.value === "city" ? "city" : "house",
        name: p.name,
        city: "Frankfurt am Main",
        countrycode: "DE",
        ...(p.value === "aerodrome" ? { extent: [8.4878, 50.0531, 8.6018, 49.9957] } : {}),
        extra: p.extra ?? {},
      },
    })),
  };
}

const FRA = {
  id: 910001,
  name: "Frankfurt Airport",
  at: [8.5552, 50.0244] as [number, number],
  value: "aerodrome",
  extra: { iata: "FRA", icao: "EDDF" },
};

test("an airport is found by its code and lists its terminals (intercepted)", async ({ page }) => {
  await page.route("**/api/search/brand?*", (route) => route.fulfill({ json: { features: [] } }));
  await page.route("**/api/search/api?*", (route) => {
    const aerodromes = new URL(route.request().url()).searchParams.get("osm_tag");
    const city = {
      id: 910002,
      name: "Frankfurt am Main",
      at: [8.68, 50.11] as const,
      value: "city",
    };
    return route.fulfill({ json: airportFeatures(aerodromes ? [FRA] : [city]) });
  });
  await page.route("**/api/search/reverse?*", (route) => {
    const tag = new URL(route.request().url()).searchParams.get("osm_tag");
    if (tag !== "aeroway:terminal") return route.fulfill({ json: airportFeatures([]) });
    return route.fulfill({
      json: airportFeatures([
        { id: 910011, name: "AIRail Terminal", at: [8.5677, 50.0471], value: "terminal" },
        // airside: no button
        { id: 910015, name: "Flugsteig A", at: [8.5677, 50.0471], value: "terminal" },
        { id: 910012, name: "Terminal 2", at: [8.5865, 50.0517], value: "terminal" },
        { id: 910013, name: "Terminal 1", at: [8.5733, 50.0506], value: "terminal" },
        // another airfield's, outside the airport
        { id: 910014, name: "Terminal Egelsbach", at: [8.64, 49.96], value: "terminal" },
      ]),
    });
  });
  await page.clock.install({ time: new Date("2026-03-10T12:00:00Z") });
  await page.goto("/");
  // Hold the 1.2 s deadline for optional results while Playwright delivers the airport.
  await page.clock.pauseAt(new Date("2026-03-10T12:02:00Z"));
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("FRA");
  const options = page.getByRole("option");
  await expect(options.first()).toContainText("Frankfurt Airport");
  await expect(options.nth(1)).toContainText("Frankfurt am Main");
  await page.clock.resume();
  await options.first().click();
  const card = page.locator(".place-card");
  await expect(card.getByRole("heading", { name: "Frankfurt Airport" })).toBeVisible();
  await expect(card).toContainText("Airport · FRA");
  const terminals = card.getByRole("region", { name: "Terminals" }).getByRole("button");
  await expect(terminals).toHaveText(["Terminal 1", "Terminal 2", "AIRail Terminal"]);
  await terminals.first().click();
  await expect(
    page.locator(".place-card").getByRole("heading", { name: "Terminal 1" }),
  ).toBeVisible();
});

test("a missing menu link goes to OpenStreetMap as a note (intercepted)", async ({ page }) => {
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({ json: restaurantFeature(900002, { website: "https://testlokal.example" }) }),
  );
  const sent: Array<{ lat: number; lon: number; text: string }> = [];
  await page.route("**/api/places/v1/notes", async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({ json: { id: 2, url: "https://www.openstreetmap.org/note/2" } });
  });
  await page.goto("/?place=13.38769,52.49349&name=Testlokal&osm=n900002");
  await page.locator(".place-card").getByRole("button", { name: "Add the menu" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a link to the menu" });
  const send = dialog.getByRole("button", { name: "Send to OpenStreetMap" });
  const field = dialog.getByLabel("Link to the menu");
  await field.fill("speisekarte");
  await expect(send).toBeDisabled();
  await expect(dialog).toContainText("Please enter a web address");
  await field.fill("testlokal.example/karte");
  await send.click();
  await expect(dialog.getByRole("status")).toHaveText(/Thank you/);
  expect(sent[0]).toMatchObject({ lat: 52.49349, lon: 13.38769 });
  expect(sent[0]?.text).toBe(
    "Testlokal: link to the menu: https://testlokal.example/karte\n" +
      "(website:menu=* https://www.openstreetmap.org/node/900002)",
  );
});

test("the menu note is written in the user's language (intercepted)", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("owm:language", '"de"'));
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({ json: restaurantFeature(900003, {}) }),
  );
  const sent: Array<{ text: string }> = [];
  await page.route("**/api/places/v1/notes", async (route) => {
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({ json: { id: 3, url: "https://www.openstreetmap.org/note/3" } });
  });
  await page.goto("/?place=13.38769,52.49349&name=Testlokal&osm=n900003");
  await page.locator(".place-card").getByRole("button", { name: "Speisekarte ergänzen" }).click();
  const dialog = page.getByRole("dialog", { name: "Link zur Speisekarte ergänzen" });
  await dialog.getByLabel("Link zur Speisekarte").fill("https://testlokal.example/karte");
  await dialog.getByRole("button", { name: "An OpenStreetMap senden" }).click();
  await expect(dialog.getByRole("status")).toBeVisible();
  expect(sent[0]?.text).toBe(
    "Testlokal: Link zur Speisekarte: https://testlokal.example/karte\n" +
      "(website:menu=* https://www.openstreetmap.org/node/900003)",
  );
});

test("weather warnings show on place cards and along routes (injected DWD warning)", async ({
  page,
}) => {
  const queries: string[] = [];
  await page.route("**/api/places/v1/warnings?*", async (route) => {
    queries.push(new URL(route.request().url()).searchParams.get("points") ?? "");
    await route.fulfill({
      json: {
        warnings: [
          {
            id: "w1",
            group: "SLIPPERINESS",
            severity: "severe",
            headline: "Amtliche UNWETTERWARNUNG vor GLATTEIS",
            expires: "2099-01-01T08:00:00Z",
            source: "dwd",
          },
        ],
      },
    });
  });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const card = page.getByRole("region", { name: "Weather warnings" });
  await expect(card).toContainText("Severe weather warning: icy roads");
  await expect(card).toContainText("until");

  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.getByRole("region", { name: "Weather warnings" })).toContainText("icy roads", {
    timeout: 20_000,
  });
  // the route is sent as up to 60 samples, not the full shape
  expect(Math.max(...queries.map((q) => q.split(";").length))).toBeLessThanOrEqual(60);
});

test("a car trip planned ahead uses that time and lists the roadworks scheduled then", async ({
  page,
}) => {
  const bodies = routeBodies(page);
  const isPlannedCar = (body: Record<string, unknown>) =>
    body.costing === "auto" && (body.date_time as { type?: number } | undefined)?.type === 1;
  const firstRoute = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/route/route") &&
      isPlannedCar(JSON.parse(r.request().postData() ?? "{}")) &&
      JSON.parse(r.request().postData() ?? "{}").alternates === 2,
  );
  // the schedule along the route (`/events/along?line=…&at=…`)
  await page.route("**/api/traffic/v1/events/along?*", async (route) => {
    if (!new URL(route.request().url()).searchParams.has("at")) return route.continue();
    // a site on the route itself: the first point of the shape Valhalla returned
    const data = (await (await firstRoute).json()) as { trip: { legs: Array<{ shape: string }> } };
    const coordinates = decodePolyline(data.trip.legs[0]?.shape ?? "", 6)[0] ?? [0, 0];
    await route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "planned-1",
            geometry: { type: "Point", coordinates },
            properties: {
              id: "planned-1",
              source: "autobahn",
              kind: "closure",
              title: "Planned test closure",
              description: [],
              active: false,
              blocking: false,
              routable: true,
              startsAt: "2026-12-01T06:00:00.000Z",
              endsAt: "2026-12-01T12:00:00.000Z",
              updatedAt: "2026-11-21T06:00:00.000Z",
            },
          },
        ],
      },
    });
  });
  await page.goto(`${COLOGNE_DUESSELDORF}&at=2026-12-01T07:00:00.000Z`);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  const body = bodies.find(isPlannedCar) as {
    date_time: unknown;
    costing_options: { auto: { speed_types: string[] } };
  };
  expect(body.date_time).toEqual({ type: 1, value: "2026-12-01T08:00" });
  expect(body.costing_options.auto.speed_types).not.toContain("current");
  await expect(page.locator(".planned-works")).toContainText("1 roadworks site or closure");
  await page.locator(".planned-works summary").click();
  await expect(page.locator(".planned-works")).toContainText("Planned test closure");
});

test("street photos: opens the nearest picture and steps through the sequence", async ({
  page,
}) => {
  const ref = (id: string) => ({ collection: "c0000000-0000-4000-8000-000000000000", id });
  const first = ref("a0000000-0000-4000-8000-000000000001");
  const second = ref("a0000000-0000-4000-8000-000000000002");
  const picture = (r: typeof first, extra: object) => ({
    ...r,
    lngLat: [6.9583, 50.9413],
    url: "/icon.svg",
    panorama: false,
    takenAt: "2025-06-01T10:00:00Z",
    author: "Test Author",
    license: "CC BY-SA 4.0",
    source: "Panoramax",
    sourceUrl: "https://example.org/pic",
    ...extra,
  });
  await page.route("**/api/places/v1/street?*", (route) =>
    route.fulfill({ json: { picture: picture(first, { next: second }) } }),
  );
  await page.route(`**/api/places/v1/street/${second.collection}/${second.id}`, (route) =>
    route.fulfill({ json: { picture: picture(second, { prev: first, author: "Second Author" }) } }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Street photos" }).click();
  const dialog = page.getByRole("dialog", { name: "Street photos" });
  await expect(dialog.getByRole("img", { name: "Street view: Kölner Dom" })).toBeVisible();
  await expect(dialog).toContainText("© Test Author · CC BY-SA 4.0 · Panoramax");
  // the licence links to its text (CC BY-SA asks for it), the rest to the picture's page
  await expect(dialog.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  await expect(dialog.getByRole("link", { name: "Panoramax" })).toHaveAttribute(
    "href",
    "https://example.org/pic",
  );
  await expect(dialog.getByRole("button", { name: "Previous photo" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Next photo" }).click();
  await expect(dialog).toContainText("Second Author");
  await expect(dialog.getByRole("button", { name: "Next photo" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

/** A 2:1 picture (any image does for the sphere). */
const PANO_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGM4IQcEJwAHIwIJ5FiIOQAAAABJRU5ErkJggg==",
  "base64",
);

test("street photos: a 360° picture on a sphere, walking, dates and the heading on the map", async ({
  page,
}) => {
  const C = "c0000000-0000-4000-8000-000000000000";
  const pos = (northM: number): [number, number] => [6.9583, 50.9413 + northM / 111_320];
  const ref = (id: string, northM: number, takenAt?: string) => ({
    collection: C,
    id: `a0000000-0000-4000-8000-00000000000${id}`,
    lngLat: pos(northM),
    ...(takenAt ? { takenAt } : {}),
  });
  const here = ref("1", 0);
  const north = ref("2", 6);
  const older = ref("3", 1, "2023-04-01T10:00:00Z");
  const pano = (r: typeof here, extra: object) => ({
    ...r,
    url: "/test-pano.png",
    panorama: true,
    azimuth: 0,
    takenAt: "2025-06-01T10:00:00Z",
    license: "CC BY-SA 4.0",
    source: "Panoramax",
    sourceUrl: "https://example.org/pic",
    ...extra,
  });
  await page.route("**/test-pano*.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PANO_PNG }),
  );
  const first = { picture: pano(here, { next: north, related: [older] }) };
  await page.route("**/api/places/v1/street?*", (route) => route.fulfill({ json: first }));
  await page.route(`**/api/places/v1/street/${C}/${here.id}`, (route) =>
    route.fulfill({ json: first }),
  );
  let lookups = 0;
  await page.route(`**/api/places/v1/street/${C}/${north.id}`, (route) => {
    lookups += 1;
    return route.fulfill({
      json: {
        picture: pano(north, { prev: here, url: "/test-pano-north.png", author: "North" }),
      },
    });
  });
  // the picture ahead: looked up and loaded while one still looks at the first
  const ahead = page.waitForRequest("**/test-pano-north.png");
  await page.route(`**/api/places/v1/street/${C}/${older.id}`, (route) =>
    route.fulfill({ json: { picture: pano(older, { takenAt: older.takenAt }) } }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Street photos" }).click();
  const dialog = page.getByRole("dialog", { name: "Street photos" });
  // WebGL sphere (not the flat fallback), turned with the keys
  const sphere = dialog.locator("canvas.street-sphere");
  await expect(sphere).toBeVisible();
  await expect(sphere).toHaveAttribute("aria-label", "Street view: Kölner Dom");
  await expect(dialog).toContainText("arrows on the ground to walk");
  // the map isn't covered: the viewer isn't modal, and marks where one stands
  if (await devMapLoaded(page)) await expect(page.locator(".street-marker")).toHaveCount(1);
  // the same spot on another date
  const date = dialog.getByRole("combobox", { name: "Date of the photo" });
  await expect(date.locator("option")).toHaveText(["Jun 2025", "Apr 2023"]);
  // one arrow per way: north along the sequence (the older picture is the same spot)
  const arrow = dialog.getByRole("button", { name: "Walk north, 6 m" });
  await expect(dialog.locator(".street-arrow")).toHaveCount(1);
  await ahead;
  await expect(dialog).not.toContainText("© North");
  await arrow.click();
  await expect(dialog.getByRole("button", { name: "Walk south, 6 m" })).toBeVisible();
  await expect(dialog).toContainText("© North · CC BY-SA 4.0");
  expect(lookups).toBe(1);
  // ↓ walks back, the way one came
  await sphere.focus();
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("button", { name: "Walk north, 6 m" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("street photos: looking across the street, the next picture along it is fetched ahead", async ({
  page,
}) => {
  const C = "c0000000-0000-4000-8000-000000000000";
  // a street eastwards, 10 m south of the place: one looks north, the arrows are at the side
  const ref = (n: number) => ({
    collection: C,
    id: `a0000000-0000-4000-8000-00000000000${n}`,
    lngLat: [6.9583 + (n * 6) / 70_150, 50.9413 - 10 / 111_320],
  });
  const answer = (n: number) => ({
    picture: {
      ...ref(n),
      url: `/test-pano-${n}.png`,
      panorama: true,
      azimuth: 0,
      license: "CC BY-SA 4.0",
      source: "Panoramax",
      sourceUrl: "https://example.org/pic",
      next: ref(n + 1),
    },
  });
  await page.route("**/test-pano-*.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PANO_PNG }),
  );
  await page.route("**/api/places/v1/street?*", (route) => route.fulfill({ json: answer(0) }));
  await page.route(`**/api/places/v1/street/${C}/*`, (route) =>
    route.fulfill({ json: answer(Number(route.request().url().at(-1))) }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Street photos" }).click();
  const ahead = page.waitForRequest("**/test-pano-2.png");
  await page.getByRole("button", { name: "Walk east, 6 m" }).click();
  await ahead;
});

test("street photos: a Commons 360° picture, credited, without a heading", async ({ page }) => {
  await page.route("**/test-pano.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PANO_PNG }),
  );
  const picture = {
    collection: "commons",
    id: "203922931",
    lngLat: [6.9583, 50.9413],
    url: "/test-pano.png",
    panorama: true,
    takenAt: "2022-05-12T00:00:00.000Z",
    author: "eserte",
    license: "CC BY-SA 4.0",
    source: "Wikimedia Commons",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Example.jpg",
  };
  await page.route("**/api/places/v1/street?*", (route) => route.fulfill({ json: { picture } }));
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Street photos" }).click();
  const dialog = page.getByRole("dialog", { name: "Street photos" });
  await expect(dialog.locator("canvas.street-sphere")).toBeVisible();
  await expect(dialog).toContainText("© eserte · CC BY-SA 4.0 · Wikimedia Commons");
  await expect(dialog).toContainText("360° photo, drag to look around");
  await expect(dialog.locator(".street-arrow")).toHaveCount(0);
  // Commons knows no camera heading: a dot on the map, no view cone
  if (await devMapLoaded(page))
    await expect(page.locator(".street-marker.no-heading")).toHaveCount(1);
});

test("street photos: says so when there are none", async ({ page }) => {
  await page.route("**/api/places/v1/street?*", (route) =>
    route.fulfill({ json: { picture: null } }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Street photos" }).click();
  await expect(page.getByRole("dialog", { name: "Street photos" })).toContainText(
    "No street photos near this place yet.",
  );
});

test("street photos: a sharp tile the server is too busy for is asked for again, the next picture isn't fetched ahead", {
  tag: "@sharp",
}, async ({ page }) => {
  const asked = new Map<string, number>();
  const collection = "c0000000-0000-4000-8000-000000000000";
  const next = {
    collection,
    id: "a0000000-0000-4000-8000-000000000002",
    lngLat: [6.9583, 50.94135],
  };
  const lookedUp = page.waitForResponse(`**/api/places/v1/street/${collection}/${next.id}`);
  let ahead = 0;
  await page.route("**/test-pano-next.png", (route) => {
    ahead += 1;
    return route.fulfill({ contentType: "image/png", body: PANO_PNG });
  });
  await page.route("**/test-pano.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PANO_PNG }),
  );
  // the first tile asked for is refused once, the second one doesn't exist
  await page.route("**/api/places/v1/street/*/*/tiles/**", async (route) => {
    // by then the next picture's file could be asked for
    await lookedUp;
    const url = route.request().url();
    const times = (asked.get(url) ?? 0) + 1;
    asked.set(url, times);
    const [busy, missing] = [...asked.keys()];
    if (url === busy && times === 1)
      return route.fulfill({ status: 503, headers: { "retry-after": "1" } });
    if (url === missing) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: "image/png", body: PANO_PNG });
  });
  const picture = {
    collection,
    id: "a0000000-0000-4000-8000-000000000001",
    lngLat: [6.9583, 50.9413],
    url: "/test-pano.png",
    panorama: true,
    azimuth: 0,
    tiles: { cols: 8, rows: 4 },
    source: "Panoramax",
    sourceUrl: "https://example.org/pic",
    next,
  };
  await page.route("**/api/places/v1/street?*", (route) => route.fulfill({ json: { picture } }));
  await page.route(`**/api/places/v1/street/${collection}/${next.id}`, (route) =>
    route.fulfill({
      json: { picture: { ...picture, ...next, url: "/test-pano-next.png", next: undefined } },
    }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  await page.getByRole("button", { name: "Street photos" }).click();
  await expect.poll(() => [...asked.values()][0]).toBe(2);
  // only that one, not the missing one
  expect([...asked.values()].slice(1).every((times) => times === 1)).toBe(true);
  expect(ahead).toBe(0);
});

test("trip tools: a round trip from the start", async ({ page }) => {
  await page.goto(`/?dir=6.9603,50.9375;&names=K%C3%B6ln|&mode=bicycle`);
  // the empty destination gets focus and shows its suggestions over the tools
  await expect(page.getByRole("combobox", { name: "Destination" })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByText("Trip tools").click();
  await page.getByRole("button", { name: "Plan a loop" }).click();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 25_000 });
  await expect.poll(() => new URL(page.url()).searchParams.get("dir")?.split(";").length).toBe(5);
  const dir = new URL(page.url()).searchParams.get("dir")?.split(";") ?? [];
  expect(dir[0]).toBe(dir[4]);
  await expect(page.getByRole("button", { name: "Try another" })).toBeVisible();
});

test("trip tools: a meeting point with travel times for both people", async ({ page }) => {
  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 25_000 });
  await page.getByText("Trip tools").click();
  await page.getByRole("button", { name: "Find a fair place to meet" }).click();
  const first = page.locator(".meeting-list li").first();
  await expect(first).toBeVisible({ timeout: 25_000 });
  await expect(first).toContainText("Cologne:");
  await expect(first).toContainText("Düsseldorf:");
});

test("trip tools: follows a GPX track along the roads", async ({ page }) => {
  await page.goto("/?dir=;&mode=bicycle");
  await page.getByText("Trip tools").click();
  // Both ends have more precision than the directions URL keeps on reload.
  const gpx = `<gpx><trk><trkseg>${[
    [50.93750043, 6.96030013],
    [50.9389, 6.9587],
    [50.9402, 6.9571],
    [50.94130081, 6.95830071],
  ]
    .map(([lat, lon]) => `<trkpt lat="${lat}" lon="${lon}"/>`)
    .join("")}</trkseg></trk></gpx>`;
  const traced = page.waitForResponse((r) => r.url().endsWith("/api/route/trace_route"));
  await page
    .locator('.trip-tools input[type="file"]')
    .setInputFiles({ name: "walk.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(gpx) });
  expect((await traced).status()).toBe(200);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Following your GPX track.")).toBeVisible();
  await page.reload();
  await page.getByText("Trip tools").click();
  await expect(page.getByText("Following your GPX track.")).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("Following your GPX track.")).toBeHidden();
});

test("charging list filters by plug", async ({ page }) => {
  const station = (id: number, name: string, extra: Record<string, string>) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [6.958 + id / 10_000, 50.941] },
    properties: {
      osm_type: "N",
      osm_id: id,
      osm_key: "amenity",
      osm_value: "charging_station",
      name,
      extra,
    },
  });
  await page.route("**/api/search/reverse?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [
          station(1, "Fast CCS", {
            "socket:type2_combo": "2",
            "socket:type2_combo:output": "150 kW",
          }),
          station(2, "Slow AC", { "socket:type2": "2", "socket:type2:output": "11 kW" }),
        ],
      },
    }),
  );
  await page.goto("/#map=15/50.941/6.958");
  await page.getByRole("button", { name: "Charging", exact: true }).first().click();
  await expect(page.locator(".place-list")).toContainText("Slow AC", { timeout: 15_000 });
  await page.getByRole("button", { name: "CCS", exact: true }).click();
  await expect(page.locator(".place-list")).toContainText("Fast CCS");
  await expect(page.locator(".place-list")).not.toContainText("Slow AC");
});

test("place card shows open reviews, the description and travel guide as plain text", async ({
  page,
}) => {
  await page.route("**/api/places/v1/reviews?*", (route) =>
    route.fulfill({
      json: {
        reviews: [
          {
            // Mangrove: 0 is one star, 100 five
            rating: 75,
            opinion: "<b>Lovely</b> beer",
            license: "CC BY-SA 4.0",
            url: "https://mangrove.reviews/list?signature=import-1",
            modified: true,
            nickname: "Ann",
            date: "2026-05-01T00:00:00Z",
          },
          { rating: 75, nickname: "Café", license: "CC BY 4.0" },
          { opinion: "Short queue.", license: "CC BY-SA 4.0" },
          {
            opinion: "The café has a terrace.",
            license: "CC BY 4.0",
            url: "https://mangrove.reviews/list?signature=terrace",
          },
        ],
        count: 4,
        average: 75,
        source: "Mangrove Reviews",
        license: "CC BY-SA 4.0, CC BY 4.0",
      },
    }),
  );
  await page.route("**/api/places/v1/media?*", (route) =>
    route.fulfill({
      json: {
        photos: [],
        // no English article: the German one, named as such
        description: {
          text: "Der Kölner Dom ist eine römisch-katholische Kirche.",
          source: "Wikipedia",
          url: "https://de.wikipedia.org/wiki/K%C3%B6lner_Dom",
          license: "CC BY-SA 4.0",
          lang: "de",
        },
        travel: {
          text: "Cologne is a city on the Rhine.",
          source: "Wikivoyage",
          url: "https://en.wikivoyage.org/wiki/Cologne",
          license: "CC BY-SA 4.0",
          lang: "en",
        },
      },
    }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const reviews = page.getByRole("region", { name: "Reviews" });
  await expect(reviews).toContainText("<b>Lovely</b> beer");
  await expect(reviews.getByRole("img", { name: "4 of 5 stars" })).toBeVisible();
  const first = reviews.getByRole("listitem").first();
  await expect(first).toContainText("Edited for display");
  await expect(first.getByRole("link", { name: /Mangrove Reviews/ })).toHaveAttribute(
    "href",
    "https://mangrove.reviews/list?signature=import-1",
  );
  await expect(first.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  // written in the app (signed on the device), not on Mangrove's site
  await expect(reviews.getByRole("button", { name: "Write a review" })).toBeVisible();
  await expect(page.locator(".place-travel")).toContainText("Cologne is a city on the Rhine.");
  await expect(
    page.locator(".place-travel").getByRole("link", { name: "Wikivoyage" }),
  ).toBeVisible();
  const about = page.locator(".place-description").first();
  await expect(about.getByRole("link", { name: "Wikipedia (in German)" })).toBeVisible();
  // each source with its licence, linked to the licence's text (CC BY and CC BY-SA ask for it)
  await expect(about.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  await expect(reviews.getByRole("link", { name: "CC BY 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by/4.0/",
  );
  // screen readers read it as German
  await expect(about.locator('[lang="de"]')).toHaveText(/^Der Kölner Dom/);

  // The fourth review matches, the nickname in the preview doesn't.
  const search = reviews.getByRole("searchbox", { name: "Search reviews (3)" });
  await expect(reviews).not.toContainText("terrace");
  await search.fill("cafe");
  await expect(reviews.getByRole("listitem")).toHaveCount(1);
  await expect(first).toContainText("The café has a terrace.");
  await expect(first.getByRole("link", { name: /Mangrove Reviews/ })).toHaveAttribute(
    "href",
    "https://mangrove.reviews/list?signature=terrace",
  );
  await expect(first.getByRole("link", { name: "CC BY 4.0" })).toBeVisible();
  if (process.env.OWM_SHOTS)
    await reviews.screenshot({
      path: `${process.env.OWM_SHOTS}/reviews-${test.info().project.name}.png`,
    });
  await search.fill("parking");
  await expect(reviews.getByRole("status")).toHaveText("No matching reviews.");
  await search.clear();
  await expect(reviews.getByRole("listitem")).toHaveCount(3);
  await expect(first).toContainText("<b>Lovely</b> beer");
});

test("place card asks for photos by the place's name and shows where they come from", {
  tag: "@sharp",
}, async ({ page }) => {
  // a 1×1 PNG in both sizes, so the test needs no image service (not as data: URLs, which
  // Chromium's srcset choice treats as already loaded)
  await page.route("**/test-photo/*", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  let asked: URL | undefined;
  await page.route("**/api/places/v1/media?*", (route) => {
    asked = new URL(route.request().url());
    return route.fulfill({
      json: {
        photos: [
          {
            kind: "photo",
            via: "nearby",
            source: "Wikimedia Commons",
            sourceUrl: "https://commons.wikimedia.org/wiki/File:Dom.jpg",
            author: "A. Author",
            license: "CC BY-SA 4.0",
            url: "/test-photo/full.png",
            smallUrl: "/test-photo/small.png",
            width: 1,
            height: 1,
          },
        ],
      },
    });
  });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const credit = page.locator(".photo-attribution");
  await expect(credit).toContainText("A. Author · CC BY-SA 4.0 · Wikimedia Commons");
  // found by its title near the place, not linked to it: the card says so
  await expect(credit).toContainText("Taken nearby · ");
  // the photo's page and its licence, each a link
  await expect(credit.getByRole("link", { name: "Wikimedia Commons" })).toHaveAttribute(
    "href",
    "https://commons.wikimedia.org/wiki/File:Dom.jpg",
  );
  await expect(credit.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
    "href",
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  expect(asked?.searchParams.get("name")).toBe("Kölner Dom");
  // the size the service fetches ahead is the one the card shows: the small one in the
  // desktop panel, the full one across a phone's screen (2.6 device pixels per pixel)
  const hero = asked?.searchParams.get("hero");
  expect(hero).toBe(test.info().project.name === "mobile" ? "full" : "small");
  await expect
    .poll(() => page.locator(".photo-hero img").evaluate((img: HTMLImageElement) => img.currentSrc))
    .toMatch(new RegExp(`/test-photo/${hero}\\.png$`));
});

test("the gallery grows without replacing a first photo that fell back to full size", async ({
  page,
}) => {
  const first = {
    kind: "photo",
    source: "Wikimedia Commons",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Dom.jpg",
    author: "A. Author",
    license: "CC BY-SA 4.0",
    url: "/icon-512.png",
    smallUrl: "/missing-photo.png",
  };
  await page.route("**/missing-photo.png", (route) => route.fulfill({ status: 404 }));
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/api/places/v1/media?*", async (route) => {
    if (route.request().headers().prefer === "respond-async")
      return route.fulfill({ status: 202, json: { photos: [first] } });
    await gate;
    return route.fulfill({ json: { photos: [first, { ...first, url: "/icon-192.png" }] } });
  });
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const photo = page.locator(".photo-hero img");
  await expect(page.locator(".photo-attribution")).toContainText("A. Author · CC BY-SA 4.0");
  await expect
    .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  const original = await photo.elementHandle();
  finish();
  await expect(page.locator(".photo-count")).toHaveText("1 / 2");
  expect(await original?.evaluate((img) => img.isConnected)).toBe(true);
});

test("place card asks for the pictures of all of an object's panoramax keys", async ({ page }) => {
  // Lintbos (Belgium): MapComplete put its pictures under panoramax:0 … only
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [4.3849886, 50.9479759] },
            properties: {
              osm_type: "W",
              osm_id: 5,
              osm_key: "leisure",
              osm_value: "nature_reserve",
              name: "Lintbos",
              extra: {
                "panoramax:0": "265f061a-4907-4be8-acd9-2a1ff5889869",
                "panoramax:1": "ca2da654-93cb-4a46-8649-7ef757c4656c",
              },
            },
          },
        ],
      },
    }),
  );
  const asked: URL[] = [];
  await page.route("**/api/places/v1/media?*", (route) => {
    asked.push(new URL(route.request().url()));
    return route.fulfill({ json: { photos: [] } });
  });
  await page.goto("/?place=4.384989,50.947976&name=Lintbos&osm=w5");
  await expect
    .poll(() => asked.at(-1)?.searchParams.get("panoramax"))
    .toBe("265f061a-4907-4be8-acd9-2a1ff5889869;ca2da654-93cb-4a46-8649-7ef757c4656c");
});

test("place card shows air quality from the nearest station", async ({ page }) => {
  await page.route("**/api/places/v1/air?*", (route) =>
    route.fulfill({
      json: {
        air: {
          index: 1,
          measuredAt: "2026-11-24T14:00:00.000Z",
          station: "Köln Turiner Straße",
          distanceM: 665,
          components: [{ code: "NO2", value: 21, unit: "µg/m³" }],
          source: "Umweltbundesamt",
          license: "dl-de/by-2-0",
        },
      },
    }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const air = page.locator(".air-quality");
  await expect(air).toContainText("Air quality: Good");
  await air.locator("summary").click();
  await expect(air).toContainText("NO2 21 µg/m³");
  await expect(air).toContainText("Köln Turiner Straße");
  await expect(air.getByRole("link", { name: "dl-de/by-2-0" })).toHaveAttribute(
    "href",
    "https://www.govdata.de/dl-de/by-2-0",
  );
});

/**
 * A live-location relay of the test's own, for `route()`: the stack's allows 10 new shares an
 * hour, for all the test runs on the machine together. Like the real one it hands out the
 * share, keeps the last encrypted position and forgets it on a DELETE (then 404, "ended").
 */
function fakeLiveRelay(id: string) {
  let blob: { iv?: string; data?: string } | undefined = {};
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  return async (route: Route) => {
    const method = route.request().method();
    if (method === "POST")
      return route.fulfill({ status: 201, json: { id, token: "t", expiresAt } });
    if (!blob) return route.fulfill({ status: 404, json: { error: "ended" } });
    if (method === "PUT") blob = route.request().postDataJSON();
    if (method === "DELETE") blob = undefined;
    if (method !== "GET") return route.fulfill({ status: 204 });
    return route.fulfill({ json: { expiresAt, ...blob } });
  };
}

test("live location: the link shows the sharer's position, then the end", async ({
  page,
  browser,
}) => {
  const relay = fakeLiveRelay("e2eLinkLive00001");
  await page.route("**/api/places/v1/live**", relay);
  await page.goto("/#map=12/52.52/13.405");
  // started from the settings (or directions); the home screen only shows a running share
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Start sharing" }).click();
  await expect(page.getByText(/^Last update/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Copy link" }).click();
  const link = await page.evaluate(
    () => document.querySelector<HTMLElement>(".live-share")?.dataset.url ?? "",
  );
  expect(link).toMatch(/\?live=[\w-]{16}#k=[\w-]{43}$/);

  const viewer = await browser.newPage();
  const errors: string[] = [];
  viewer.on("pageerror", (error) => errors.push(error.message));
  await viewer.route("**/api/places/v1/live**", relay);
  // what the viewer asks our APIs about the area in view: nothing, while watching (ADR 0009)
  const aboutTheArea: string[] = [];
  const areaApis = [
    "/api/traffic/v1/",
    "/api/search/reverse",
    "/api/places/v1/forecast",
    "/api/places/v1/warnings",
  ];
  viewer.on("request", (r) => {
    if (areaApis.some((p) => r.url().includes(p))) aboutTheArea.push(r.url());
  });
  try {
    await viewer.goto(link.replace(/^https?:\/\/[^/]+/, ""));
    await expect(viewer.locator(".live-banner")).toContainText("updated", { timeout: 20_000 });
    await expect(viewer.locator(".live-marker")).toBeVisible();
    // the key never stays in the address bar, nor does the sharer's position (map hash)
    expect(viewer.url()).not.toContain("k=");
    // past the map's move to the sharer and the area card's settle delay (0.7 s) after it: what
    // would be asked by then is what this checks for
    await viewer.waitForTimeout(3000);
    expect(viewer.url()).not.toContain("map=");
    expect(errors).toEqual([]); // no startup write into the disconnected map hash
    // no traffic requests around the sharer while watching (they'd tell the server where), nor
    // the area card's: the town, its weather and the traffic summary
    expect(aboutTheArea).toEqual([]);
    await expect(viewer.locator(".area-card")).toHaveCount(0);
    // the first stop doesn't reach the relay: it keeps trying until it does
    let deletes = 0;
    await page.route("**/api/places/v1/live/*", (route) => {
      if (route.request().method() === "DELETE" && deletes++ === 0) return route.abort();
      return route.fallback();
    });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByText("Stopping…")).toBeVisible();
    await expect(viewer.locator(".live-banner")).toContainText("Sharing has ended", {
      timeout: 20_000,
    });
    expect(deletes).toBeGreaterThanOrEqual(2);
    // closing the banner goes back to the viewer's own view: the area card doesn't ask about
    // the sharer's area on the way (the view it last saw was theirs)
    aboutTheArea.length = 0;
    await viewer.locator(".live-banner").getByRole("button", { name: "Close" }).click();
    await expect(viewer.locator(".live-banner")).toHaveCount(0);
    await viewer.waitForTimeout(1500); // past the card's settle delay
    const card = [
      "/api/search/reverse",
      "/api/places/v1/forecast",
      "/api/places/v1/warnings",
      "/api/traffic/v1/summary",
    ];
    expect(aboutTheArea.filter((url) => card.some((p) => url.includes(p)))).toEqual([]);
    // After leaving the shared view, moving the map updates the URL again.
    await viewer.locator(".maplibregl-canvas").press("ArrowRight");
    await expect(viewer).toHaveURL(/#map=/);
  } finally {
    await viewer.close();
  }
});

test("live location: the nearby list doesn't look around the sharer", { tag: "@desktop" }, async ({
  page,
  browser,
  devBuild,
}) => {
  const relay = fakeLiveRelay("e2eNearbyLive001");
  await page.context().route("**/api/places/v1/live**", relay);
  // the sharer in Berlin (the config's position)
  await page.goto("/#map=12/52.52/13.405");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Start sharing" }).click();
  await expect(page.getByText(/^Last update/)).toBeVisible({ timeout: 20_000 });
  const link = await page.evaluate(
    () => document.querySelector<HTMLElement>(".live-share")?.dataset.url ?? "",
  );
  const path = link.replace(/^https?:\/\/[^/]+/, "");
  /** Opens the link as a viewer, taps "Restaurants" and returns the nearby lookups' middles. */
  const watch = async (
    options: Parameters<typeof browser.newContext>[0],
    check: (viewer: Page) => Promise<void>,
  ) => {
    const context = await browser.newContext(options);
    await context.route("**/api/places/v1/live**", relay);
    const viewer = await context.newPage();
    const asked: Array<[number, number]> = [];
    viewer.on("request", (r) => {
      const url = new URL(r.url());
      if (url.pathname.endsWith("/api/search/reverse") && url.searchParams.has("osm_tag")) {
        asked.push([Number(url.searchParams.get("lon")), Number(url.searchParams.get("lat"))]);
      }
    });
    try {
      await viewer.goto(path);
      const marker = viewer.locator(".live-marker");
      await expect(marker).toBeVisible({ timeout: 20_000 });
      if (devBuild) {
        // the map at the sharer (zoomed in to the street), as the list opens
        await expect
          .poll(() =>
            viewer.evaluate(() => {
              const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
              const c = map?.getCenter();
              return map && c && map.getZoom() >= 14.9
                ? Math.hypot(c.lng - 13.405, c.lat - 52.52)
                : 99;
            }),
          )
          .toBeLessThan(0.01);
      } else {
        // Berlin can already be in view at startup. Wait for street scale before opening the list.
        await expect(viewer.locator(".maplibregl-ctrl-scale")).toHaveText("100 m");
        await expect(marker).toBeInViewport({ ratio: 1 });
      }
      await viewer.getByRole("button", { name: "Restaurants" }).click();
      await check(viewer);
      return asked;
    } finally {
      await context.close();
    }
  };
  try {
    // no position of the viewer's own: no list (the map's middle is the sharer's position)
    const blind = await watch({ permissions: [] }, async (viewer) => {
      // (shown once the list has found no position: it asks nothing after)
      await expect(viewer.getByText("Your location isn't available")).toBeVisible();
    });
    expect(blind).toEqual([]);
    // a viewer in Cologne: around them, not around the sharer
    const own = await watch(
      { permissions: ["geolocation"], geolocation: { latitude: 50.9413, longitude: 6.9583 } },
      async (viewer) => {
        await expect(viewer.locator(".category .list-item").first()).toBeVisible({
          timeout: 15_000,
        });
      },
    );
    expect(own.length).toBeGreaterThan(0);
    for (const [lon, lat] of own) {
      expect(lon).toBeCloseTo(6.9583, 3);
      expect(lat).toBeCloseTo(50.9413, 3);
    }
  } finally {
    await page.getByRole("button", { name: "Stop", exact: true }).click();
  }
});

test("live location: the aerial photos of the sharer's area name their publisher", async ({
  page,
  browser,
}) => {
  // a relay of the test's own (see the nearby list's test above)
  let blob: { iv?: string; data?: string } = {};
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  const relay = async (route: Route) => {
    const method = route.request().method();
    if (method === "POST") {
      return route.fulfill({
        status: 201,
        json: { id: "e2eImageryLive01", token: "t", expiresAt },
      });
    }
    if (method === "PUT") blob = route.request().postDataJSON();
    if (method !== "GET") return route.fulfill({ status: 204 });
    return route.fulfill({ json: { expiresAt, ...blob } });
  };
  await page.context().route("**/api/places/v1/live**", relay);
  // the sharer in Berlin (the config's position)
  await page.goto("/#map=12/52.52/13.405");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Start sharing" }).click();
  await expect(page.getByText(/^Last update/)).toBeVisible({ timeout: 20_000 });
  const link = await page.evaluate(
    () => document.querySelector<HTMLElement>(".live-share")?.dataset.url ?? "",
  );
  // a viewer whose map shows aerial photos, opening the link in a fresh tab
  const context = await browser.newContext();
  await context.route("**/api/places/v1/live**", relay);
  await context.addInitScript(() =>
    localStorage.setItem("owm:map-layers", JSON.stringify({ base: "satellite" })),
  );
  const viewer = await context.newPage();
  try {
    await viewer.goto(link.replace(/^https?:\/\/[^/]+/, ""));
    await expect(viewer.locator(".live-marker")).toBeVisible({ timeout: 20_000 });
    // the licences want the publisher on the map, not only the generic line in the credits
    const credit = viewer.locator(".imagery-credit");
    await expect(credit).toContainText("Geoportal Berlin", { timeout: 10_000 });
    await expect(credit.getByRole("link", { name: "dl-de/zero-2-0" })).toHaveAttribute(
      "href",
      "https://www.govdata.de/dl-de/zero-2-0",
    );
  } finally {
    await context.close();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
  }
});

test("saved places move to another device with a link", async ({ page, browser }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "owm:saved",
      JSON.stringify([{ id: "n1", name: "Kölner Dom", lngLat: [6.958, 50.941] }]),
    ),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Send to another device" }).click();
  await expect(page.getByRole("dialog", { name: "Send to phone" })).toBeVisible();
  const link = await page.evaluate(
    () => document.querySelector<HTMLElement>(".qr-dialog")?.dataset.url ?? "",
  );
  expect(link).toContain("#import=");

  const other = await browser.newPage();
  try {
    await other.goto(link.replace(/^https?:\/\/[^/]+/, ""));
    const ask = other.getByRole("dialog", { name: "Places from another device" });
    await expect(ask).toContainText("Add 1 place to your saved places");
    await ask.getByRole("button", { name: "Add" }).click();
    await expect
      .poll(() => other.evaluate(() => localStorage.getItem("owm:saved") ?? ""))
      .toContain("Kölner Dom");
    expect(other.url()).not.toContain("import=");
  } finally {
    await other.close();
  }
});

test("a transfer link shared to the installed app opens as that link", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "owm:saved",
      JSON.stringify([{ id: "n1", name: "Kölner Dom", lngLat: [6.958, 50.941] }]),
    ),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Send to another device" }).click();
  await expect(page.getByRole("dialog", { name: "Send to phone" })).toBeVisible();
  const link = await page.evaluate(
    () => document.querySelector<HTMLElement>(".qr-dialog")?.dataset.url ?? "",
  );
  expect(link).toContain("#import=");
  // the share target's text, moved into the fragment by the service worker
  await page.goto("about:blank");
  await page.goto(`/#share_text=${encodeURIComponent(`My places: ${link}`)}`);
  const ask = page.getByRole("dialog", { name: "Places from another device" });
  // the app reloads with the link: a load of the dev build the fixture's goto doesn't wait for
  await expect(ask).toContainText("Add 1 place to your saved places", { timeout: 20_000 });
  await expect(page.locator(".search-bar input")).toHaveValue("");
  expect(page.url()).not.toContain("share_");
});

test("a transfer link into a full list says what doesn't fit", async ({ page, browser }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "owm:saved",
      JSON.stringify([
        { id: "n1", name: "Kölner Dom", lngLat: [6.958, 50.941] },
        { id: "n2", name: "Hauptbahnhof", lngLat: [6.959, 50.943] },
      ]),
    ),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Send to another device" }).click();
  await expect(page.getByRole("dialog", { name: "Send to phone" })).toBeVisible();
  const link = await page.evaluate(
    () => document.querySelector<HTMLElement>(".qr-dialog")?.dataset.url ?? "",
  );

  const context = await browser.newContext();
  await context.addInitScript(() => {
    if (localStorage.getItem("owm:saved")) return;
    localStorage.setItem(
      "owm:saved",
      JSON.stringify(
        Array.from({ length: 99 }, (_, i) => ({ id: `x${i}`, name: `P${i}`, lngLat: [6.9, 50.9] })),
      ),
    );
  });
  const other = await context.newPage();
  try {
    await other.goto(link);
    const ask = other.getByRole("dialog", { name: "Places from another device" });
    await expect(ask).toContainText("No room for 1 of them: you can save 100 places at most.");
    await ask.getByRole("button", { name: "Add" }).click();
    await expect
      .poll(() =>
        other.evaluate(() => JSON.parse(localStorage.getItem("owm:saved") ?? "[]").length),
      )
      .toBe(100);
    // full now: the place already saved is no news, the other one has no room
    await other.goto("about:blank");
    await other.goto(link);
    await expect(ask).toContainText("No room for 1 of them: you can save 100 places at most.");
    await expect(ask.getByRole("button", { name: "Add" })).toBeDisabled();
  } finally {
    await context.close();
  }
});

test("navigation from a trip planned elsewhere says it starts from the user's location", async ({
  page,
  context,
}) => {
  // planned from Cologne, the user is in Bonn
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ longitude: 7.0982, latitude: 50.7374 });
  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.locator(".start-from-here")).toHaveText(
    "Navigation starts from your location, not from Cologne.",
    { timeout: 20_000 },
  );
  // beside Start, also where the panel is short: not to be scrolled to
  await expect(page.locator(".start-from-here")).toBeInViewport();
  const bodies = routeBodies(page);
  // the route from Bonn takes a moment, long enough to read what the banner says meanwhile
  await page.route("**/api/route/route", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    return route.continue();
  });
  await page.getByRole("button", { name: "Start", exact: true }).click();
  // a few positions in Bonn (each a new one: the reroute waits for three)
  for (let i = 0; i < 6; i++) {
    await context.setGeolocation({ longitude: 7.0982 + i * 0.00001, latitude: 50.7374 });
    if (await page.locator(".nav-status").isVisible()) break;
    await page.waitForTimeout(500);
  }
  await expect(page.locator(".nav-status")).toHaveText("Route from your location…");
  await expect(page.locator(".nav-status")).toBeHidden({ timeout: 20_000 });
  const start = (bodies.at(-1)?.locations as Array<{ lon: number }> | undefined)?.[0];
  expect(start?.lon).toBeCloseTo(7.098, 2);
});

test("navigation keeps its route when a reroute fails, and retries", { tag: "@desktop" }, async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto(`${COLOGNE_DUESSELDORF.replace("?", "?simulate=offroute&")}`);
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  await expect(page.locator(".nav-instruction .nav-main")).toBeVisible({ timeout: 20_000 });
  // no connection to the router from now on
  let blocked = true;
  let attempts = 0;
  await page.route("**/api/route/route", (route) => {
    if (!blocked) return route.continue();
    attempts += 1;
    return route.abort("internetdisconnected");
  });
  await expect(page.locator(".nav-status")).toContainText("trying again", { timeout: 30_000 });
  // still something to follow
  await expect(page.locator(".nav-instruction .nav-main")).toBeVisible();
  blocked = false;
  await expect(page.locator(".nav-status")).toBeHidden({ timeout: 30_000 });
  expect(attempts).toBeGreaterThan(0);
});

test("a turn toward slash-joined destinations stays inside the banner, also right-to-left", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("owm:language", '"ar"'));
  // Valhalla joins a sign's destinations without spaces: one long "word"
  const long =
    "Turn left to take the A 100 ramp toward Magdeburg/Leipzig/Wilmersdorf/Flughafen/Schönefeld/Dreieck-Funkturm/Charlottenburg.";
  await page.route("**/api/route/route", async (route) => {
    // Mode times and the traffic comparison have no turn instructions.
    if (route.request().postDataJSON().directions_type === "none") return route.continue();
    const response = await route.fetch();
    const json = (await response.json()) as {
      trip?: { legs: Array<{ maneuvers: Array<{ instruction: string }> }> };
    };
    for (const leg of json.trip?.legs ?? []) for (const m of leg.maneuvers) m.instruction = long;
    return route.fulfill({ response, json });
  });
  await page.goto(`${COLOGNE_DUESSELDORF.replace("?", "?simulate=1&")}`);
  await page.locator(".start-button").click({ timeout: 20_000 });
  const main = page.locator(".nav-instruction .nav-main");
  await expect(main).toContainText("Charlottenburg", { timeout: 20_000 });
  const banner = await page.locator(".nav-banner").boundingBox();
  const text = await main.boundingBox();
  expect(banner && text).toBeTruthy();
  if (!banner || !text) return;
  expect(text.x).toBeGreaterThanOrEqual(banner.x);
  expect(text.x + text.width).toBeLessThanOrEqual(banner.x + banner.width);
  // nothing sticks out of the page (right-to-left, it would push the page sideways)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
});

type RotatableMap = {
  loaded: () => boolean;
  setBearing: (b: number) => void;
  getBearing: () => number;
};
const devMapLoaded = (page: Page) =>
  page
    .waitForFunction(
      () => (window as unknown as { __owmMap?: RotatableMap }).__owmMap?.loaded(),
      undefined,
      { timeout: 30_000 },
    )
    .then(() => true)
    .catch(() => false);

test("a category in a small town looks further than 1 km (Riedlingen)", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto("/#map=14/48.1554/9.4746");
  await page.getByRole("button", { name: "Supermarkets" }).first().click();
  await expect(page.locator(".result-name").first()).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => page.locator(".result-name").count()).toBeGreaterThan(10);
});

test("open now: a list of closed shops looks further for an open one (Sunday)", async ({
  page,
}) => {
  // Sunday noon in Cologne: the 20 supermarkets within 1 km are closed, the one at the station
  // (2 km away, in the 3 km answer) is open
  await page.clock.setFixedTime(new Date("2026-12-13T11:00:00Z"));
  const shop = (id: number, name: string, km: number, hours: string) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [6.958 + km / 70, 50.941] },
    properties: {
      osm_type: "N",
      osm_id: id,
      osm_key: "shop",
      osm_value: "supermarket",
      name,
      countrycode: "DE",
      extra: { opening_hours: hours },
    },
  });
  const closed = Array.from({ length: 20 }, (_, i) =>
    shop(i + 1, `Closed ${i + 1}`, 0.04 * (i + 1), "Mo-Sa 08:00-20:00"),
  );
  const radii: string[] = [];
  await page.route("**/api/search/reverse?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    // (the start screen's town lookup asks too: not a list's)
    if (!params.has("osm_tag")) return route.fallback();
    const radius = params.get("radius") ?? "";
    radii.push(radius);
    const features =
      Number(radius) >= 3
        ? [...closed, shop(99, "Station Market", 2, "Mo-Su 06:00-23:00")]
        : closed;
    return route.fulfill({ json: { type: "FeatureCollection", features } });
  });
  await page.goto("/#map=15/50.941/6.958");
  await page.getByRole("button", { name: "Supermarkets" }).first().click();
  const list = page.locator(".place-list");
  await expect(list).toContainText("Closed 1", { timeout: 15_000 });
  // 20 within 1 km: enough for the plain list
  expect(radii).toEqual(["1"]);
  await expect(list).not.toContainText("Station Market");
  await page.getByRole("button", { name: "Open now", exact: true }).click();
  await expect(list).toContainText("Station Market");
  await expect(list).not.toContainText("Closed 1");
  // (one open is fewer than the list wants: on to the cap, as without "open now")
  expect(radii).toEqual(["1", "1", "3", "8", "20"]);
});

test("nearby at Sunday 3 AM filters pins and rows, survives Back and clears", async ({
  page,
  devBuild,
}) => {
  await page.clock.setFixedTime(new Date("2026-07-04T10:00:00Z"));
  const food = (id: number, name: string, kind: string, hours?: string) => ({
    geometry: { coordinates: [11.57549 + id / 10000, 48.13715] },
    properties: {
      osm_type: "N",
      osm_id: id,
      osm_key: "amenity",
      osm_value: kind,
      name,
      extra: { opening_hours: hours },
    },
  });
  const lunch = Array.from({ length: 50 }, (_, i) =>
    food(
      i + 1,
      i === 0 ? "1 Lunch" : `Lunch ${i}`,
      "restaurant",
      i === 1 ? undefined : "11:00-14:00",
    ),
  );
  await page.route("**/api/search/reverse?*", (route) => {
    const tags = new URL(route.request().url()).searchParams.getAll("osm_tag");
    if (!tags.includes("amenity:fast_food")) return route.fallback();
    const features = tags.includes("amenity:restaurant")
      ? lunch
      : [
          food(51, "Night Kitchen", "fast_food", "Sa 18:00-04:00"),
          food(52, "Unknown", "fast_food"),
        ];
    return route.fulfill({ json: { features } });
  });
  await page.goto("/#map=16/48.13715/11.57549");
  await page.getByRole("button", { name: "Restaurants" }).first().click();
  const rows = page.locator(".category .result-name");
  await expect(rows).toHaveCount(49);
  await page.getByRole("button", { name: "Open at…" }).click();
  const dialog = page.getByRole("dialog", { name: "Opening hours" });
  await dialog.getByLabel("Day").selectOption("1");
  await dialog.getByLabel("Time").selectOption("3");
  await dialog.getByRole("button", { name: "Done" }).click();
  const active = page.getByRole("button", { name: /Open Sun.*3:00\s*AM/, pressed: true });
  await expect(active).toBeVisible();
  await expect(rows).toHaveText(["Night Kitchen"]);
  await expect(page.locator(".category .result-open")).toHaveCount(0);
  if (devBuild)
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
          const source = map?.getSource<import("maplibre-gl").GeoJSONSource>("owm-nearby");
          const data = await source?.getData();
          return data?.type === "FeatureCollection"
            ? data.features.map((f) => f.properties?.name)
            : [];
        }),
      )
      .toEqual(["Night Kitchen"]);
  await rows.click();
  await expect(page.locator(".place-card h2")).toHaveText("Night Kitchen");
  await page.locator(".search-bar").getByRole("button", { name: "Back" }).click();
  await expect(rows).toHaveText(["Night Kitchen"]);
  await active.click();
  await dialog.getByRole("button", { name: "Clear hours filter" }).click();
  await expect(rows).toHaveCount(49);
  await expect(page.getByRole("button", { name: "Open at…", pressed: false })).toBeVisible();
});

test("nearby list: chips from the results' tags, notable sights first", async ({ page }) => {
  await page.goto("/#map=17/52.4934/13.3886");
  await page.getByRole("button", { name: "Restaurants" }).first().click();
  await expect(page.locator(".category .result-name").first()).toBeVisible({ timeout: 20_000 });
  const filters = page.locator(".nearby-filters");
  await expect(filters.getByRole("button", { name: "Nearest first" })).toBeVisible();
  const all = await page.locator(".category .result-name").count();
  await filters.getByRole("button", { name: "Vegan", exact: true }).click();
  await expect.poll(() => page.locator(".category .result-name").count()).toBeLessThan(all);
  await expect(filters.getByRole("button", { name: "Vegan", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.goto("/#map=16/52.5163/13.3777");
  await page.getByRole("button", { name: "Things to do" }).first().click();
  await expect(page.locator(".category .result-name").first()).toHaveText("Brandenburg Gate", {
    timeout: 20_000,
  });
  await expect(
    page.locator(".nearby-filters").getByRole("button", { name: "Museum" }),
  ).toBeVisible();
  // the chips' row scrolls sideways, not the panel the list is in
  const sideways = await page.locator(".category").evaluate((el) => {
    let box: HTMLElement | null = el as HTMLElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const panel = box ?? document.documentElement;
    return panel.scrollWidth - panel.clientWidth;
  });
  expect(sideways).toBeLessThanOrEqual(1);
  // thumbnails need a places service with `brief=1`; where there are some, the list credits them
  if (await page.locator(".category .result-thumb").count()) {
    const credits = page.locator(".nearby-photo-credit");
    await credits.locator("summary").click();
    // each photo's page (its licence, where it is a Creative Commons one, links to its text)
    await expect(
      credits.locator('a[href^="https://commons.wikimedia.org/"]').first(),
    ).toBeVisible();
  }
});

test("'Search this area' in a place's list: a list of the area, Back and Forward keep both", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "the same state and history; the map is panned with a finger there");
  await page.goto("/#map=16/52.5163/13.3777");
  test.skip(!(await devMapLoaded(page)), "needs window.__owmMap of the dev build");
  const box = await page.locator(".maplibregl-canvas").boundingBox();
  if (!box) throw new Error("no map");
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.55);
  await expect(page.locator(".place-card")).toBeVisible();
  await page
    .getByRole("navigation", { name: /^Near / })
    .getByRole("button", { name: "Restaurants" })
    .click();
  const near = page.getByRole("heading", { name: /^Near / });
  await expect(near).toBeVisible();
  const first = page.locator(".category .result-name").first();
  await expect(first).toBeVisible({ timeout: 20_000 });
  const nearFirst = await first.textContent();
  // a pan of the user's, a few streets away (the list's own fitting of the results doesn't offer it)
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom out" }).click();
  const y = box.y + box.height * 0.5;
  await page.mouse.move(box.x + box.width * 0.85, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, y, { steps: 12 });
  await page.mouse.up();
  const zoom = () =>
    page.evaluate(() =>
      (window as unknown as { __owmMap: { getZoom(): number } }).__owmMap.getZoom(),
    );
  const chosen = await zoom();
  await page.getByRole("button", { name: "Search this area" }).click();
  const area = page.getByRole("heading", { name: "Nearby", exact: true });
  await expect(area).toBeVisible();
  // the area's own list (the place's rows went at once), and the view stays as the user put it
  await expect(page.locator(".category .result-name").first()).toBeVisible({ timeout: 20_000 });
  await expect(first).not.toHaveText(nearFirst ?? "");
  const areaFirst = await first.textContent();
  expect(await zoom()).toBeCloseTo(chosen, 5);
  await page.goBack();
  await expect(near).toBeVisible();
  await expect(first).toHaveText(nearFirst ?? "", { timeout: 20_000 });
  await page.goForward();
  await expect(area).toBeVisible();
  await expect(first).toHaveText(areaFirst ?? "", { timeout: 20_000 });
  // a chip of the area's (the first is "Nearest first"), then the app's own Back button: to the
  // place's list too (not home), its chips started over
  const chips = page.locator(".nearby-filters .chip-button");
  if ((await chips.count()) > 1) {
    await chips.nth(1).click();
    await expect(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
  }
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(near).toBeVisible();
  await expect(first).toHaveText(nearFirst ?? "", { timeout: 20_000 });
  await expect(page.locator('.nearby-filters .chip-button[aria-pressed="true"]')).toHaveCount(0);
});

// A button can be inside the viewport but lose the click to the category scroll arrow.
async function checkMapButtons(page: Page, count: number) {
  const buttons = page.locator(".map-controls > .map-button:visible");
  await expect(buttons).toHaveCount(count);
  for (const button of await buttons.all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click({ trial: true, timeout: 5000 });
  }
}

test("short windows keep the map buttons clear of the categories", async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.setViewportSize({ width: 1024, height: 300 });
  await page.goto("/");
  await checkMapButtons(page, 6);
  await page.setViewportSize({ width: 854, height: 240 });
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Air quality", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".air-legend")).toBeVisible();
  await checkMapButtons(page, 6);
  // Below the sidebar breakpoint the phone layout keeps Layers and Locate.
  await page.setViewportSize({ width: 767, height: 300 });
  await checkMapButtons(page, 2);
  await page.getByRole("button", { name: "Map layers" }).click();
  await expect(page.getByRole("dialog", { name: "Map layers" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 768, height: 240 });
  // A coarse fix adds an accuracy label beside Locate, which can cover the first column.
  await page.context().setGeolocation({ longitude: 6.99, latitude: 50.94, accuracy: 3000 });
  await page.getByRole("button", { name: "Show my location" }).click();
  await expect(page.locator(".location-accuracy")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __owmMap: RotatableMap }).__owmMap.setBearing(40);
  });
  await checkMapButtons(page, 7);
});

test("north-up guidance follows new fixes after a reload and re-centre", async ({
  page,
  context,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const choice = page.getByRole("checkbox", { name: "Keep north at the top" });
  await expect(choice).not.toBeChecked();
  await choice.check();

  // A westbound street so the normal follow camera would turn away from north.
  const shape = encodePolyline(
    [
      [6.958, 50.943],
      [6.946, 50.943],
    ],
    6,
  );
  const summary = { length: 0.84, time: 90 };
  const maneuvers = [
    { type: 1, instruction: "Head west.", begin_shape_index: 0, end_shape_index: 1, ...summary },
    {
      type: 4,
      instruction: "Arrive.",
      begin_shape_index: 1,
      end_shape_index: 1,
      length: 0,
      time: 0,
    },
  ];
  const trip = { summary, legs: [{ shape, maneuvers }] };
  await page.route("**/api/route/route", (route) => route.fulfill({ json: { trip } }));
  await page.goto("/?dir=6.958,50.943;6.946,50.943&names=Start|End&mode=auto");
  await expect(page.locator(".start-button")).toBeVisible({ timeout: 20_000 });
  const move = (longitude: number) =>
    context.setGeolocation({ longitude, latitude: 50.943, accuracy: 5 });
  await move(6.958);
  await page.locator(".start-button").click();
  const follows = (longitude: number, pitch = 0) =>
    page.waitForFunction(
      ({ longitude: lng, pitch }) => {
        const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
        return (
          map.getZoom() > 16.9 &&
          Math.abs(map.getCenter().lng - lng) < 0.00001 &&
          Math.abs(map.getBearing()) < 0.1 &&
          Math.abs(map.getPitch() - pitch) < 0.1
        );
      },
      { longitude, pitch },
    );
  await follows(6.958);
  await page.mouse.move(140, 370);
  await page.mouse.down();
  await page.mouse.move(230, 370, { steps: 5 });
  await page.mouse.up();
  const recenter = page.getByRole("button", { name: "Re-centre" });
  await expect(recenter).toBeVisible();
  await jumpTo(page, { bearing: 70, pitch: 30 });
  await recenter.click();
  await follows(6.958);
  await move(6.957);
  await follows(6.957);
  // 3D is off here at first. Switched on, it stays on for the trip, with north still at the top.
  const tilt = page.locator(".map-button.tilt");
  await expect(tilt).toHaveAttribute("aria-pressed", "false");
  await tilt.click();
  await follows(6.957, 50);
  await move(6.956);
  await follows(6.956, 50);
});

test("landscape navigation keeps the rotated map controls above the trip bar", async ({ page }) => {
  // Start on a phone so the map credits are collapsed, leaving room for both zoom buttons.
  await page.setViewportSize({ width: 684, height: 384 });
  await page.addInitScript(() => {
    localStorage.setItem("owm:map-layers", JSON.stringify({ air: true }));
    // The first street in Cologne turns the map. Stay there: the simulated drive
    // redraws it every second, slowing trial clicks to several seconds each on CI.
    navigator.geolocation.watchPosition = (fix) => {
      fix({
        coords: { longitude: 6.9603, latitude: 50.9375, accuracy: 5, speed: 0 },
        timestamp: Date.now(),
      } as GeolocationPosition);
      return 1;
    };
  });
  await page.goto(COLOGNE_DUESSELDORF);
  await page.locator(".start-button").click({ timeout: 20_000 });
  await expect(page.locator(".navigation")).toBeVisible();
  await expect(page.locator(".air-legend")).toBeVisible();
  for (const width of [684, 512]) {
    await page.setViewportSize({ width, height: 384 });
    await expect(page.locator(".map-button.compass")).toBeVisible();
    await checkMapButtons(page, 6);
  }
});

test("a rotated map gets a compass that turns it north up again", async ({ page, isMobile }) => {
  test.skip(isMobile, "the map is rotated with two fingers there; same button");
  await page.goto("/#map=12/50.94/6.96");
  test.skip(!(await devMapLoaded(page)), "needs window.__owmMap of the dev build");
  const compass = page.getByRole("button", { name: "Turn the map north up" });
  await expect(compass).toHaveCount(0);
  await jumpTo(page, { bearing: 40 });
  await compass.click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __owmMap: RotatableMap }).__owmMap.getBearing()),
    )
    .toBe(0);
  await expect(compass).toHaveCount(0);
});

test("street photos: from the map menu, and a hint when the layer is on", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "right-click menu; touch uses long press");
  await page.route(/\/api\/places\/v1\/street\/tiles\//, (r) => r.fulfill({ status: 204 }));
  await page.goto("/#map=15/50.9413/6.9583");
  test.skip(!(await devMapLoaded(page)), "needs window.__owmMap of the dev build");
  const box = await page.locator(".maplibregl-canvas").boundingBox();
  if (!box) throw new Error("no map");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  await page.getByRole("button", { name: "Street photos here" }).click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Street photos", exact: true }).click();
  await expect(page.locator(".street-hint")).toContainText("Blue lines");
});

/** A finger drag (real touch input, so `touch-action` and the browser's own panning apply). */
async function swipe(page: Page, x: number, fromY: number, toY: number) {
  const cdp = await page.context().newCDPSession(page);
  const point = (y: number) => [{ x, y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(fromY) });
  for (let i = 1; i <= 8; i++) {
    const y = fromY + ((toY - fromY) * i) / 8;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(y) });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test("mobile: the place card's handle swipes the sheet down and up again", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "bottom sheet on phones only");
  // Late place details (e.g. air quality) can move the handle between boundingBox and touchStart.
  await page.route("**/api/places/v1/**", (route) => route.abort());
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const card = page.getByRole("article", { name: "Kölner Dom" });
  await expect(card).toBeVisible();
  const handle = page.locator(".panel .sheet-handle");
  // a tap toggles it (first: Chrome drops a tap that comes just after a swipe, it stops the fling)
  await handle.tap();
  await expect(handle).toHaveAttribute("aria-expanded", "false");
  await handle.tap();
  await expect(handle).toHaveAttribute("aria-expanded", "true");
  const box = await handle.boundingBox();
  if (!box) throw new Error("no sheet handle");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await swipe(page, x, y, y + 200);
  await expect(handle).toHaveAttribute("aria-expanded", "false");
  await expect(card).toBeHidden();
  const down = await handle.boundingBox();
  if (!down) throw new Error("no sheet handle");
  const y2 = down.y + down.height / 2;
  await swipe(page, x, y2, y2 - 200);
  await expect(handle).toHaveAttribute("aria-expanded", "true");
  await expect(card).toBeVisible();
});

test("Arabic: Home and Work keep the order of addresses saved in English", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("owm:language", '"ar"');
    localStorage.setItem(
      "owm:saved",
      JSON.stringify([
        {
          id: "N3421260909",
          name: "Potsdam Hauptbahnhof",
          lngLat: [13.0672, 52.3915],
          label: "home",
          address: "near Friedrich-List-Straße, 14473 Potsdam, Germany",
        },
        {
          id: "N3856100103",
          name: "Berlin Hauptbahnhof",
          lngLat: [13.3697, 52.5249],
          label: "work",
          address: "Europaplatz 1, 10557 Berlin, Germany",
        },
      ]),
    );
  });
  await page.goto("/");
  await expect(page.locator(".shortcuts")).toHaveCSS("direction", "rtl");
  // The commas between the isolated parts need the address's direction too.
  const addresses = page.locator(".shortcuts .result-address");
  await expect(addresses.first()).toHaveCSS("direction", "ltr");
  await expect(addresses.nth(1)).toHaveCSS("direction", "ltr");
});

test("Arabic: Latin names, numbers and coordinates keep their own direction", async ({
  page,
  isMobile,
}) => {
  await page.addInitScript(() => localStorage.setItem("owm:language", '"ar"'));
  const ltr = (el: Element) => el.matches(":dir(ltr)");
  // a stop given as a coordinate: "52.50000, 13.10000", not "13.10000 ,52.50000"
  await page.goto(
    "/?dir=13.369545,52.525083;13.1,52.5;13.066642,52.391670&names=Berlin%20Hbf||Potsdam%20Hbf&mode=auto",
  );
  const stop = page.locator(".waypoint input").nth(1);
  await expect(stop).toHaveValue("52.50000, 13.10000");
  expect(await stop.evaluate(ltr)).toBe(true);
  // a dropped pin's coordinate likewise
  await page.goto("/?place=13.1,52.5");
  await expect(page.locator(".place-header bdi")).toHaveText("52.50000, 13.10000");
  expect(await page.locator(".place-header bdi").evaluate(ltr)).toBe(true);
  // the forecast's rain in the language's unit: "3 مم", not "mm 3"
  const day = new Date().toISOString().slice(0, 10);
  await page.route("**/api/places/v1/forecast?*", (route) =>
    route.fulfill({
      json: {
        station: { name: "TEST", distanceKm: 5 },
        issued: new Date().toISOString(),
        hours: [{ time: new Date(Date.now() + 3600_000).toISOString(), tempC: 7, sky: "rain" }],
        days: [{ date: day, sky: "rain", maxC: 8, minC: 2, precipMm: 3.2 }],
      },
    }),
  );
  await page.route("**/api/places/v1/street?*", (route) =>
    route.fulfill({
      json: {
        picture: {
          collection: "c0000000-0000-4000-8000-000000000000",
          id: "a0000000-0000-4000-8000-000000000001",
          lngLat: [6.9583, 50.9413],
          url: "/icon.svg",
          panorama: false,
          source: "Panoramax",
          sourceUrl: "https://example.org/pic",
        },
      },
    }),
  );
  await page.goto("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom");
  const forecast = page.locator(".place-card .forecast");
  await forecast.locator("summary").click({ timeout: 20_000 });
  await expect(forecast.locator(".forecast-days")).toContainText("3 مم");
  if (isMobile) return;
  // the street photo viewer beside the side panel, which is on the right in Arabic
  await page.getByRole("button", { name: "صور الشوارع" }).click();
  const dialog = page.locator(".street-dialog");
  await expect(dialog).toBeVisible();
  const panel = await page.locator(".panel").first().boundingBox();
  const box = await dialog.boundingBox();
  if (!panel || !box) throw new Error("no panel or dialog");
  expect(box.x + box.width).toBeLessThanOrEqual(panel.x);
});

test("personal speeds are saved separately for later trips and can be cleared", {
  tag: "@desktop",
}, async ({ page }) => {
  const bodies = routeBodies(page);
  const open = async (mode: string) => {
    await page.goto(`/?dir=9.74,52.37;9.74,52.395&mode=${mode}`);
    await page.locator(".options-toggle").click();
  };
  await open("pedestrian");
  const walk = page.getByLabel("Walking speed (km/h)");
  await walk.fill("5");
  await expect.poll(() => JSON.stringify(bodies)).toContain('"walking_speed":5');
  await open("bicycle");
  await page.getByLabel("Cycling speed (km/h)").fill("24");
  await expect.poll(() => JSON.stringify(bodies)).toContain('"cycling_speed":24');
  await page.goto("/?dir=9.74,52.37;10.53,52.28&mode=auto");
  const duration = page.locator(".route-summary-main strong").first();
  await expect(duration).toHaveText(/min/, { timeout: 30_000 });
  const normal = (await duration.textContent()) ?? "";
  await page.locator(".options-toggle").click();
  const car = page.getByLabel("Speed on unrestricted motorways");
  await car.fill("180");
  await expect(duration).not.toHaveText(normal, { timeout: 30_000 });
  await open("auto");
  await expect(car).toHaveValue("180");
  await open("pedestrian");
  await expect(walk).toHaveValue("5");
  await walk.fill("");
  await open("pedestrian");
  await expect(walk).toHaveValue("");
});
