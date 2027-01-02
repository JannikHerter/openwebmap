import type { Map as DevMap } from "maplibre-gl";
import { REQUEST_TIMEOUT_MS } from "../src/lib/http.ts";
import { expect, type Locator, mapIdle, retryRateLimit, test } from "./fixtures.ts";

test.describe("homepage without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("explains the map in the initial HTML", { tag: "@desktop" }, async ({ page }) => {
    await page.goto("/");
    const overview = page.getByRole("main");
    await expect(overview.getByRole("heading", { name: "OpenWebMap" })).toBeVisible();
    await expect(overview).toContainText("OpenStreetMap", { useInnerText: true });
    await expect(overview).toContainText("live traffic", { useInnerText: true });
    await expect(overview.getByRole("link", { name: "Source code" })).toBeVisible();
  });
});

test("the map downloads alongside the app and slow map code doesn't hold up search", {
  tag: "@production",
}, async ({ page, devBuild, isMobile }) => {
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
  let overviewRequested = false;
  page.on("request", (request) => {
    if (/\/tiles\/basemap\.pmtiles\?[rs]=[1-9]/.test(request.url())) overviewRequested = true;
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
  // Not `focus()`: on a desktop the box has the focus already, and waits for a click or a key.
  await search.click();
  await expect.poll(() => cardRequested).toBe(true);
  await search.fill("Amsterdam");
  await expect(page.getByRole("option").filter({ hasText: "Amsterdam" }).first()).toBeVisible();
  await expect(page.locator(".maplibregl-canvas")).toHaveCount(0);
  // The phone's first tile requests should already be under way with MapLibre held back.
  if (isMobile) await expect.poll(() => overviewRequested).toBe(true);
  releaseMap();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(search).toHaveValue("Amsterdam");
});

test("the first map still draws when the browser ends its startup worker", {
  tag: "@phone",
}, async ({ page, devBuild }) => {
  // iOS ends the workers of hidden pages without any event: do it on the first range
  await page.addInitScript(() => {
    const Original = Worker;
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", ({ data }) => {
          if (!data?.archive) return;
          this.terminate();
          document.documentElement.dataset.workerEnded = "";
        });
      }
    };
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-worker-ended", "");
  // the page's own requests: its resource timing leaves out those of workers
  await expect
    .poll(() =>
      page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .some(({ name }) => /\/tiles\/basemap\.pmtiles\?[rs]=[1-9]/.test(name)),
      ),
    )
    .toBe(true);
  if (devBuild) await mapIdle(page);
});

