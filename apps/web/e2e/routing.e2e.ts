import { encodePolyline } from "@openwebmap/shared/polyline";
import { REGION_BOX } from "@openwebmap/shared/region";
import recorded from "../src/directions/fixtures/alternatives-geisingen-reutlingen.json" with {
  type: "json",
};
import { expect, mapIdle, type Page, test } from "./fixtures.ts";

/**
 * Where a route and its markers end up on the real map and next to the panel. What the app asks
 * the router and makes of the answers: src/directions/*.app.test.ts, src/nav/*.app.test.ts.
 */

test("the Start bar leaves room to edit a route in a short sheet", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await page.addInitScript(() => localStorage.setItem("owm:language", JSON.stringify("de")));
  await page.route("**/api/route/route", (route) =>
    route.fulfill({ json: { trip: recorded.trip, alternates: [recorded.trochtelfingen] } }),
  );
  await page.goto(
    "/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen&mode=auto",
  );
  const notice = page.locator(".start-from-here");
  await expect(notice).toBeVisible();
  const transit = page.locator("[data-mode=transit]");
  await transit.click({ trial: true });
  const origin = page.getByRole("combobox", { name: "Start", exact: true });
  await origin.click();
  await expect(origin).toBeFocused();
  await origin.blur();

  await page.setViewportSize({ width: 320, height: 300 });
  await page.locator(".start-button").click({ trial: true });
  await expect(notice).toBeInViewport();
  await transit.click({ trial: true });
  // With enough space, Start and its notice stay in reach at the top of the sheet.
  await page.setViewportSize({ width: 320, height: 560 });
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(transit).toBeInViewport();
});

test("a route from a shared place fits clear of the directions panel", async ({
  page,
  context,
  devBuild,
}) => {
  await page.route("**/api/route/route", (route) =>
    route.fulfill({ json: { trip: recorded.trip } }),
  );
  // The app doesn't take a position older than 10 seconds, and Chromium timestamps it when set:
  // with the page's clock standing, it doesn't get old on a slow machine.
  await page.clock.setFixedTime(new Date());
  await page.goto("/?place=9.211414,48.491951&name=Reutlingen");
  await expect(page.locator(".marker.pin")).toBeInViewport();
  await page.getByRole("button", { name: "Directions", exact: true }).first().click();
  await page.getByRole("combobox", { name: "Start", exact: true }).click();
  await context.setGeolocation({ longitude: 9.402225, latitude: 48.234986 });
  await page.getByRole("option", { name: "Your location" }).click();
  await expect(page.locator(".route-summary")).toBeVisible();
  if (devBuild) await mapIdle(page);
  await expectReachableMarkers(page);
});

async function expectReachableMarkers(page: Page) {
  // A marker can be inside the viewport but underneath the directions sheet.
  for (const selector of [".marker.start", ".marker.end"]) {
    const marker = page.locator(selector);
    await expect(marker).toBeInViewport({ ratio: 1, timeout: 30_000 });
    await marker.click({ trial: true, timeout: 10_000 });
  }
}

test("a route across the region fits clear of the sidebar and bottom sheet", async ({ page }) => {
  // The graph need not have roads at the corners of the configured map.
  const [w, s, e, n] = REGION_BOX;
  // Points about a kilometre apart, as roads have them: comparing routes indexes the box
  // around each segment, and one across the region would block the page for 20 s.
  const shape = encodePolyline(
    Array.from({ length: 1001 }, (_, i) => [w + ((e - w) * i) / 1000, s + ((n - s) * i) / 1000]),
    6,
  );
  const trip = { summary: { time: 36000, length: 1000 }, legs: [{ shape, maneuvers: [] }] };
  await page.route("**/api/route/route", (route) => route.fulfill({ json: { trip } }));
  await page.route("**/api/route/trace_*", (route) =>
    route.fulfill({ json: { edges: [], matchings: [] } }),
  );
  await page.route("**/api/traffic/v1/events/along?*", (route) =>
    route.fulfill({ json: { type: "FeatureCollection", features: [] } }),
  );
  await page.goto(`/?dir=${w},${s};${e},${n}&names=Start|End&mode=auto`);
  await expect(page.locator(".route-summary")).toBeVisible();
  await expectReachableMarkers(page);
});

test("a previewed turn is clear of the panel, and Back finds its row below late choices", async ({
  page,
  devBuild,
}) => {
  const { trip, trochtelfingen } = recorded;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/route/route", async (route) => {
    if (!route.request().postDataJSON().exclude_locations)
      return route.fulfill({
        json: { trip: { ...trip, summary: { ...trip.summary, time: 3900 } } },
      });
    await held;
    return route.fulfill({ json: trochtelfingen });
  });
  await page.goto(
    "/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen&mode=auto",
  );
  const row = page.locator(".maneuvers button").nth(2);
  await row.click();
  await expect(page.locator(".maneuvers")).toBeHidden();
  if (devBuild) await mapIdle(page);
  await page.locator(".turn-marker").click({ trial: true, timeout: 10_000 });
  // The new choices push the hidden list down.
  release();
  await expect(page.locator(".route-option")).toHaveCount(2);
  await page.locator(".turn-preview").getByRole("button", { name: "Back" }).click();
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
});

test("a stop halfway along a route leaves the travel time visible", { tag: "@desktop" }, async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  // The stop is at the midpoint of the recorded route, where its time normally goes.
  await page.route("**/api/route/route", (route) =>
    route.fulfill({ json: { trip: recorded.trip } }),
  );
  await page.goto(
    "/?dir=9.402225,48.234986;9.320477,48.370344;9.211414,48.491951&names=Geisingen|Stop|Reutlingen&mode=auto",
  );
  await expect(page.locator(".route-summary")).toBeVisible();
  const stop = page.locator(".marker.via");
  await expect(stop).toBeInViewport({ ratio: 1 });
  await mapIdle(page);
  const times = await stop.evaluate((el) => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const { left, top, right, bottom } = el.getBoundingClientRect();
    const layers = ["owm-route-time"];
    return {
      visible: map.queryRenderedFeatures({ layers }).some((f) => f.properties.selected),
      underStop: map.queryRenderedFeatures(
        [
          [left, top],
          [right, bottom],
        ],
        { layers },
      ).length,
    };
  });
  expect(times).toEqual({ visible: true, underStop: 0 });
});

test("narrowing a desktop route keeps the start marker clear of the attribution", {
  tag: "@desktop",
}, async ({ page, devBuild }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln%20Hbf|Düsseldorf%20Hbf&mode=auto",
  );
  await expect(page.locator(".route-summary")).toBeVisible();
  const credits = page.getByRole("link", { name: "Protomaps" });
  await expect(credits).toBeVisible();

  await page.setViewportSize({ width: 320, height: 480 });
  if (devBuild) await mapIdle(page);
  await page.locator(".marker.start").click({ trial: true, timeout: 10_000 });
  await page.locator(".maplibregl-ctrl-attrib summary").press("Enter");
  await expect(credits).toBeVisible();
});
