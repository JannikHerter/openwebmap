import { PMTiles } from "pmtiles";
import { REQUEST_TIMEOUT_MS } from "../src/lib/http.ts";
import {
  expect,
  type Locator,
  mapIdle,
  type Page,
  type Request,
  retryRateLimit,
  test,
} from "./fixtures.ts";

test("map loads and shows the search box", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/#map=12/52.52/13.405");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Search places and addresses" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("the map downloads alongside the app and slow map code doesn't hold up search", async ({
  page,
  devBuild,
}) => {
  test.skip(devBuild, "the production build splits the app and map into bundles");
  let releaseApp = () => {};
  const app = new Promise<void>((resolve) => {
    releaseApp = resolve;
  });
  let releaseMap = () => {};
  const map = new Promise<void>((resolve) => {
    releaseMap = resolve;
  });
  await page.addInitScript(() => localStorage.setItem("owm:language", '"de"'));
  let mapRequested = false;
  let dictionaryRequested = false;
  let cardRequested = false;
  page.on("request", (request) => {
    if (/\/assets\/de-.*\.js$/.test(request.url())) dictionaryRequested = true;
    if (/\/assets\/PlaceCard-.*\.js$/.test(request.url())) cardRequested = true;
  });
  await page.route(/\/assets\/main-.*\.js$/, async (route) => {
    await app;
    await route.continue();
  });
  await page.route(/\/assets\/maplibre-.*\.js$/, async (route) => {
    mapRequested = true;
    await map;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(() => mapRequested && dictionaryRequested).toBe(true);
  releaseApp();
  const search = page.getByRole("combobox", { name: "Orte und Adressen suchen" });
  await search.focus();
  await expect.poll(() => cardRequested).toBe(true);
  await search.fill("Amsterdam");
  await expect(page.getByRole("option").filter({ hasText: "Amsterdam" }).first()).toBeVisible();
  await expect(page.locator(".maplibregl-canvas")).toHaveCount(0);
  releaseMap();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(search).toHaveValue("Amsterdam");
});

test("a shared place looks up its details while the card downloads", async ({ page, devBuild }) => {
  test.skip(devBuild, "the dev build loads all views up front");
  let release = () => {};
  const card = new Promise<void>((resolve) => {
    release = resolve;
  });
  let cardRequested = false;
  await page.route(/\/assets\/PlaceCard-.*\.js$/, async (route) => {
    cardRequested = true;
    await card;
    await route.continue();
  });
  let lookupFailed = false;
  await page.route("**/api/search/api?*", async (route) => {
    await route.fulfill({ status: 503 });
    lookupFailed = true;
  });
  await page.goto("/?place=4.384989,50.947976&name=Lintbos&osm=w5", { waitUntil: "commit" });
  try {
    await expect.poll(() => cardRequested && lookupFailed).toBe(true);
  } finally {
    release();
  }
  await expect(page.getByRole("article", { name: /Lintbos/ })).toContainText(
    "Address and opening hours can't be loaded right now.",
  );
});

test("search finds a city", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Amsterdam");
  await page.getByRole("option").filter({ hasText: "Amsterdam" }).first().click();
  await expect(page.getByRole("article", { name: /Amsterdam/ })).toBeVisible();
  // the box keeps the chosen name (it used to clear itself when it lost focus)
  const box = page.getByRole("combobox", { name: "Search places and addresses" });
  await page.waitForTimeout(400);
  await expect(box).toHaveValue(/Amsterdam/);
  // Escape closes the card, like the back button
  await page.locator("body").press("Escape");
  await expect(page.getByRole("article", { name: /Amsterdam/ })).toBeHidden();
});

test("search reads plus codes, and place cards show them", async ({ page }) => {
  await page.goto("/");
  const box = page.getByRole("combobox", { name: "Search places and addresses" });
  // a short code and the town it is near: the Rijksmuseum
  await box.fill("9V5P+X3 Amsterdam");
  await page.getByRole("option").filter({ hasText: "Plus code · Amsterdam" }).first().click();
  const card = page.getByRole("article", { name: /^9V5P\+X3 Amsterdam/ });
  await expect(card.locator(".place-plus-code")).toContainText("9F469V5P+X3");
  await expect(card.getByRole("button", { name: "Copy plus code" })).toBeVisible();
  // a full code needs no search: the Brandenburg Gate
  await box.fill("9F4MG98H+G3");
  await page.getByRole("option").filter({ hasText: "Plus code" }).first().click();
  await expect(
    page.getByRole("article", { name: "9F4MG98H+G3" }).locator(".place-plus-code"),
  ).toContainText("9F4MG98H+G3");
});

test("a city found by search is outlined on the map, until its card closes", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.goto("/");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Gundremmingen");
  await page.getByRole("option").filter({ hasText: "Gundremmingen" }).first().click();
  await expect(page.getByRole("article", { name: /Gundremmingen/ })).toBeVisible();
  const outline = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      if (!map.getLayer("owm-place-outline")) return 0;
      return map.queryRenderedFeatures({ layers: ["owm-place-outline"] }).length;
    });
  // the camera flies there first; the outline tiles arrive after it
  await expect.poll(outline, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.locator("body").press("Escape");
  await expect(page.getByRole("article", { name: /Gundremmingen/ })).toBeHidden();
  await expect.poll(outline).toBe(0);
});

test("public transport in Belgium says why there is no connection", async ({ page }) => {
  await page.goto("/?dir=4.3517,50.8503;4.4025,51.2194&names=Brussels|Antwerp&mode=transit");
  // no connection at all, or only cross-border trains: either way it says why
  await expect(
    page
      .getByText("Public transport in Belgium is not available yet")
      .or(page.getByText("Belgian buses, trams and trains aren't included yet")),
  ).toBeVisible({ timeout: 20_000 });
});

