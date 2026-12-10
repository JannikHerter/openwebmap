import type { TrafficSummaryResponse, WarningsResponse } from "@openwebmap/shared";
import { expect, type Page, type Request, test } from "./fixtures.ts";

/**
 * The start screen's area card: the town in view (real reverse geocoding), the weather and
 * warnings, and the traffic counts. The traffic summary, forecast and warnings are stubbed:
 * the shared stack may run a traffic service without /v1/summary, and the weather changes.
 */

test.beforeEach(({ devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
});

interface DevMap {
  loaded(): boolean;
  getZoom(): number;
  jumpTo(o: { center: [number, number]; zoom: number }): void;
}

const summary = (over: Partial<TrafficSummaryResponse> = {}): TrafficSummaryResponse => ({
  flow: { segments: 0, moderate: 0, slow: 0, jam: 0, closed: 0 },
  flowAtCenter: {},
  jams: 1,
  accidents: 0,
  closures: 2,
  roadworks: 4,
  top: [
    {
      id: "autobahn:j1",
      source: "autobahn",
      kind: "jam",
      title: "B 311 Riedlingen – Ehingen",
      road: "B 311",
      direction: "Ehingen",
      blocking: false,
      delayMinutes: 12,
      description: [],
      point: [9.49, 48.16],
    },
    {
      id: "bw-roadworks:c1",
      source: "bw-roadworks",
      kind: "roadworks",
      title: "L 277 closed",
      blocking: true,
      description: [],
      point: [9.45, 48.14],
    },
  ],
  ...over,
});

const forecast = (tempC = -3.2) => ({
  station: { name: "TEST", distanceKm: 5 },
  issued: new Date().toISOString(),
  // as the service sends them: the hours ahead, from the next full one
  hours: [
    {
      time: new Date(Math.ceil(Date.now() / 3600_000) * 3600_000 + 1000).toISOString(),
      tempC,
      sky: "partly",
    },
  ],
  days: [],
});

async function stub(page: Page, traffic: TrafficSummaryResponse) {
  await page.route("**/api/traffic/v1/summary?*", (route) => route.fulfill({ json: traffic }));
  await page.route("**/api/places/v1/forecast?*", (route) => route.fulfill({ json: forecast() }));
  const warnings: WarningsResponse = {
    warnings: [
      {
        id: "w1",
        source: "dwd",
        severity: "severe",
        group: "SLIPPERINESS",
        headline: "Amtliche Unwetterwarnung vor Glätte",
        lang: "de",
        // issued ahead of its start
        onset: new Date(Date.now() + 3 * 3600_000).toISOString(),
        expires: new Date(Date.now() + 9 * 3600_000).toISOString(),
      },
    ],
  };
  await page.route("**/api/places/v1/warnings?*", (route) => route.fulfill({ json: warnings }));
}

const mapReady = (page: Page) =>
  page.waitForFunction(() => (window as unknown as { __owmMap?: DevMap }).__owmMap?.loaded());

test("names the town in view with its weather, warnings and traffic", async ({
  page,
  isMobile,
}) => {
  await stub(page, summary());
  await page.goto("/#map=13/48.1547/9.4737");
  const card = page.locator(".area-card");
  await expect(card.locator(".area-name")).toHaveText("Riedlingen", { timeout: 20_000 });
  await expect(card.locator(".area-weather")).toContainText("-3°");
  await expect(card.locator(".area-warning")).toContainText("Severe weather warning: icy roads");
  // one that starts later says so, and the opened warning says until when
  await expect(card.locator(".area-warning summary")).toContainText("from ");
  await card.locator(".area-warning summary").click();
  await expect(card.locator(".area-warning")).toContainText("until ");
  await card.locator(".area-warning summary").click();
  await expect(card.locator(".area-traffic")).toContainText("1 jam · 2 closures");
  // honest about Germany: reports only, no measured speeds
  if (!isMobile) await expect(card.locator(".area-traffic")).toContainText("No live speeds");

  // the traffic row opens the traffic view with the layer on and the reports in view; from the
  // keyboard, focus continues on the panel (the row is gone)
  await card.locator(".area-traffic").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Traffic", exact: true })).toBeFocused();
  const reports = page.locator(".area-reports");
  await expect(reports.getByRole("button")).toHaveCount(2);
  await expect(reports).toContainText("Delay 12 min");
  await expect(reports).toContainText("4 roadworks");
  // 3 counted, 2 listed: the list says it is cut
  await expect(reports).toContainText("Showing 2 of 3 reports");
  await expect(page.getByRole("checkbox", { name: "Show live traffic" })).toBeChecked();
  await reports.getByRole("button").first().click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __owmMap: DevMap }).__owmMap.getZoom()))
    .toBeGreaterThanOrEqual(13.9);
});

