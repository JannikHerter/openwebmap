import { encodePolyline } from "@openwebmap/shared/polyline";
import type { Map as DevMap } from "maplibre-gl";
import recorded from "../src/directions/fixtures/alternatives-geisingen-reutlingen.json" with {
  type: "json",
};
import { expect, mapIdle, type Page, test } from "./fixtures.ts";

/**
 * Where a route and its markers end up on the real map and next to the panel. What the app asks
 * the router and makes of the answers: src/directions/*.app.test.ts, src/nav/*.app.test.ts.
 */

test("live location and the Directions header stay tappable as the sheet folds", {
  tag: "@phone",
}, async ({ page, context, devBuild }) => {
  await page.goto("/?live=missing");
  const banner = page.locator(".live-banner");
  await expect(banner).toBeVisible();
  await page.getByRole("button", { name: "Directions", exact: true }).tap();
  const options = page.locator(".options-toggle");
  await options.tap();
  await expect(options).toHaveAttribute("aria-expanded", "true");
  const close = banner.getByRole("button", { name: "Close" });
  await close.tap({ trial: true });

  const toggle = page.locator(".sheet-toggle");
  await toggle.tap();
  await expect(options).toBeHidden();
  // Going offline during a tile request would test the map failure layout instead.
  if (devBuild) {
    await mapIdle(page);
    await context.setOffline(true);
    await expect(page.locator(".offline-notice")).toBeInViewport();
    await close.tap({ trial: true });
    await context.setOffline(false);
  }
  await toggle.tap();
  await expect(options).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).tap();
  await expect(page.locator(".home-panel")).toBeVisible();
  await expect(banner).toBeVisible();
});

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

test("the offline notice leaves the expanded Directions header in reach", {
  tag: "@phone",
}, async ({ page, context, devBuild }) => {
  test.skip(!devBuild, "needs mapIdle before going offline");
  await page.goto("/#map=12/50.94/6.96");
  await page.getByRole("button", { name: "Directions", exact: true }).tap();
  const options = page.locator(".options-toggle");
  await options.tap();
  await expect(options).toHaveAttribute("aria-expanded", "true");
  await mapIdle(page);
  await context.setOffline(true);
  const notice = page.locator(".offline-notice");
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".map-failed")).toHaveCount(0);
  const header = page.locator(".panel-header");
  const toggle = header.locator(".sheet-toggle");
  await toggle.tap();
  await expect(options).toBeHidden();
  // Growing the folded sheet would zoom a panned map back out to the whole trip.
  await expect(notice).toBeInViewport({ ratio: 1 });
  expect(await notice.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await page.locator(".directions-panel").evaluate((el) => el.getBoundingClientRect().top),
  );

  await toggle.tap();
  await expect(options).toBeVisible();
  await header.getByRole("button", { name: "Back" }).tap();
  await expect(page.locator(".home-panel")).toBeVisible();
});

test("a route from a shared place fits clear of the directions panel", async ({
  page,
  context,
  devBuild,
  isMobile,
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

  if (!isMobile) return;
  // The publishers arrive after the fit. Most of the note lets taps through, so even a
  // completely covered marker would pass the click check above.
  await page.route("**/api/places/v1/imagery/**", (route) =>
    route.request().url().includes("/sources?")
      ? route.fulfill({
          json: {
            minZoom: 5,
            sources: [{ attribution: "Luftbilder des Landesamts für Geoinformation (CC BY 4.0)" }],
          },
        })
      : route.fulfill({ status: 204 }),
  );
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Satellite", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Map layers" })
    .getByRole("button", { name: "Close" })
    .click();
  const credit = page.locator(".imagery-credit");
  const licence = credit.getByRole("link", { name: "CC BY 4.0" });
  await licence.tap({ trial: true });
  await expect
    .poll(async () => {
      const note = await credit.boundingBox();
      const start = await page.locator(".marker.start").boundingBox();
      return note && start && note.y - (start.y + start.height);
    })
    .toBeGreaterThan(0);
  await expectReachableMarkers(page);

  // Options leaves only a strip of map on a short phone. A tap can hit a link
  // with half its text above the viewport, so check the whole note too.
  const viewport = page.viewportSize();
  const options = page.locator(".options-toggle");
  await options.tap();
  await expect(options).toHaveAttribute("aria-expanded", "true");
  await page.setViewportSize({ width: 320, height: 360 });
  await expect(credit).toBeInViewport({ ratio: 1 });
  await licence.tap({ trial: true });
  const attribution = page.locator(".maplibregl-ctrl-attrib summary");
  const sources = page.locator(".maplibregl-ctrl-attrib-inner");
  await attribution.tap();
  await expect(sources).toBeInViewport({ ratio: 1 });
  await expect(credit).toBeInViewport({ ratio: 1 });
  await licence.tap({ trial: true });
  await attribution.tap();
  await options.tap();
  if (viewport) await page.setViewportSize(viewport);

  // The trip bar replaces the sheet. Both credits used to sit behind its buttons.
  await page.locator(".start-button").click();
  await expect(page.locator(".nav-footer")).toBeVisible();
  await licence.tap({ trial: true });
  await attribution.tap();
  await sources.locator("a").first().tap({ trial: true });
});