test("directions from a shared link show a route with live traffic info", async ({ page }) => {
  // With no delay the summary needs coverage. During a restart the gateway returned 502 for
  // nearly 14 s, almost the app's entire request timeout. Wait for the real sources list
  // before opening the link and give it unchanged to the app's matching GET.
  const url = "/api/traffic/v1/sources";
  const response = await retryRateLimit(
    () => page.request.get(url, { timeout: REQUEST_TIMEOUT_MS }),
    30_000,
    { retryBadGateway: true },
  );
  await expect(response).toBeOK();
  await page.route(url, (route) =>
    route.request().method() === "GET" ? route.fulfill({ response }) : route.fallback(),
  );
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".route-summary")).toContainText("min");
  await expect(page.locator(".traffic-summary")).toBeVisible({ timeout: 15_000 });
});

test("sharing an alternative explains how to send the selected path", async ({ page }) => {
  await page.goto(
    "/?dir=13.413636,52.521981;13.369661,52.524945&names=Alexanderplatz|Berlin+Hauptbahnhof&mode=pedestrian",
  );
  const routes = page.locator(".route-option");
  const hint = page.getByText("The link and QR code don’t save this alternative.");
  await expect(routes.nth(1)).toBeVisible({ timeout: 20_000 });
  await expect(hint).toBeHidden();

  await routes.last().click();
  await expect(hint).toBeVisible();
  for (const name of ["Share", "Send to phone"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveAccessibleDescription(
      /recalculated from your stops.*GPX file/,
    );
  }
  await routes.first().click();
  await expect(hint).toBeHidden();
});

test("sharing an alternative from Your location explains what GPX discloses", async ({ page }) => {
  await page.goto("/?dir=;13.369661,52.524945&names=|Berlin+Hauptbahnhof&mode=pedestrian");
  await page.getByRole("combobox", { name: "Start" }).click();
  await page.getByRole("option", { name: /Your location/ }).click();
  await page.locator(".route-option").nth(1).click({ timeout: 20_000 });
  await expect(
    page.getByRole("button", { name: "Share", exact: true }),
  ).toHaveAccessibleDescription(
    /leave your location blank.*GPX file includes this path and your precise location/,
  );
});

test("a car trip lists the alternative Valhalla drops", async ({ page }) => {
  // Valhalla gives one route (B 312 over the Honauer Steige); ours adds the Holzelfinger Steige
  // (L 387), which shares ~80 % of it (directions/alternatives.ts)
  await page.goto(
    "/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen&mode=auto",
  );
  await expect(page.locator(".route-option").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".route-via").filter({ hasText: "L387" })).toBeVisible({
    timeout: 20_000,
  });
  // as a choice next to the router's route, not instead of it
  await expect(page.locator(".route-option").nth(1)).toBeVisible();
});

test("a bike trip lists the way along main roads", async ({ page }) => {
  // Valhalla gives one route (Argentinische Allee); weighed along main roads, it goes over the
  // B 1, the way Google offers too (directions/alternatives.ts `reweighed`)
  await page.goto(
    "/?dir=13.369402,52.525084;13.066882,52.392109&names=Berlin%20Hbf|Potsdam%20Hbf&mode=bicycle",
  );
  await expect(page.locator(".route-option").first()).toBeVisible({ timeout: 20_000 });
  await expect(
    page
      .locator(".route-via")
      .filter({ hasText: /\bB1\b/ })
      .first(),
  ).toBeVisible({
    timeout: 20_000,
  });
  // at least the router's route and that one (how many more depends on the map data)
  await expect(page.locator(".route-option").nth(1)).toBeVisible();
});

test("traffic sources panel lists the feeds", async ({ page }) => {
  // one entry per feed the traffic service has enabled (depends on TRAFFIC_SOURCES), as the
  // panel's own request was told: a request of the test's own (`page.request`) would miss the
  // fixture's retry when the traffic service's rate limit, which all tests share, refuses it
  await page.goto("/");
  const answer = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/traffic/v1/sources" && r.ok(),
  );
  await page.getByRole("button", { name: "Traffic", exact: true }).click();
  const { sources } = (await (await answer).json()) as { sources: unknown[] };
  expect(sources.length).toBeGreaterThan(0);
  await expect(page.getByText("Traffic data sources")).toBeVisible();
  // The fixture asks a refused request again for up to 12 s, and the dev build's StrictMode
  // mounts the panel twice: the answer above may be the dropped first mount's, while the
  // request whose answer the panel shows is still being asked again
  await expect(page.locator(".sources li")).toHaveCount(sources.length, { timeout: 15_000 });
});

test("nearby category lists places from the map tiles", async ({ page }) => {
  await page.goto("/#map=14/50.9375/6.9603");
  await page.getByRole("button", { name: "Restaurants" }).click();
  await expect(page.locator(".category .list-item").first()).toBeVisible({ timeout: 15_000 });
});

test("a failing search does not cover the category chips", async ({ page }) => {
  await page.route("**/api/search/**", (route) => route.fulfill({ status: 502, body: "down" }));
  await page.goto("/#map=14/50.9375/6.9603");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Dom");
  await expect(page.getByText("Search is not available right now.")).toBeVisible();
  // must be clickable while the error is shown (no overlay on top of the chips)
  await page.getByRole("button", { name: "Restaurants" }).click({ timeout: 5_000 });
  await expect(page.getByRole("heading", { name: "Nearby", exact: true })).toBeVisible();
});