test("a shared place looks up its details while the card downloads", {
  tag: "@production",
}, async ({ page, devBuild }) => {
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

// One journey per real service follows (transit: transit.e2e.ts). What the app does with the
// answers is tested without a browser, in src/**/*.app.test.ts.

test("search finds a town and outlines it on the map until its card closes", {
  tag: "@desktop",
}, async ({ page, devBuild }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  if (devBuild) {
    // MapLibre's internals that map/hashGuard.ts patches: an update without them turns it off
    const missing = () =>
      page.evaluate(() => {
        const hash = window.__owmMap?._hash;
        const methods = [
          "_updateHash",
          "_updateHashUnthrottled",
          "_getCurrentHash",
          "_isValidHash",
        ] as const;
        return methods.filter((name) => typeof hash?.[name] !== "function");
      });
    expect(await missing()).toEqual([]);
  }
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Gundremmingen");
  // A contrast theme removes the background tint. The pointer can be over another option.
  await page.emulateMedia({ forcedColors: "active" });
  const other = page.getByRole("option", { selected: false }).first();
  await other.hover();
  await expect(other).toHaveCSS("outline-style", "dashed");
  await expect(page.getByRole("option", { selected: true })).toHaveCSS("outline-style", "solid");
  await page.emulateMedia({ forcedColors: "none" });
  await page.getByRole("option").filter({ hasText: "Gundremmingen" }).first().click();
  const card = page.getByRole("article", { name: /Gundremmingen/ });
  await expect(card).toBeVisible();
  const outline = () =>
    page.evaluate(() => {
      const map = window.__owmMap as DevMap;
      if (!map.getLayer("owm-place-outline")) return 0;
      return map.queryRenderedFeatures({ layers: ["owm-place-outline"] }).length;
    });
  // the camera flies there first; the outline tiles arrive after it
  if (devBuild) await expect.poll(outline, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.locator("body").press("Escape");
  await expect(card).toBeHidden();
  if (devBuild) await expect.poll(outline).toBe(0);
  expect(errors).toEqual([]);
});

test("a car route from a shared link has live traffic info, and guides along it", {
  tag: "@desktop",
}, async ({ page, devBuild }) => {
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
  await page.goto(
    "/?simulate=1&dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto",
  );
  await expect(page.locator(".route-summary")).toContainText("min", { timeout: 20_000 });
  // The delay, or that none is known. Around a closure without a delay the app names the
  // closure instead. Both rest on what the traffic service knows at this minute.
  await expect(page.locator(".traffic-summary, .route-detour").first()).toBeVisible({
    timeout: 15_000,
  });

  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.locator(".nav-instruction")).toBeVisible();
  const car = page.locator(".nav-position");
  await expect(car).toBeInViewport({ timeout: 20_000 });
  if (!devBuild) return;
  // Check the vehicle itself. Previously only the rim turned when the map rotated.
  const turn = await car.getByRole("img", { name: "Car" }).evaluate((svg) => {
    const map = window.__owmMap as DevMap;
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
});

test("a bike trip by junction numbers", { tag: "@desktop" }, async ({ page }) => {
  await page.goto("/?dir=5.1214,52.0907;5.13,52.1&names=Utrecht|B&mode=bicycle");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await page.locator(".tools-toggle").click();
  await page.getByLabel("Junction numbers in order").fill("31 28 16");
  await page.getByLabel("Junction numbers in order").press("Enter");
  await expect(page.getByText("Following your GPX track.")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("a nearby category lists places, also under a failed search", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.route("**/api/search/api?*", (route) => route.fulfill({ status: 502, body: "down" }));
  await page.goto("/#map=14/50.9375/6.9603");
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Dom");
  const error = page.getByText("Search is not available right now.");
  await expect(error).toBeVisible();
  // The light theme's red needs the list background even under the pointer.
  const background = await error.evaluate((row) => getComputedStyle(row).backgroundColor);
  await error.hover();
  await expect(error).toHaveCSS("background-color", background);
  // must be clickable while the error is shown (no overlay on top of the chips)
  await page.getByRole("button", { name: "Restaurants" }).click({ timeout: 5_000 });
  await expect(page.locator(".category .list-item").first()).toBeVisible({ timeout: 15_000 });
});

test("a tap on the map opens what is drawn there: a café, an office, a house, or a pin", {
  tag: "@desktop",
}, async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  /** The named places a layer draws, and where. Drawn and still: they stay there for the tap. */
  const drawn = async (layer: string) => {
    await mapIdle(page);
    return page.evaluate((layer) => {
      const map = window.__owmMap as DevMap;
      const middle = map.project(map.getCenter());
      return map.queryRenderedFeatures({ layers: [layer] }).flatMap(({ geometry, properties }) => {
        if (geometry.type !== "Point" || !properties.name) return [];
        const at = map.project(geometry.coordinates as [number, number]);
        const { name, kind } = properties as Record<string, string>;
        return [{ name: String(name), kind, x: at.x, y: at.y, fromMiddle: at.dist(middle) }];
      });
    }, layer);
  };

  await page.goto("/#map=18/50.9411/6.9575"); // Köln, next to the cathedral
  const food = (await drawn("pois")).find((p) => ["cafe", "restaurant"].includes(p.kind ?? ""));
  if (!food) throw new Error("no café or restaurant label in view");
  await page.mouse.click(food.x, food.y);
  // the opening hours come from the search
  const card = page.getByRole("article", { name: food.name });
  await expect(card.locator(".oh-state")).toBeVisible({ timeout: 10_000 });

  await page.goto("/#map=18/50.9500/6.9560"); // Köln, Eigelstein: practices and offices
  // the one nearest the middle: the search box and the chips cover the map's top
  const [office] = (await drawn("pois_extra")).sort((a, b) => a.fromMiddle - b.fromMiddle);
  if (!office) throw new Error("no office drawn: overlay tiles without pois (build-overlays.sh)?");
  await page.mouse.click(office.x, office.y);
  await expect(page.getByRole("article", { name: office.name })).toBeVisible();

  // Kettenacker Straße 34, Pfronstetten: the map centred on the house
  await page.goto("/#map=19/48.23302/9.40127");
  await mapIdle(page);
  const map = await page.locator(".maplibregl-canvas").boundingBox();
  if (!map) throw new Error("no map");
  const centre = { x: map.x + map.width / 2, y: map.y + map.height / 2 };
  await page.mouse.click(centre.x, centre.y);
  const house = page.getByRole("article", { name: "Kettenacker Straße 34" });
  await expect(house).toContainText("House", { timeout: 15_000 });
  // the yard east of it (some 10 m): a pin, said to be near that house
  await page.keyboard.press("Escape");
  await expect(house).toBeHidden();
  await page.mouse.click(centre.x + 110, centre.y);
  const pin = page.locator(".place-card");
  await expect(pin.locator("h2")).toHaveText("Dropped pin", { timeout: 15_000 });
  await expect(pin).toContainText("Near Kettenacker Straße 34", { timeout: 15_000 });
});

test("mobile: the place sheet lets the map finish zooming to the search result", {
  tag: "@phone",
}, async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  // Start far away. The sheet grows while the pin is still well outside the view.
  await page.goto("/#map=12/52.52/13.405");
  // Without a sheet the map's attribution could cover the traffic button: a real tap at its
  // centre must reach it (no trial/force).
  await expect(page.locator(".maplibregl-ctrl-attrib")).toBeVisible();
  const toggle = page.getByRole("button", { name: "Show live traffic" });
  const before = await toggle.getAttribute("aria-pressed");
  const button = await toggle.boundingBox();
  if (!button) throw new Error("no button");
  await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await expect(toggle).not.toHaveAttribute("aria-pressed", before ?? "");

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

test("mobile: a long route, the traffic toggle and the map menu stay in reach with Directions open", {
  tag: "@phone",
}, async ({ page, devBuild }) => {
  // the map starts in Berlin: the markers are only on the screen once it has fitted the route
  await page.goto(
    "/?dir=9.4370,54.7836;9.1750,47.6600&names=Flensburg|Konstanz&mode=auto#map=12/52.52/13.405",
  );
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 60_000 });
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

  // The last action can be inside the viewport but behind Directions.
  await page.mouse.click(width / 2, (await sheetTop()) / 2, { button: "right" });
  await page.getByRole("button", { name: "Report a map problem here" }).tap();
  await expect(page.getByRole("dialog", { name: "Report a problem" })).toBeVisible();
});

test("mobile: Settings reveals import errors and stays behind search results", {
  tag: "@phone",
}, async ({ page }) => {
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: {
        features: Array.from({ length: 8 }, (_, i) => ({
          geometry: { type: "Point", coordinates: [8.4 + i / 10, 48.1] },
          properties: {
            ...{ osm_type: "N", osm_id: i + 1, osm_key: "place", osm_value: "village" },
            ...{ name: `Niederdorf ${"ABCDEFGH"[i]}`, countrycode: "DE" },
          },
        })),
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  // Scroll just far enough to tap Import. The error appears below the instructions.
  await page
    .getByText("Import places", { exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "end" }));
  await page.getByLabel("Import places").setInputFiles({
    name: "places.geojson",
    mimeType: "application/geo+json",
    buffer: Buffer.from('{"type":"FeatureCollection","features":['),
  });
  await expect(page.getByText(/Part of a file couldn’t be read/)).toBeInViewport({ ratio: 0.99 });

  // what showed through the list: the sheet's handle, the disabled (translucent) export buttons
  const exportButton = page.getByRole("button", { name: "Export saved places (GeoJSON)" });
  await expect(exportButton).toBeDisabled();
  await page.evaluate(() => {
    const body = document.querySelector(".panel-body");
    const button = [...document.querySelectorAll(".settings-actions button")][0];
    if (!body || !button) throw new Error("no settings");
    body.scrollTop += button.getBoundingClientRect().top - body.getBoundingClientRect().top;
  });
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("Niederdorf");
  await expect(page.getByRole("option").first()).toContainText("Niederdorf");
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

test("a failing map's Try again stays reachable at 400 % zoom and in Directions", {
  tag: "@desktop",
}, async ({ page }) => {
  // the basemap's requests carry their byte range in the URL (src/map/pmtiles.ts)
  await page.route(/\/tiles\/basemap\.pmtiles(\?|$)/, (route) =>
    route.fulfill({ status: 503, body: "" }),
  );
  await page.goto("/#map=12/50.94/6.96");
  const alert = page.getByRole("alert").filter({ hasText: "The map can't be loaded right now" });
  const retry = alert.getByRole("button", { name: "Try again" });
  await expect(alert).toBeVisible();
  // the home panel used to cover the message and take the clicks meant for the button
  await page.setViewportSize({ width: 320, height: 203 });
  await expect(alert).toBeInViewport({ ratio: 1 });
  await page.getByRole("combobox").click({ trial: true, timeout: 5_000 });
  await retry.click({ trial: true, timeout: 5_000 });

  // Opening Options makes the directions sheet reach past the middle of the phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Directions" }).click();
  await page.locator(".options-toggle").click();
  await expect(alert).toBeInViewport({ ratio: 1 });
  await retry.click({ trial: true, timeout: 5_000 });

  // At 400% the warning wraps. Check before a click can scroll the sheet.
  await page.setViewportSize({ width: 320, height: 203 });
  await expect(retry).toBeInViewport({ ratio: 1 });
});