const measured = { segments: 900, moderate: 40, slow: 10, jam: 2, closed: 0 };

test("says how busy it is where speeds are measured (Netherlands)", async ({ page }) => {
  await stub(
    page,
    summary({
      flow: measured,
      flowAtCenter: { nl: measured },
      jams: 0,
      closures: 0,
      top: [],
    }),
  );
  await page.goto("/#map=13/52.3731/4.8926");
  await expect(page.locator(".area-name")).toHaveText(/Amsterdam/, { timeout: 20_000 });
  await expect(page.locator(".area-traffic")).toContainText("Traffic flowing");
});

test("counts the speeds of the place's own country: Hamburg, not Aachen", async ({
  page,
  isMobile,
}) => {
  // Hamburg's own feed measures its roads
  const quiet = { jams: 0, closures: 0, top: [] };
  await stub(page, summary({ ...quiet, flow: measured, flowAtCenter: { de: measured } }));
  await page.goto("/#map=12/53.5503/9.9937");
  await expect(page.locator(".area-name")).toHaveText(/Hamburg/, { timeout: 20_000 });
  await expect(page.locator(".area-traffic")).toContainText("Traffic flowing");

  // Aachen with Dutch roads in view, some of them right at the centre: not its own
  await page.unroute("**/api/traffic/v1/summary?*");
  await page.route("**/api/traffic/v1/summary?*", (route) =>
    route.fulfill({
      json: summary({ ...quiet, flow: measured, flowAtCenter: { nl: measured } }),
    }),
  );
  await page.goto("/#map=12/50.7753/6.0839");
  await expect(page.locator(".area-name")).toHaveText(/Aachen/, { timeout: 20_000 });
  await expect(page.locator(".area-traffic")).toContainText("No jams, accidents or closures");
  if (!isMobile) await expect(page.locator(".area-traffic")).toContainText("No live speeds");
});