test("mobile: the place sheet lets the map finish zooming to the search result", async ({
  page,
  isMobile,
  devBuild,
}) => {
  test.skip(!isMobile || !devBuild, "needs a phone and the dev build's map");
  // Start far away. The sheet grows while the pin is still well outside the view.
  await page.goto("/#map=12/52.52/13.405");
  await mapIdle(page);
  await page.getByRole("combobox").fill("9F469V5P+X3");
  await page.getByRole("option").filter({ hasText: "Plus code" }).first().click();
  const pin = page.locator(".marker.pin");
  await expect(pin).toBeAttached();
  await mapIdle(page);
  await expect(page).toHaveURL(/#map=16\//);
  await expect
    .poll(async () => {
      const marker = await pin.boundingBox();
      const sheet = await page.locator(".panel").boundingBox();
      return !!marker && !!sheet && marker.y > 0 && marker.y + marker.height < sheet.y;
    })
    .toBe(true);
});

test("mobile: a long route fits above the bottom sheet (Flensburg → Konstanz)", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "mobile layout only");
  await page.goto("/?dir=9.4370,54.7836;9.1750,47.6600&names=Flensburg|Konstanz&mode=auto");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 60_000 });
  const ends = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap?: { project: (c: number[]) => { y: number } } })
        .__owmMap;
      const top = document.querySelector(".panel")?.getBoundingClientRect().top ?? 0;
      if (!map) return null;
      return [map.project([9.437, 54.7836]).y, map.project([9.175, 47.66]).y].every(
        (y) => y > 0 && y < top,
      );
    });
  test.skip((await ends()) === null, "needs the dev build (window.__owmMap)");
  await expect.poll(ends, { timeout: 10_000 }).toBe(true);
});

test("mobile: route and traffic toggle stay above the bottom sheet", async ({
  page,
  isMobile,
  devBuild,
}) => {
  test.skip(!isMobile, "mobile layout only");
  // the map starts in Berlin: the markers are only on the screen once it has fitted the route
  await page.goto(
    "/?dir=9.9858,53.4600;10.0517,53.4012&names=Harburg|Seevetal&mode=auto#map=12/52.52/13.405",
  );
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  const sheetTop = async () => (await page.locator(".panel").boundingBox())?.y ?? 0;
  const width = page.viewportSize()?.width ?? 0;
  /** On the screen and above the sheet. */
  const shown = async (locator: Locator, sheet: number) => {
    const box = await locator.boundingBox();
    return (
      !!box && box.y >= 0 && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= sheet
    );
  };
  const toggle = page.getByRole("button", { name: "Show live traffic" });
  const positions = async () => {
    const top = await sheetTop();
    return {
      start: await shown(page.locator(".marker.start"), top),
      end: await shown(page.locator(".marker.end"), top),
      toggle: await shown(toggle, top),
    };
  };
  const all = { start: true, end: true, toggle: true };
  // the markers are the map's (MapLibre markers): they exist once the map does, which under
  // load comes long after the route summary
  await expect(page.locator(".marker.end")).toBeAttached({ timeout: 20_000 });
  if (devBuild) await mapIdle(page);
  // once the map has fitted the route (an animation, again after the sheet grew)
  await expect.poll(positions).toEqual(all);
  // and still once it stands still (the production build has no window.__owmMap to ask)
  if (devBuild) {
    await mapIdle(page);
    expect(await positions()).toEqual(all);
  }
  await toggle.click({ timeout: 5_000 });
});

test("search is biased to the visible map area", async ({ page }) => {
  await page.goto("/#map=13/51.2277/6.7735"); // Düsseldorf
  const request = page.waitForRequest((r) => r.url().includes("/api/search/api?"));
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Bahnhofstraße");
  const url = new URL((await request).url());
  expect(Number(url.searchParams.get("lat"))).toBeCloseTo(51.2277, 1);
  expect(Number(url.searchParams.get("lon"))).toBeCloseTo(6.7735, 1);
  // and the results reflect it: the first hit is in or near Düsseldorf
  const first = page.getByRole("option").first();
  await expect(first).toContainText(/Düsseldorf|Neuss|Ratingen|Meerbusch|Erkrath|Hilden/);
});

test("navigation does not poll traffic on every camera move", async ({ page }) => {
  // camera moves, in both builds: MapLibre writes each one to the URL (#map=…)
  await page.addInitScript(() => {
    const w = window as unknown as { __moves: number };
    w.__moves = 0;
    let last = location.hash;
    const replace = history.replaceState.bind(history);
    history.replaceState = (...args: Parameters<History["replaceState"]>) => {
      replace(...args);
      if (location.hash !== last) {
        last = location.hash;
        w.__moves++;
      }
    };
  });
  // the requests' deadline is this test's timeout: the held one below must not run out after
  // 15 s (src/lib/http.ts) on a busy machine and be asked again for that reason
  await page.addInitScript(() => {
    AbortSignal.timeout = () => new AbortController().signal;
  });
  // traffic of our own, so the requests don't depend on the live service either
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/shapes",
    (route) => route.fulfill({ json: { epoch: "e2e", precision: 5, sources: [], features: [] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/events",
    (route) => route.fulfill({ json: { type: "FeatureCollection", features: [] } }),
  );
  // once navigating, the speeds come slowly: held back until the camera has moved on
  let navigating = false;
  const asked: Request[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/api/traffic/v1/flow/speeds",
    async (route) => {
      if (navigating) {
        asked.push(route.request());
        await held;
      }
      await route.fulfill({ json: { epoch: "e2e", speeds: [], measuredAt: {} } }).catch(() => {}); // given up by the app meanwhile
    },
  );
  await page.goto(
    "/?simulate=1&dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto",
  );
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  navigating = true;
  // the camera follows the simulated car: a move every second
  const moves = await page.evaluate(() => (window as unknown as { __moves: number }).__moves);
  await page.waitForFunction(
    (n) => (window as unknown as { __moves: number }).__moves >= n,
    moves + 10,
  );
  // the request for the navigation view (one more if the zoom-in at the start crossed a zoom
  // band) waits for its answer: it used to be given up and asked again on every move
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.length).toBeLessThanOrEqual(2);
  release();
  expect((await asked[asked.length - 1]?.response())?.ok()).toBe(true);
});

test("back/forward move between views inside the app", async ({ page }) => {
  await page.goto("/#map=14/50.9375/6.9603");
  await page.getByRole("button", { name: "Restaurants" }).click();
  await expect(page.getByRole("heading", { name: "Nearby", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Nearby", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Cafés" })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Nearby", exact: true })).toBeVisible();
});

test("a #map= link opened right after a move goes there", async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  type DevMap = import("maplibre-gl").Map;
  await page.goto("/#map=12/53.5503/9.9937");
  await mapIdle(page);
  // two moves within 300 ms: MapLibre writes the first view into the URL at once and the last
  // one 300 ms later. The page is busy meanwhile (rendering on a busy machine), so the link's
  // new URL and that write come together, before the link's hashchange is handled.
  await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: DevMap }).__owmMap;
    map.jumpTo({ center: [9.9938, 53.5503], zoom: 12 });
    map.jumpTo({ center: [9.9937, 53.5503], zoom: 12 });
    setTimeout(() => {
      const end = performance.now() + 1500;
      while (performance.now() < end) {}
    }, 50);
  });
  await page.waitForTimeout(200);
  await page.goto("/#map=12/50.7753/6.0839");
  // the map went there, and the URL still says so (before: back in Hamburg, URL and all)
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __owmMap: DevMap }).__owmMap.getCenter().lng),
    )
    .toBeCloseTo(6.0839, 3);
  expect(await page.evaluate(() => window.location.hash)).toContain("map=12/50.7753/6.0839");
});