async function expectReachableMarkers(page: Page) {
  // A marker can be inside the viewport but underneath the directions sheet.
  for (const selector of [".marker.start", ".marker.end"]) {
    const marker = page.locator(selector);
    await expect(marker).toBeInViewport({ ratio: 1, timeout: 30_000 });
    await marker.click({ trial: true, timeout: 10_000 });
  }
}

test("a route across several countries fits clear of the sidebar and bottom sheet", async ({
  page,
}) => {
  const [w, s, e, n] = [2.5, 45.8, 17.2, 55.1];
  // Points about a kilometre apart, as roads have them: comparing routes indexes the box
  // around each segment, and a single long one would block the page for 20 s.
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

async function routeWithStop(page: Page) {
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
  return stop;
}

test("a folded layer legend leaves the stop draggable on a phone", { tag: "@phone" }, async ({
  page,
  devBuild,
}) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await page.addInitScript(() => {
    localStorage.setItem("owm:map-layers", JSON.stringify({ hiking: true }));
    localStorage.setItem("owm:legends-folded", JSON.stringify(["hiking"]));
  });
  const stop = await routeWithStop(page);
  if (devBuild) await mapIdle(page);
  await page.getByRole("button", { name: /^Show the legend: Hiking routes/ }).tap();
  await page.getByRole("button", { name: "Hide the legend: Hiking routes" }).tap();
  await stop.tap({ trial: true });
  await expectReachableMarkers(page);

  // The measuring tool sits below the folded key, above all three pins.
  const toggle = page.locator(".sheet-toggle");
  await toggle.tap();
  await page.mouse.click(100, 250, { button: "right" });
  await page.getByRole("button", { name: "Measure distance", exact: true }).click();
  await toggle.tap();
  await expect(page.locator(".measure-bar")).toBeVisible();
  await stop.tap({ trial: true });
  await expectReachableMarkers(page);
});

test("the travel time stays clear of the route markers with a stop halfway", async ({
  page,
  devBuild,
  isMobile,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  // In landscape the start is just below the stop, where the time would move next.
  if (isMobile) await page.setViewportSize({ width: 736, height: 414 });
  await routeWithStop(page);
  await mapIdle(page);
  const obstacles = page.locator(".marker.start, .marker.via, .marker.end, .directions-panel");
  await expect(obstacles).toHaveCount(4);
  const times = await obstacles.evaluateAll((elements) => {
    const map = window.__owmMap as DevMap;
    const layers = ["owm-route-time"];
    return {
      visible: map.queryRenderedFeatures({ layers }).some((f) => f.properties.selected),
      towns: map
        .queryRenderedFeatures({ layers: ["places_locality"] })
        .map((f) => f.properties.name),
      overlaps: elements.flatMap((el) => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        const hits = map.queryRenderedFeatures(
          [
            [left, top],
            [right, bottom],
          ],
          { layers },
        );
        return hits.length ? [el.className] : [];
      }),
    };
  });
  expect(times.visible).toBe(true);
  expect(times.overlaps).toEqual([]);
  // With the endpoints far from the time, reserving their space would hide the town names.
  if (!isMobile) expect(times.towns).toContain("Reutlingen");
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
