import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { REQUEST_TIMEOUT_MS } from "../src/lib/http.ts";
import { expect, type Page, retryRateLimit, test } from "./fixtures.ts";

/**
 * The features from the feature-gap round of 2026-11-27: French, theme, links from other apps,
 * home/work and notes, live traffic in navigation, traffic colours on the route, step-free
 * public transport, junction routes and the weather forecast.
 */
const COLOGNE_DUESSELDORF =
  "/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto";

test("the app speaks French", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("owm:language", '"fr"'));
  await page.goto("/");
  await expect(page.getByPlaceholder("Rechercher un lieu ou une adresse")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
});

test("a dark theme chosen in the settings stays after a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.getByRole("radio", { name: "Dark" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("geo: links and shared map links open the place", async ({ page }) => {
  await page.goto(`/?geo=${encodeURIComponent("geo:0,0?q=52.3731,4.8926(Dam)")}`);
  await expect(page.locator(".place-card h2")).toHaveText("Dam");
  await expect(page).toHaveURL(/place=4\.8926/);
  await expect(page).not.toHaveURL(/geo=/);
  const text = "Kölner Dom\nhttps://www.google.com/maps/place/K/@50.9413,6.9583,17z";
  await page.goto(`/?share_title=&share_text=${encodeURIComponent(text)}&share_url=`);
  await expect(page.locator(".place-card h2")).toHaveText("Kölner Dom");
  await expect(page).not.toHaveURL(/share_/);
  // as the service worker hands it over: in the fragment, which no request carries
  await page.goto("about:blank");
  await page.goto(`/#share_title=&share_text=${encodeURIComponent(text)}&share_url=`);
  await expect(page.locator(".place-card h2")).toHaveText("Kölner Dom");
  await expect(page).not.toHaveURL(/share_/);
});

test("shared words are searched for", async ({ page }) => {
  await page.goto(`/?share_text=${encodeURIComponent("Kölner Dom\nhttps://maps.app.goo.gl/x")}`);
  await expect(page.locator(".search-bar input")).toHaveValue("Kölner Dom");
});

test("home with a note: one tap from the home screen to directions", async ({ page, context }) => {
  await page.goto("/?place=6.958,50.941&name=K%C3%B6lner%20Dom&osm=w4532022");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const note = page.getByRole("textbox", { name: "Note" });
  await note.fill("Meet at the south tower");
  const list = page.getByRole("combobox", { name: "List" });
  await list.fill("Weekend");
  await list.press("Enter");
  await page.reload();
  await expect(note).toHaveValue("Meet at the south tower");
  await expect(list).toHaveValue("Weekend");
  await page.goto("/");
  const home = page.locator(".shortcuts .list-item").first();
  await expect(home).toContainText("Home");
  // A fresh fix after the reloads, not the one from when the browser opened.
  await context.setGeolocation({ latitude: 52.52, longitude: 13.405 });
  await home.click();
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("navigation warns of a traffic report ahead and takes a clearly faster route", {
  tag: "@desktop",
}, async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  let shape: Array<[number, number]> = [];
  let checks = 0;
  let fasterPoints = 0;
  await page.route("**/api/route/route", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as {
      alternates?: number;
      costing_options?: { auto?: { speed_types?: string[] } };
      locations: Array<{ lon: number; lat: number }>;
      exclude_locations?: unknown[];
    };
    // the requests for more alternatives (a spot excluded) are not navigation's check
    if (body.exclude_locations) return route.continue();
    const response = await route.fetch();
    const json = (await response.json()) as {
      trip?: { summary: { time: number }; legs: Array<{ shape: string }> };
    };
    const live = body.costing_options?.auto?.speed_types?.includes("current");
    if (live && body.alternates && json.trip && !shape.length)
      shape = decodePolyline(json.trip.legs[0]?.shape ?? "", 6);
    // navigation's check for a faster way: another way, an hour faster
    if (live && !body.alternates && json.trip) {
      checks++;
      const a = body.locations[0];
      const b = body.locations[body.locations.length - 1];
      if (a && b && checks === 1) {
        const leg = json.trip.legs[0];
        if (leg) {
          // along the route for its first 10 km, then off it: a way that leaves the route
          // closer than a turn is first told (25 s of driving, and the simulation drives
          // fast) is not one the car is sent along
          const real = decodePolyline(leg.shape, 6);
          const shared: Array<[number, number]> = [];
          let alongM = 0;
          for (const [i, p] of real.entries()) {
            const q = real[i - 1];
            if (q) alongM += Math.hypot((p[0] - q[0]) * 70_000, (p[1] - q[1]) * 111_000);
            shared.push(p);
            if (alongM > 10_000) break;
          }
          fasterPoints = shared.length + 2;
          leg.shape = encodePolyline(
            [...shared, [a.lon + 0.2, (a.lat + b.lat) / 2], [b.lon, b.lat]],
            6,
          );
        }
        json.trip.summary.time = 60;
      }
      return route.fulfill({ response, json });
    }
    return route.fulfill({ response, json });
  });
  // a jam 4–5 km ahead on the route
  await page.route("**/api/traffic/v1/events/along*", async (route) => {
    const cum = [0];
    for (let i = 1; i < shape.length; i++) {
      const p = shape[i - 1] as [number, number];
      const q = shape[i] as [number, number];
      const dx = (q[0] - p[0]) * 70_000;
      const dy = (q[1] - p[1]) * 111_000;
      cum.push((cum[i - 1] ?? 0) + Math.hypot(dx, dy));
    }
    const from = cum.findIndex((d) => d > 4000);
    const to = cum.findIndex((d) => d > 5000);
    const coordinates = shape.slice(from, to + 1);
    await route.fulfill({
      json: {
        type: "FeatureCollection",
        features:
          from > 0 && to > from
            ? [
                {
                  type: "Feature",
                  id: "test-jam",
                  geometry: { type: "LineString", coordinates },
                  properties: {
                    id: "test-jam",
                    source: "autobahn",
                    kind: "jam",
                    title: "Test jam",
                    description: [],
                    active: true,
                    blocking: false,
                    delayMinutes: 7,
                    updatedAt: new Date().toISOString(),
                  },
                },
              ]
            : [],
      },
    });
  });
  await page.goto(COLOGNE_DUESSELDORF.replace("?", "?simulate=1&"));
  await page.getByRole("button", { name: "Start", exact: true }).click({ timeout: 20_000 });
  await expect(page.locator(".navigation .nav-traffic")).toContainText("Test jam", {
    timeout: 20_000,
  });
  // the delay in its own element, which doesn't shrink: a long title is cut before it is
  await expect(page.locator(".navigation .nav-traffic-delay")).toHaveText("· Delay 7 min");
  // the simulation checks for a faster way after 20 s
  await expect(page.locator(".navigation .nav-faster")).toContainText("Faster route found", {
    timeout: 40_000,
  });
  expect(checks).toBeGreaterThan(0);
  // the way that was found is the one now driven (not a new request that could differ)
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
        const source = map?.getSource("owm-routes") as
          | import("maplibre-gl").GeoJSONSource
          | undefined;
        const data = (await source?.getData()) as
          | { features?: Array<{ geometry: { coordinates: unknown[] } }> }
          | undefined;
        return data?.features?.map((f) => f.geometry.coordinates.length);
      }),
    )
    .toEqual([fasterPoints]);
});