test("the navigation marker shows the selected travel mode and turns with the map", async ({
  page,
  devBuild,
}) => {
  for (const [mode, label] of [
    ["auto", "Car"],
    ["bicycle", "Bike"],
    ["auto&veh=truck", "Truck"],
    ["pedestrian&wc=1", "Wheelchair access"],
  ] as const) {
    await page.goto(`/?simulate=1&dir=6.9603,50.9375;6.9411,50.9367&mode=${mode}`);
    await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
    const icon = page.locator(".nav-position").getByRole("img", { name: label });
    await expect(icon).toBeVisible();
    if (devBuild && mode === "auto") {
      // Check the vehicle itself. Previously only the rim turned when the map rotated.
      const turn = await icon.evaluate((svg) => {
        const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
        const angle = () => {
          const matrix = (svg as SVGSVGElement).getScreenCTM();
          if (!matrix) throw new Error("Missing marker transform");
          return Math.atan2(matrix.b, matrix.a);
        };
        const before = angle();
        map.jumpTo({ bearing: map.getBearing() + 90 });
        return Math.sin(angle() - before);
      });
      expect(turn).toBeCloseTo(-1);
    }
  }
});

test("the route stays in the URL while navigating", async ({ page }) => {
  await page.goto(
    "/?simulate=1&dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto",
  );
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  await expect(page.locator(".navigation")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("dir")).toContain("6.960300,50.937500");
  // back ends navigation and returns to the directions panel
  await page.goBack();
  await expect(page.locator(".navigation")).toBeHidden();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("the way driven is drawn in grey up to the car, and goes when navigation ends", async ({
  page,
  devBuild,
}) => {
  await page.goto(
    "/?simulate=1&dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto",
  );
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  await expect(page.locator(".navigation")).toBeVisible();
  const car = page.locator(".nav-position");
  await expect(car).toBeInViewport({ timeout: 20_000 });
  const lines = () =>
    page.evaluate(async () => {
      const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
      const data = async (id: string) =>
        (await (
          map?.getSource(id) as import("maplibre-gl").GeoJSONSource | undefined
        )?.getData()) as
          | { type: string; features?: unknown[]; geometry?: { coordinates: number[][] } }
          | undefined;
      const traveled = await data("owm-route-traveled");
      const route = (await data("owm-routes"))?.features?.[0] as
        | { geometry: { coordinates: number[][] } }
        | undefined;
      return {
        traveled: traveled?.geometry?.coordinates,
        start: route?.geometry.coordinates[0],
      };
    });
  if (devBuild) {
    // the simulated car moves on: the grey line starts at the route's start and grows
    await expect
      .poll(async () => (await lines()).traveled?.length ?? 0, { timeout: 20_000 })
      .toBeGreaterThan(3);
    const { traveled, start } = await lines();
    expect(traveled?.[0]).toEqual(start);
    // drawn above the route and its traffic colours
    const order = await page.evaluate(() => {
      const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
      const ids = map?.getStyle().layers.map((l) => l.id) ?? [];
      return ["owm-route", "owm-route-traffic", "owm-route-traveled"].map((id) => ids.indexOf(id));
    });
    expect(order[0]).toBeGreaterThanOrEqual(0);
    expect(order[0]).toBeLessThan(order[1] ?? -1);
    expect(order[1]).toBeLessThan(order[2] ?? -1);
  } else {
    // Production has no window.__owmMap. The distance to the next turn changes as the car moves.
    const distance = page.locator(".nav-distance");
    await expect(distance).toBeVisible();
    const initial = await distance.textContent();
    await expect(distance).not.toHaveText(initial ?? "", { timeout: 20_000 });
  }

  await page.goBack();
  await expect(page.locator(".navigation")).toBeHidden();
  await expect(car).not.toBeAttached();
  if (devBuild) await expect.poll(async () => (await lines()).traveled).toBeUndefined();
});

test("navigation reroutes after leaving the route (?simulate=offroute)", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(
    "/?simulate=offroute&dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto",
  );
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  const routeRequests: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/route/route")) routeRequests.push(r.postData() ?? "");
  });
  // detour starts at ~6 s, 3 off-route fixes later the app requests a new route
  await expect.poll(() => routeRequests.length, { timeout: 20_000 }).toBeGreaterThan(0);
  // the new route starts where the car is now, not at the original start
  const body = JSON.parse(routeRequests[0] ?? "{}") as { locations: Array<{ lon: number }> };
  expect(body.locations[0]?.lon).not.toBeCloseTo(6.9603, 3);
  await expect(page.locator(".nav-instruction")).toBeVisible();
  // the shared/reloadable URL still has the planned start, not the live reroute position
  await expect
    .poll(() => new URL(page.url()).searchParams.get("dir") ?? "", { timeout: 10_000 })
    .toContain("6.960300,50.937500");
  await page.reload();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("clicking a POI on the map opens its details (opening hours, website)", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.goto("/#map=18/50.9411/6.9575"); // Köln, next to the cathedral
  // drawn and still: what is rendered now stays where it is for the click
  await mapIdle(page);
  // find a named POI that is rendered on screen
  const target = await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const f = map
      .queryRenderedFeatures({ layers: ["pois"] })
      .find((x) => ["cafe", "restaurant"].includes(String(x.properties.kind)) && x.properties.name);
    if (f?.geometry.type !== "Point") return null;
    const p = map.project(f.geometry.coordinates as [number, number]);
    return { x: p.x, y: p.y, name: String(f.properties.name) };
  });
  test.skip(target === null, "no café or restaurant label in view");
  if (!target) return;
  await page.mouse.click(target.x, target.y);
  const card = page.getByRole("article", { name: target.name });
  await expect(card).toBeVisible();
  // details come from the Photon match (extra tags)
  await expect(card.locator(".oh-state")).toBeVisible({ timeout: 10_000 });
  await expect(card.getByRole("link").first()).toBeVisible();
});