test("asks once per area: panning within a town reuses the name", async ({ page }) => {
  test.slow(); // three settled moves after the first view: past 60 s on a busy machine
  await stub(page, summary());
  // the geocoder answered here: the first test asks the real one, which a busy machine slows
  const reverse: string[] = [];
  await page.route("**/api/search/reverse?*", (route) => {
    reverse.push(route.request().url());
    const lon = Number(new URL(route.request().url()).searchParams.get("lon"));
    const city = lon > 9.6 ? "Ehingen (Donau)" : "Riedlingen";
    return route.fulfill({
      json: { type: "FeatureCollection", features: [{ properties: { city, type: "house" } }] },
    });
  });
  await page.goto("/#map=12/48.1547/9.4737");
  await mapReady(page);
  await expect(page.locator(".area-name")).toHaveText("Riedlingen", { timeout: 20_000 });
  expect(reverse).toHaveLength(1);
  for (const [lon, lat] of [
    [9.476, 48.155],
    [9.471, 48.152],
  ] as const) {
    await page.evaluate(
      ([x, y]) =>
        (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({ center: [x, y], zoom: 12 }),
      [lon, lat] as [number, number],
    );
    // past the settle delay; on a slow machine a late settle only makes this check weaker
    await page.waitForTimeout(1000);
  }
  expect(reverse).toHaveLength(1);
  // the next town is a new cell: one more question, and the card follows
  await page.evaluate(() =>
    (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({
      center: [9.7255, 48.2836],
      zoom: 12,
    }),
  );
  await expect(page.locator(".area-name")).toHaveText("Ehingen (Donau)", { timeout: 20_000 });
  expect(reverse).toHaveLength(2);
});

test("a failed name lookup hides the card instead of showing the last town", async ({ page }) => {
  await stub(page, summary());
  let down = false;
  await page.route("**/api/search/reverse?*", (route) =>
    down
      ? route.fulfill({ status: 503 })
      : route.fulfill({
          json: {
            type: "FeatureCollection",
            features: [{ properties: { city: "Riedlingen", type: "house" } }],
          },
        }),
  );
  await page.goto("/#map=12/48.1547/9.4737");
  await mapReady(page);
  await expect(page.locator(".area-name")).toHaveText("Riedlingen", { timeout: 20_000 });
  down = true;
  await page.evaluate(() =>
    (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({
      center: [9.7255, 48.2836],
      zoom: 12,
    }),
  );
  await expect(page.locator(".area-card")).toHaveCount(0);
});

const HAMBURG: [number, number] = [9.9937, 53.5503];
const SCHWERIN: [number, number] = [11.4012, 53.6355];
const east = (request: Request) => Number(new URL(request.url()).searchParams.get("lon")) > 10.7;

/**
 * Hamburg (-3°) and Schwerin (7°), 95 km apart, each with its own name and weather. On a slow
 * connection: the answers of `slow` wait from `hold()` until `release()`.
 */
async function twoTowns(page: Page, slow: "forecast" | "name") {
  await stub(page, summary());
  let held: Promise<void> | undefined;
  let release = () => {};
  const answer = (which: typeof slow, json: (schwerin: boolean) => unknown) =>
    page.route(
      which === "name" ? "**/api/search/reverse?*" : "**/api/places/v1/forecast?*",
      async (route) => {
        if (which === slow) await held;
        // a request the app gave up meanwhile (the view moved on) can't be answered
        await route.fulfill({ json: json(east(route.request())) }).catch(() => {});
      },
    );
  await answer("name", (schwerin) => ({
    type: "FeatureCollection",
    features: [{ properties: { city: schwerin ? "Schwerin" : "Hamburg", type: "house" } }],
  }));
  await answer("forecast", (schwerin) => forecast(schwerin ? 7 : -3.2));
  return {
    hold: () => {
      held = new Promise((resolve) => {
        release = resolve;
      });
    },
    release: () => release(),
  };
}

const moveMap = (page: Page, center: [number, number], zoom = 12) =>
  page.evaluate(
    ([c, z]) => (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({ center: c, zoom: z }),
    [center, zoom] as const,
  );

test("while a new place's weather loads, the last place's is not shown under its name", async ({
  page,
}) => {
  test.slow(); // five settled moves
  const { hold, release } = await twoTowns(page, "forecast");
  const asked = () => page.waitForRequest("**/api/places/v1/forecast?*");
  await page.goto(`/#map=12/${HAMBURG[1]}/${HAMBURG[0]}`);
  await mapReady(page);
  const card = page.locator(".area-card");
  await expect(card.locator(".area-name")).toHaveText("Hamburg", { timeout: 20_000 });
  await expect(card.locator(".area-weather")).toContainText("-3°");
  // both names known from here on: the card names a place as soon as the map settles there
  await moveMap(page, SCHWERIN);
  await expect(card.locator(".area-name")).toHaveText("Schwerin", { timeout: 20_000 });
  await expect(card.locator(".area-weather")).toContainText("7°");
  await moveMap(page, HAMBURG);
  await expect(card.locator(".area-name")).toHaveText("Hamburg", { timeout: 20_000 });
  await expect(card.locator(".area-weather")).toContainText("-3°");

  // a pan within the town keeps its weather while the next forecast loads: no gap in the card
  hold();
  let request = asked();
  await moveMap(page, [HAMBURG[0] + 0.015, HAMBURG[1]]);
  await request;
  await expect(card.locator(".area-weather")).toContainText("-3°");

  // another town: its name at once (known), but not Hamburg's weather under it
  request = asked();
  await moveMap(page, SCHWERIN);
  await request;
  await expect(card.locator(".area-name")).toHaveText("Schwerin");
  await expect(card.locator(".area-weather")).toHaveCount(0);
  release();
  await expect(card.locator(".area-weather")).toContainText("7°");
});

test("while a far place's name loads, the last place's doesn't stand over its weather", async ({
  page,
}) => {
  test.slow(); // three settled moves
  const { hold, release } = await twoTowns(page, "name");
  const asked = () => page.waitForRequest("**/api/search/reverse?*");
  await page.goto(`/#map=12/${HAMBURG[1]}/${HAMBURG[0]}`);
  await mapReady(page);
  const card = page.locator(".area-card");
  await expect(card.locator(".area-name")).toHaveText("Hamburg", { timeout: 20_000 });
  await expect(card.locator(".area-weather")).toContainText("-3°");

  // a pan within the town, to a part not named yet: the card stays while that name loads
  hold();
  let request = asked();
  await moveMap(page, [HAMBURG[0] + 0.02, HAMBURG[1]]);
  await request;
  await expect(card.locator(".area-name")).toHaveText("Hamburg");
  await expect(card.locator(".area-weather")).toContainText("-3°");
  release();

  // a town not named yet: its weather answers first, and doesn't stand under "Hamburg"
  hold();
  request = asked();
  const weather = page.waitForResponse(
    (r) => r.url().includes("/api/places/v1/forecast?") && east(r.request()),
  );
  await moveMap(page, SCHWERIN);
  await Promise.all([request, weather]);
  await expect(card).toHaveCount(0);
  release();
  await expect(card.locator(".area-name")).toHaveText("Schwerin");
  await expect(card.locator(".area-weather")).toContainText("7°");
});

test("a state's name without a district's warning, no card for a whole country", async ({
  page,
}) => {
  await stub(page, summary());
  await page.goto("/#map=13/48.1547/9.4737");
  await mapReady(page);
  await expect(page.locator(".area-name")).toHaveText("Riedlingen", { timeout: 20_000 });
  await expect(page.locator(".area-warning")).toBeVisible();
  // zoom 9 names the state: the warning at the centre is for a district, not for all of it
  await page.evaluate(() =>
    (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({
      center: [9.4737, 48.1547],
      zoom: 9,
    }),
  );
  await expect(page.locator(".area-name")).toHaveText("Baden-Württemberg", { timeout: 20_000 });
  await expect(page.locator(".area-warning")).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({ center: [8.6, 51.3], zoom: 6 }),
  );
  await expect(page.locator(".area-card")).toHaveCount(0);
});

const jumpTo = (page: Page, center: [number, number], zoom = 12) =>
  page.evaluate(
    ([c, z]) => (window as unknown as { __owmMap: DevMap }).__owmMap.jumpTo({ center: c, zoom: z }),
    [center, zoom] as const,
  );

test("while a new place's traffic loads, the last place's is not shown under its name", async ({
  page,
}) => {
  test.slow(); // five settled moves
  await stub(page, summary());
  await page.route("**/api/search/reverse?*", (route) => {
    const lon = Number(new URL(route.request().url()).searchParams.get("lon"));
    const city = lon > 10.7 ? "Schwerin" : "Hamburg";
    return route.fulfill({
      json: { type: "FeatureCollection", features: [{ properties: { city, type: "house" } }] },
    });
  });
  // Hamburg: 1 jam, 2 closures, two reports listed; Schwerin: 1 accident, one report
  const [jam] = summary().top;
  const schwerin = summary({ jams: 0, accidents: 1, closures: 0, top: jam ? [jam] : [] });
  // a slow connection: the answers wait for `release`
  let held: Promise<void> | undefined;
  let release = () => {};
  const hold = () => {
    held = new Promise((resolve) => {
      release = resolve;
    });
  };
  await page.route("**/api/traffic/v1/summary?*", async (route) => {
    const bbox = new URL(route.request().url()).searchParams.get("bbox") ?? "";
    await held;
    // a request the app gave up meanwhile (the view moved on) can't be answered
    await route
      .fulfill({ json: Number(bbox.split(",")[0]) > 10.7 ? schwerin : summary() })
      .catch(() => {});
  });
  const HAMBURG: [number, number] = [9.9937, 53.5503];
  const SCHWERIN: [number, number] = [11.4012, 53.6355];
  const asked = () => page.waitForRequest("**/api/traffic/v1/summary?*");

  await page.goto(`/#map=12/${HAMBURG[1]}/${HAMBURG[0]}`);
  await mapReady(page);
  const card = page.locator(".area-card");
  await expect(card.locator(".area-name")).toHaveText("Hamburg", { timeout: 20_000 });
  await expect(card.locator(".area-traffic")).toContainText("1 jam · 2 closures");
  // both names known from here on: the card names a place as soon as the map settles there
  await jumpTo(page, SCHWERIN);
  await expect(card.locator(".area-name")).toHaveText("Schwerin", { timeout: 20_000 });
  await expect(card.locator(".area-traffic")).toContainText("1 accident");
  await jumpTo(page, HAMBURG);
  await expect(card.locator(".area-name")).toHaveText("Hamburg", { timeout: 20_000 });
  await expect(card.locator(".area-traffic")).toContainText("1 jam · 2 closures");

  // a pan within the town keeps its row while the new counts load: the card doesn't jump
  hold();
  let request = asked();
  await jumpTo(page, [HAMBURG[0] + 0.03, HAMBURG[1]]);
  await request;
  await expect(card.locator(".area-traffic")).toContainText("1 jam · 2 closures");

  // another town: its name at once (known), but not Hamburg's traffic under it
  request = asked();
  await jumpTo(page, SCHWERIN);
  await request;
  await expect(card.locator(".area-name")).toHaveText("Schwerin");
  await expect(card.locator(".area-traffic")).toHaveCount(0);
  release();
  await expect(card.locator(".area-traffic")).toContainText("1 accident");

  // the traffic view's list likewise: not Schwerin's report over Hamburg
  await card.locator(".area-traffic").click();
  const reports = page.locator(".area-reports");
  await expect(reports.getByRole("button")).toHaveCount(1);
  hold();
  request = asked();
  await jumpTo(page, HAMBURG);
  await request;
  await expect(reports.getByRole("button")).toHaveCount(0);
  release();
  await expect(reports.getByRole("button")).toHaveCount(2);
});