test("the route line is coloured by live traffic", async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.route("**/api/route/trace_attributes", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as {
      encoded_polyline?: string;
      filters?: { attributes?: string[] };
    };
    if (!body.filters?.attributes?.includes("edge.speeds_non_faded")) return route.continue();
    const points = decodePolyline(body.encoded_polyline ?? "", 6);
    // the whole route at a third of its usual speed
    return route.fulfill({
      json: {
        shape: body.encoded_polyline,
        edges: [
          {
            begin_shape_index: 0,
            end_shape_index: points.length - 1,
            speeds_non_faded: { current_flow: 30, no_flow: 100 },
          },
        ],
      },
    });
  });
  await page.goto(COLOGNE_DUESSELDORF);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
          const source = map?.getSource("owm-route-traffic") as
            | import("maplibre-gl").GeoJSONSource
            | undefined;
          const data = (await source?.getData()) as { features?: unknown[] } | undefined;
          return data?.features?.length ?? 0;
        }),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0);
});

test("step-free walks for public transport", async ({ page }: { page: Page }) => {
  const plans: URL[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/transit/v6/plan")) plans.push(new URL(r.url()));
  });
  await page.goto(
    "/?dir=6.9583,50.9413;6.7942,51.2199&names=K%C3%B6lner%20Dom|D%C3%BCsseldorf%20Hbf&mode=transit",
  );
  await page.locator(".options-toggle").click();
  await page.getByLabel("Wheelchair – prefer step-free walks").check();
  await expect(page.getByText("We still show trips with steps or unchecked walks")).toBeVisible();
  await expect
    .poll(() => plans.some((u) => u.searchParams.get("pedestrianProfile") === "WHEELCHAIR"))
    .toBe(true);
  await expect(page.locator(".itinerary-option").first()).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/wc=1/);
});

test("a bike trip by junction numbers", async ({ page }) => {
  await page.goto("/?dir=5.1214,52.0907;5.13,52.1&names=Utrecht|B&mode=bicycle");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  await page.locator(".tools-toggle").click();
  await page.getByLabel("Junction numbers in order").fill("31 28 16");
  await page.getByLabel("Junction numbers in order").press("Enter");
  await expect(page.getByText("Following your GPX track.")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});

test("a place card shows the weather forecast", async ({ page }) => {
  // Two full runs can use up every lookup for longer than the card's 15 s request timeout.
  // Wait out 429s before opening the card. Each GET still has the app's deadline, and only
  // the card's exact GET gets the live response.
  const url = "/api/places/v1/forecast?lat=50.9410&lon=6.9580";
  const response = await retryRateLimit(
    () => page.request.get(url, { timeout: REQUEST_TIMEOUT_MS }),
    30_000,
  );
  await expect(response).toBeOK();
  await page.route(url, (route) =>
    route.request().method() === "GET" ? route.fulfill({ response }) : route.fallback(),
  );
  await page.goto("/?place=6.958,50.941&name=K%C3%B6lner%20Dom&osm=w4532022");
  const forecast = page.locator(".place-card .forecast");
  await expect(forecast).toContainText("Weather", { timeout: 20_000 });
  await forecast.locator("summary").click();
  await expect(forecast.locator(".forecast-days li").first()).toBeVisible();
  await expect(forecast).toContainText("Deutscher Wetterdienst");
});