test("offices and healthcare places from our own tiles open their card like the basemap's POIs", async ({
  page,
  devBuild,
  baseURL,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  // an overlay archive built before the extra POIs has no `pois` layer: nothing to test.
  // Its metadata says so (MapLibre doesn't keep a PMTiles source's list of layers).
  const archive = new PMTiles(new URL("/tiles/overlays.pmtiles", baseURL).href);
  const metadata = (await archive.getMetadata()) as {
    vector_layers?: { id: string }[];
  };
  expect(metadata.vector_layers).toBeDefined();
  test.skip(
    !metadata.vector_layers?.some((l) => l.id === "pois"),
    "the overlay archive has no pois layer (build-overlays.sh)",
  );
  await page.goto("/#map=18/50.9500/6.9560"); // Köln, Eigelstein: practices and offices
  await mapIdle(page);
  const target = await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    // the one nearest the middle: the search box and the chips cover the map's top
    const middle = map.project(map.getCenter());
    const drawn = map
      .queryRenderedFeatures({ layers: ["pois_extra"] })
      .flatMap((f) =>
        f.geometry.type === "Point" && f.properties.name
          ? [
              {
                p: map.project(f.geometry.coordinates as [number, number]),
                name: String(f.properties.name),
              },
            ]
          : [],
      )
      .sort((a, b) => a.p.dist(middle) - b.p.dist(middle));
    const f = drawn[0];
    return f ? { x: f.p.x, y: f.p.y, name: f.name } : null;
  });
  // the archive has them: some must be drawn here
  expect(target).not.toBeNull();
  if (!target) return;
  await page.mouse.click(target.x, target.y);
  await expect(page.getByRole("article", { name: target.name })).toBeVisible();
});

test("a map label the index doesn't know asks for its photos as soon as the search has answered, and at once when saved", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.clock.install({ time: new Date("2026-03-10T12:00:00Z") });
  await page.goto("/#map=18/50.9411/6.9575");
  await mapIdle(page);
  await page.clock.pauseAt(new Date("2026-03-10T12:02:00Z"));
  const target = await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const f = map
      .queryRenderedFeatures({ layers: ["pois"] })
      .find((x) => ["cafe", "restaurant"].includes(String(x.properties.kind)) && x.properties.name);
    if (f?.geometry.type !== "Point") return null;
    const p = map.project(f.geometry.coordinates as [number, number]);
    return { x: p.x, y: p.y, name: String(f.properties.name) };
  });
  test.skip(target === null, "no café or restaurant label in view");
  if (!target) return;
  // Hold all the search replies while the card opens.
  let answer = () => {};
  const pending = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let searched = false;
  await page.route("**/api/search/api**", async (route) => {
    searched = true;
    await pending;
    return route.fulfill({ json: { type: "FeatureCollection", features: [] } });
  });
  // The request can reach Playwright after fastForward returns. Compare network events
  // so even a request already in flight when we release the replies fails the test.
  let answered = false;
  page.on("response", (response) => {
    if (response.url().includes("/api/search/api?")) answered = true;
  });
  let askedAfterAnswer: boolean | undefined;
  await page.route("**/api/places/v1/media?*", (route) => {
    askedAfterAnswer ??= answered;
    return route.fulfill({ json: { photos: [] } });
  });
  await page.mouse.click(target.x, target.y);
  const card = page.getByRole("article", { name: target.name });
  await expect(card).toBeVisible();
  await expect.poll(() => searched).toBe(true);
  // No throwaway request while tags could still arrive. Keep the clock short of the
  // 800 ms fallback from here on: only the empty search result should release the request.
  await page.clock.fastForward(500);
  answer();
  await expect.poll(() => askedAfterAnswer).toBe(true);
  // saved, and opened again from the list: nothing looks its tags up, nothing to wait for
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await page.keyboard.press("Escape");
  askedAfterAnswer = undefined;
  await page
    .locator(".place-list")
    .getByRole("button", { name: target.name, exact: true })
    .first()
    .click();
  await expect(card).toBeVisible();
  await expect.poll(() => askedAfterAnswer).toBe(true);
});

test("a POI saved while search can't answer keeps its star, and becomes the place once it can", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.goto("/#map=18/50.9411/6.9575");
  await mapIdle(page);
  const target = await page.evaluate(() => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const f = map
      .queryRenderedFeatures({ layers: ["pois"] })
      .find((x) => ["cafe", "restaurant"].includes(String(x.properties.kind)) && x.properties.name);
    if (f?.geometry.type !== "Point") return null;
    return { at: f.geometry.coordinates as [number, number], name: String(f.properties.name) };
  });
  test.skip(target === null, "no café or restaurant label in view");
  if (!target) return;
  // where it is on the screen once the map stands still (it moves when a card opens or closes)
  const tap = async () => {
    await mapIdle(page);
    const p = await page.evaluate((at) => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      const q = map.project(at);
      return { x: q.x, y: q.y };
    }, target.at);
    await page.mouse.click(p.x, p.y);
  };
  const saved = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem("owm:saved") ?? "[]") as Array<{ id: string }>,
    );
  // no search index (offline): saved as the map's label
  await page.route("**/api/search/api**", (route) => route.abort());
  await tap();
  const card = page.getByRole("article", { name: target.name });
  await expect(card).toBeVisible();
  const star = () => card.getByRole("button", { name: /^Save/ }).locator("svg");
  await expect(star()).toHaveAttribute("fill", "none");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect(star()).toHaveAttribute("fill", "currentColor");
  await expect
    .poll(async () => (await saved()).map((p) => p.id.startsWith("poi:")))
    .toEqual([true]);
  // tapped again, still offline: the saved one, its star filled at once
  await page.keyboard.press("Escape");
  await tap();
  await expect(card.getByRole("button", { name: "Saved" })).toBeVisible();
  // online again: the bookmark becomes the place of the index, one entry, star still filled
  await page.unroute("**/api/search/api**");
  await page.keyboard.press("Escape");
  await tap();
  await expect
    .poll(async () => (await saved()).map((p) => p.id.startsWith("poi:")), { timeout: 15_000 })
    .toEqual([false]);
  await expect(
    page.getByRole("article", { name: target.name }).getByRole("button", { name: "Saved" }),
  ).toBeVisible();
});

test("nearby around a selected point: several categories, sorted from that point", async ({
  page,
  devBuild,
}) => {
  await page.goto("/#map=16/50.9375/6.9603"); // Köln Altstadt
  // the map takes clicks once it is there (a click before its load goes nowhere); the
  // production build has no window.__owmMap to ask
  if (devBuild) await mapIdle(page);
  else await page.waitForTimeout(2500);
  // drop a pin on an empty spot of the map (click the map centre)
  const map = page.locator(".maplibregl-canvas");
  const box = await map.boundingBox();
  if (!box) throw new Error("no map");
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.55);
  const card = page.locator(".place-card");
  await expect(card).toBeVisible();
  // the chips next to the search now search around this point
  await page
    .getByRole("navigation", { name: /^Near / })
    .getByRole("button", { name: "Restaurants" })
    .click();
  await expect(page.getByRole("heading", { name: /^Near / })).toBeVisible();
  const restaurants = page.getByRole("button", { name: "Restaurants", pressed: true });
  await expect(restaurants).toBeVisible();
  // add cafés as a second category
  await page.getByRole("button", { name: "Cafés", pressed: false }).click();
  await expect(page.getByRole("button", { name: "Cafés", pressed: true })).toBeVisible();
  const items = page.locator(".category .list-item");
  await expect(items.first()).toBeVisible({ timeout: 15_000 });
  // both categories arrive in one list, but not necessarily in the first render
  await expect
    .poll(async () => {
      const texts = await items.allInnerTexts();
      return texts.some((x) => x.includes("Restaurant")) && texts.some((x) => x.includes("Café"));
    })
    .toBe(true);
  // the point stays pinned on the map, and back returns to it
  await expect(page.locator(".marker.pin")).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(card).toBeVisible();
});

test("a tap on a house is that house, a tap beside it a dropped pin", async ({
  page,
  devBuild,
}) => {
  // Kettenacker Straße 34, Pfronstetten: the map centred on the house
  await page.goto("/#map=19/48.23302/9.40127");
  if (devBuild) await mapIdle(page);
  else await page.waitForTimeout(2500);
  const map = page.locator(".maplibregl-canvas");
  const box = await map.boundingBox();
  if (!box) throw new Error("no map");
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(centre.x, centre.y);
  const house = page.getByRole("article", { name: "Kettenacker Straße 34" });
  await expect(house).toBeVisible({ timeout: 15_000 });
  await expect(house.getByRole("heading", { name: "Kettenacker Straße 34" })).toBeVisible();
  await expect(house).toContainText("House");
  await expect(house).not.toContainText("Dropped pin");
  // the yard east of it (some 10 m): a pin, said to be near that house
  await page.keyboard.press("Escape");
  await expect(house).toBeHidden();
  await page.mouse.click(centre.x + 110, centre.y);
  const pin = page.locator(".place-card");
  await expect(pin.locator("h2")).toHaveText("Dropped pin", { timeout: 15_000 });
  await expect(pin).toContainText("Near Kettenacker Straße 34", { timeout: 15_000 });
});

test("mobile: the traffic button is tappable without a sheet (not under the attribution)", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "mobile layout only");
  await page.goto("/#map=11/51.2/7.1");
  // what could cover the button: the map's attribution, there once the map is
  await expect(page.locator(".maplibregl-ctrl-attrib")).toBeVisible();
  const toggle = page.getByRole("button", { name: "Show live traffic" });
  const before = await toggle.getAttribute("aria-pressed");
  // a real tap at the button centre must reach the button (no trial/force)
  const box = await toggle.boundingBox();
  if (!box) throw new Error("no button");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(toggle).not.toHaveAttribute("aria-pressed", before ?? "");
});

test("mobile: search results cover the sheet below them (settings)", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile layout only");
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  // what showed through the list: the sheet's handle, the disabled (translucent) export buttons
  const exportButton = page.getByRole("button", { name: "Export saved places (GeoJSON)" });
  await expect(exportButton).toBeDisabled();
  await page.evaluate(() => {
    const body = document.querySelector(".panel-body");
    const button = [...document.querySelectorAll(".settings-actions button")][0];
    if (!body || !button) throw new Error("no settings");
    body.scrollTop += button.getBoundingClientRect().top - body.getBoundingClientRect().top;
  });
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Niedersxhach");
  await expect(page.getByRole("option").first()).toContainText("Niedereschach", {
    timeout: 15_000,
  });
  // the list reaches down over the buttons (once all its results are in)
  const bottom = async (locator: Locator) => {
    const box = await locator.boundingBox();
    return box ? box.y + box.height : 0;
  };
  const buttonBottom = await bottom(exportButton);
  await expect.poll(() => bottom(page.locator(".place-results"))).toBeGreaterThan(buttonBottom);
  // every point of the list is the list's own, not the sheet's content behind it
  const covered = await page.evaluate(() => {
    const results = document.querySelector(".place-results");
    if (!results) return ["no list"];
    const r = results.getBoundingClientRect();
    const others = new Set<string>();
    for (let y = r.top + 4; y < r.bottom - 4; y += 8)
      for (let x = r.left + 4; x < r.right - 4; x += 8) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !results.contains(hit)) others.add(`${hit.className} ${hit.textContent}`.trim());
      }
    return [...others];
  });
  expect(covered).toEqual([]);
});

test("language setting switches the UI and is remembered", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("radio", { name: "Automatic (browser language)" })).toBeChecked();
  // the page reloads in the chosen language
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("radio", { name: "Deutsch" }).click(),
  ]);
  await expect(page.getByRole("combobox", { name: "Orte und Adressen suchen" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await page.reload();
  await page.getByRole("button", { name: "Einstellungen" }).click();
  await expect(page.getByRole("radio", { name: "Deutsch" })).toBeChecked();
  // back to the browser language
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("radio", { name: "Automatisch (Browsersprache)" }).click(),
  ]);
  await expect(page.getByRole("combobox", { name: "Search places and addresses" })).toBeVisible();
});

test("without WebGL the map says so and search still works", async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      kind: string,
      ...rest: unknown[]
    ) {
      if (kind.startsWith("webgl")) return null;
      return (original as (...a: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof original;
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("WebGL");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Amsterdam");
  await page.getByRole("option").filter({ hasText: "Amsterdam" }).first().click();
  await expect(page.getByRole("article", { name: /Amsterdam/ })).toBeVisible();
});

test("a module dropped while the page loads doesn't leave a test on the boot screen", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "the dev build's modules; e2e/fixtures.ts loads the page again");
  // src/main.tsx imports it statically: without it the entry never runs
  let dropped = 0;
  await page.route(
    (url) => url.pathname === "/src/App.tsx" || /^\/assets\/main-.*\.js$/.test(url.pathname),
    (route) => (dropped++ === 0 ? route.abort("internetdisconnected") : route.continue()),
  );
  await page.goto("/");
  expect(dropped).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("combobox", { name: "Search places and addresses" })).toBeVisible();
});

const navigationModule = (url: URL) =>
  /^(?:\/src\/nav\/Navigation\.tsx|\/assets\/Navigation-.*\.js)$/.test(url.pathname);

test("a live link still reaches the relay after a dropped module forces a retry", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "only the dev build preloads every view in e2e/fixtures.ts");
  let requests = 0;
  await page.route(navigationModule, (route) =>
    requests++ === 0 ? route.abort("internetdisconnected") : route.continue(),
  );
  // Only a viewer that read the key gets as far as the relay. Without it the link is invalid.
  await page.route("**/api/places/v1/live/*", (route) => route.fulfill({ status: 404 }));
  await page.goto(`/?live=e2eMissingLive01#k=${"A".repeat(43)}`);
  expect(requests).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".live-banner")).toContainText("Sharing has ended");
  expect(page.url()).not.toContain("k=");
});

test("a lazily loaded view dropped while the page loads: the app's reload and the test's don't clash", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "the dev build's modules; e2e/fixtures.ts loads the page again");
  // What a network change did: the open directions view's code was dropped, so the app loaded
  // the page again (src/lib/lazy.ts), and the fixture, whose wait for the views' code failed
  // too, did the same while the app's page load was still on its way. Here in that order.
  let documents = 0;
  let appReloads: () => void = () => {};
  const appReloading = new Promise<void>((resolve) => {
    appReloads = resolve;
  });
  let testReloads: () => void = () => {};
  const testReloading = new Promise<void>((resolve) => {
    testReloads = resolve;
  });
  await page.route(
    (url) => url.pathname === "/",
    async (route) => {
      const n = ++documents;
      if (n === 2) {
        appReloads();
        // the app's page load is still on its way when the fixture loads the page again
        await Promise.race([testReloading, new Promise((resolve) => setTimeout(resolve, 10_000))]);
      }
      if (n === 3) testReloads();
      // (Chrome has cancelled the app's by now)
      await route.continue().catch(() => {});
    },
  );
  // The view's code is dropped once both wait for it: the app, which asks for the route only
  // after the render that imports the view (src/directions/RouteController.tsx), and the
  // fixture, which loads every view (the navigation's is one the app doesn't need here). Both
  // imports fail on that one request. (Dropped earlier, the app's reload could start before
  // the fixture's wait for the code: Playwright holds that back until the next page is there.)
  const appAsked = new Promise<void>((resolve) => {
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/route/route") resolve();
    });
  });
  const fixtureAsked = new Promise<void>((resolve) => {
    page.on("request", (request) => {
      if (navigationModule(new URL(request.url()))) resolve();
    });
  });
  let directions = 0;
  await page.route(
    (url) =>
      url.pathname === "/src/directions/DirectionsPanel.tsx" ||
      /^\/assets\/DirectionsPanel-.*\.js$/.test(url.pathname),
    async (route) => {
      if (directions++ > 0) return route.continue();
      await Promise.all([appAsked, fixtureAsked]);
      return route.abort("internetdisconnected");
    },
  );
  // The fixture hears of it only once the app's page load has gone out: the app's reload takes
  // a while to get there, and a reload of the fixture's that came first would cancel it. The
  // page asks over the network: Playwright evaluates nothing in it while the reload is pending.
  await page.route(
    (url) => url.pathname === "/e2e/app-reloading",
    async (route) => {
      await appReloading;
      await route.fulfill({ status: 204 }).catch(() => {});
    },
  );
  await page.addInitScript(() => {
    type LoadAll = () => Promise<unknown>;
    let loadAll: LoadAll | undefined;
    // src/main.tsx sets it, e2e/fixtures.ts calls it
    Object.defineProperty(window, "__owmLoadAll", {
      configurable: true,
      set: (load: LoadAll) => {
        loadAll = load;
      },
      get: () =>
        loadAll &&
        (() =>
          loadAll?.().catch(async (err: unknown) => {
            await fetch("/e2e/app-reloading").catch(() => {});
            throw err;
          })),
    });
  });
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto");
  expect(documents).toBeGreaterThanOrEqual(3);
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeVisible();
});

// the basemap's requests carry their byte range in the URL (src/map/pmtiles.ts)
const BASEMAP = /\/tiles\/basemap\.pmtiles(\?|$)/;

test("a failing basemap says so instead of a blank map", async ({ page, devBuild }) => {
  await page.route(BASEMAP, (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto("/#map=12/50.94/6.96");
  // The alert must survive the initial layer visibility events after a fast 503.
  if (devBuild) await mapIdle(page);
  await expect(page.getByRole("alert")).toContainText("The map can't be loaded right now");
  // At 400% browser zoom the home panel used to cover the alert and intercept Retry.
  await page.setViewportSize({ width: 320, height: 203 });
  await expect(page.getByRole("alert")).toBeInViewport({ ratio: 1 });
  await page.getByRole("combobox").click({ trial: true, timeout: 5_000 });
  await page.getByRole("button", { name: "Try again" }).click({ trial: true, timeout: 5_000 });
});

test("a basemap that never answers says so after a while", async ({ page }) => {
  test.setTimeout(60_000);
  // the tile server hangs: no error event ever comes
  await page.route(BASEMAP, () => new Promise(() => {}));
  await page.goto("/#map=12/50.94/6.96");
  await expect(page.getByRole("alert")).toContainText("The map can't be loaded right now", {
    timeout: 30_000,
  });
});

/**
 * A position, then none: what Firefox on Android sends while the phone doesn't move (it asks
 * Android for one every 0.5 m), and what a tunnel looks like.
 */
async function oneFixThenSilence(page: Page, speedMps: number) {
  await page.clock.install();
  await page.addInitScript((speed) => {
    const geolocation = {
      watchPosition(success: PositionCallback) {
        setTimeout(() => {
          success({
            coords: { longitude: 6.9603, latitude: 50.9375, accuracy: 5, speed },
            timestamp: Date.now(),
          } as GeolocationPosition);
          (window as unknown as { __fixSent: boolean }).__fixSent = true;
        });
        return 1;
      },
      clearWatch() {},
      getCurrentPosition() {},
    };
    Object.defineProperty(navigator, "geolocation", { value: geolocation });
  }, speedMps);
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto");
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  await expect(page.locator(".navigation")).toBeVisible();
  // a jump of the clock fires the timers due by then at its end: a position still on its way
  // would come at the jumped time, and the jump would see no gap
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __fixSent?: boolean }).__fixSent))
    .toBe(true);
}

test("standing still at a red light is no lost GPS signal", async ({ page }) => {
  await oneFixThenSilence(page, 0);
  const waiting = page.getByRole("alert").filter({ hasText: "Waiting for a GPS signal" });
  await page.clock.fastForward(30_000);
  // (the check runs at the jump: give the banner time to show, which it must not)
  await page.waitForTimeout(1_000);
  await expect(waiting).toBeHidden();
  // … but after two minutes without a position the car may have driven off unseen
  await page.clock.fastForward(95_000);
  await expect(waiting).toBeVisible();
});

test("no position while driving (a tunnel) is told after 15 s", async ({ page }) => {
  await oneFixThenSilence(page, 14);
  const waiting = page.getByRole("alert").filter({ hasText: "Waiting for a GPS signal" });
  await page.clock.fastForward(20_000);
  await expect(waiting).toBeVisible();
});

test("time in the background is no lost GPS signal", async ({ page }) => {
  // another app in front: the page is hidden and the browser sends no positions
  await page.addInitScript(() => {
    const w = window as unknown as { __hidden: boolean };
    w.__hidden = false;
    Object.defineProperty(document, "hidden", { get: () => w.__hidden });
  });
  await oneFixThenSilence(page, 14);
  const waiting = page.getByRole("alert").filter({ hasText: "Waiting for a GPS signal" });
  const setHidden = (hidden: boolean) =>
    page.evaluate((h) => {
      (window as unknown as { __hidden: boolean }).__hidden = h;
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  await page.clock.fastForward(60_000);
  await setHidden(false);
  await page.waitForTimeout(1_000);
  await expect(waiting).toBeHidden();
  // from coming back on, a gap is one again
  await page.clock.fastForward(20_000);
  await expect(waiting).toBeVisible();
});
