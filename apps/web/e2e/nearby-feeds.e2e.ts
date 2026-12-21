import { expect, mapIdle, type Page, type Route, test } from "./fixtures.ts";

const lon = 6.958;
const lat = 50.941;
const start = `/#map=16/${lat}/${lon}`;

function osm(
  id: number,
  name: string,
  kind: string,
  offset: number,
  extra: Record<string, string> = {},
) {
  return {
    geometry: { coordinates: [lon, lat + offset] },
    properties: { osm_type: "N", osm_id: id, osm_key: "amenity", osm_value: kind, name, extra },
  };
}

/** Leave each feed in flight until the test has used the list. No live operator calls. */
async function nearby(page: Page, features: ReturnType<typeof osm>[]) {
  const feeds: Record<"charging" | "fuel" | "parking", Route[]> = {
    charging: [],
    fuel: [],
    parking: [],
  };
  const extras: string[] = [];
  await page.route("**/api/search/reverse?*", (route) => {
    const tags = new URL(route.request().url()).searchParams.getAll("osm_tag");
    const found = features.filter((p) => tags.includes(`amenity:${p.properties.osm_value}`));
    return route.fulfill({ json: { features: found } });
  });
  await page.route("**/api/places/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/places/v1/".length);
    if (path === "charging" || path === "fuel" || path === "parking") {
      feeds[path].push(route);
      return;
    }
    if (path === "reviews/summary" || path === "media") {
      extras.push(path);
      return route.fulfill({ json: { photos: [], summary: "By the market", summaries: [] } });
    }
    return route.fulfill({ status: 503 });
  });
  await page.goto(start);
  return { ...feeds, extras };
}

async function request(calls: Route[], index = 0): Promise<Route> {
  await expect.poll(() => calls.length).toBe(index + 1);
  const call = calls[index];
  if (!call) throw new Error("Missing feed request");
  return call;
}

const garage = osm(1, "Market P2", "parking", 0.0015, { opening_hours: "24/7" });
const sites = [
  { id: "rdw:1", name: "Market P1", source: "rdw", lngLat: [lon, lat], free: 8 },
  { id: "rdw:2", name: "Market P2", source: "rdw", lngLat: [lon, lat + 0.0015], free: 5 },
];

test("a Nearby pin opens its car park while the feed is pending and reuses the answer", async ({
  page,
  devBuild,
  isMobile,
}) => {
  test.skip(!devBuild, "needs window.__owmMap to hit the rendered pin");
  const { parking } = await nearby(page, [garage]);
  await mapIdle(page);
  await page.getByRole("button", { name: "Parking", exact: true }).click();
  const area = await request(parking);
  await expect(page.locator(".category .result-name")).toHaveText("Market P2");
  await mapIdle(page);
  const point = await page.evaluate(
    ([x, y]: [number, number]) => {
      const m = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      const pt = m.project([x, y]);
      const pin = m.queryRenderedFeatures(pt, { layers: ["owm-nearby-dots"] })[0];
      const box = m.getCanvas().getBoundingClientRect();
      return { x: box.x + pt.x, y: box.y + pt.y, id: pin?.properties.id };
    },
    [lon, lat + 0.0015] as [number, number],
  );
  expect(point.id).toBe("N1");
  if (isMobile) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  await expect(page.locator(".place-card h2")).toHaveText("Market P2");
  await area.fulfill({ json: { sites } });
  await expect(page.locator(".parking-info")).toContainText("5 spaces free");
  expect(parking).toHaveLength(1);
});

test("closer car parks cannot move a row under a press, and Back returns to it", async ({
  page,
  devBuild,
}) => {
  const { parking } = await nearby(page, [garage]);
  await page.getByRole("button", { name: "Parking", exact: true }).click();
  const area = await request(parking);
  const row = page.locator(".category .list-item").first();
  await expect(row).toContainText("Market P2");
  await row.hover();
  await page.mouse.down();
  const others = Array.from({ length: 120 }, (_, i) => ({
    id: `rdw:r${i}`,
    name: `River Garage ${i}`,
    lngLat: [lon + (i + 1) / 30000, lat],
    source: "rdw",
    free: i,
  }));
  const received = page.waitForResponse(area.request().url());
  await area.fulfill({ json: { sites: [...sites, ...others] } });
  await (await received).finished();
  if (devBuild) await mapIdle(page);
  await expect(row).toContainText("Market P2");
  await page.mouse.up();
  await expect(page.locator(".place-card h2")).toHaveText("Market P2");
  await expect(page.locator(".parking-info")).toContainText("5 spaces free");
  await page.goBack();
  await expect(page.locator(".category .charging-badge")).toHaveCount(others.length + sites.length);
  const selected = page.locator(".category .list-item").filter({ hasText: "Market P2" });
  await expect(selected).toBeInViewport();
  expect(parking).toHaveLength(1);
});

const station = (id: string, offset: number, available: number) => ({
  id,
  source: "ndw",
  name: id,
  lngLat: [lon, lat + offset],
  address: `Station Road ${id}`,
  connectors: [{ plug: "ccs", powerKw: 100, dc: true, total: 4, available }],
});

function capped(...locations: ReturnType<typeof station>[]) {
  return [
    ...locations,
    ...Array.from({ length: 500 - locations.length }, (_, i) => ({
      ...station(String(i), 0, 1),
      lngLat: [lon + 0.24, lat + 0.16], // corner of the box, outside the 20 km radius
    })),
  ];
}

test("an early charging card still gets its own lookup after a truncated answer", async ({
  page,
}) => {
  const { charging } = await nearby(page, [osm(2, "West", "charging_station", 0.0015)]);
  await page.getByRole("button", { name: "Charging", exact: true }).click();
  const area = await request(charging);
  await page.locator(".category .list-item").click();
  await expect(page.locator(".place-card h2")).toHaveText("West");
  expect(charging).toHaveLength(1);
  await area.fulfill({ json: { locations: capped(), fetched: {} } });
  const card = await request(charging, 1);
  expect(card.request().url()).not.toBe(area.request().url());
  const west = {
    ...station("West", 0.0015, 0),
    source: "ecomovement",
    connectors: [{ plug: "type2", powerKw: 22, dc: false, total: 2 }],
  };
  await card.fulfill({ json: { locations: [west], fetched: {} } });
  const plugs = page.getByRole("region", { name: "Charge points" });
  await expect(plugs).toContainText("22 kW");
  await expect(plugs).toContainText("Eco-Movement (CC BY 4.0)");
  expect(charging).toHaveLength(2);
});

test("a full charging feed adds rows and addresses but the visible box decides live counts", async ({
  page,
}) => {
  const features = [
    osm(2, "West", "charging_station", 0.004, { "socket:type2": "1" }),
    osm(1, "East", "charging_station", 0.0015, { "socket:type2_combo": "1", wikidata: "Q1" }),
  ];
  const { charging, parking, fuel, extras } = await nearby(page, features);
  await page.getByRole("button", { name: "Charging", exact: true }).click();
  const area = await request(charging);
  const names = page.locator(".category .result-name");
  const badges = page.locator(".category .charging-badge");
  await expect(names).toHaveText(["East", "West"]);
  await page.getByRole("button", { name: "CCS", exact: true }).click();
  await expect(names).toHaveText(["East"]);
  await expect(badges).toHaveCount(0);
  expect(extras).toEqual([]);
  expect(charging).toHaveLength(1);
  // The wide reply was cut off. A smaller area can have other stations and newer counts.
  const locations = capped(station("Middle", 0, 3), station("East", 0.0015, 4));
  await area.fulfill({ json: { locations, fetched: {} } });
  const counts = await request(charging, 1);
  expect(counts.request().url()).not.toBe(area.request().url());
  await expect(names).toHaveText(["Middle", "East"]);
  await expect(page.locator(".category .result-address")).toHaveText([
    /Station Road Middle/,
    /Station Road East/,
  ]);
  await expect(badges).toHaveCount(0);
  await expect(page.locator(".category .charging-source")).toContainText("NDW (DOT-NL)");
  await counts.fulfill({
    json: { locations: [station("East", 0.0015, 1), station("Middle", 0, 2)], fetched: {} },
  });
  await expect(badges).toHaveText(["2 of 4 free", "1 of 4 free"]);
  expect(charging).toHaveLength(2);
  expect(extras.sort()).toEqual(["media", "reviews/summary"]);
  // The old matches must disappear immediately when the set to match changes.
  await page.getByRole("button", { name: "CCS", exact: true }).click();
  const all = await request(charging, 2);
  await expect(names).toHaveText(["Middle", "East", "West"]);
  await expect(badges).toHaveCount(0);
  await all.fulfill({ json: { locations: [station("West", 0.004, 3)], fetched: {} } });
  await expect(badges).toHaveText(["3 of 4 free"]);
  await expect(page.locator(".category .list-item").last()).toContainText("3 of 4 free");
  // Keep the data on rows that stay while another category is added at the same centre.
  await page.getByRole("button", { name: "Parking", exact: true }).click();
  const fresh = await request(charging, 3);
  await expect(page.locator(".category .place-list")).toHaveAttribute("aria-busy", "true");
  await expect(names).toHaveText(["Middle", "East", "West"]);
  await expect(page.locator(".category .result-address").nth(1)).toContainText("Station Road East");
  await expect(badges).toHaveText(["3 of 4 free"]);
  await expect(page.locator(".category .result-summary")).toHaveText("By the market");
  // Same final station ids, but only Middle now has a live count.
  await fresh.fulfill({ json: { locations: [station("Middle", 0, 1)], fetched: {} } });
  await (await request(parking)).fulfill({ json: { sites: [] } });
  await expect(badges).toHaveText(["1 of 4 free"]);
  await expect(page.locator(".category .list-item").first()).toContainText("1 of 4 free");
  await expect(page.locator(".category")).not.toContainText("Station Road East");
  // The geocoder's next 50 include a station previously supplied only by the feed.
  features.push(osm(3, "Middle OSM", "charging_station", 0.0007));
  await page.getByRole("button", { name: "Gas stations", exact: true }).click();
  const gas = await request(fuel);
  await expect(names).toHaveText(["Middle OSM", "East", "West"]);
  await gas.fulfill({ json: { stations: [], max: [] } });
  await expect(page.locator(".category .place-list")).toHaveAttribute("aria-busy", "false");
  await expect(names).toHaveText(["Middle OSM", "East", "West"]);
});

test("open now replaces a pending lookup and a late answer respects the user's zoom", async ({
  page,
  devBuild,
  isMobile,
}) => {
  test.skip(!devBuild, "needs window.__owmMap to check the camera");
  const { parking } = await nearby(page, [
    garage,
    osm(2, "Closed", "parking", 0.001, { opening_hours: "off" }),
    osm(3, "Far away", "parking", 0.02, { opening_hours: "24/7" }),
  ]);
  await mapIdle(page);
  const map = await page.evaluateHandle(
    () => (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap,
  );
  await page.getByRole("button", { name: "Parking", exact: true }).click();
  const old = await request(parking);
  const names = page.locator(".category .result-name");
  await expect(names).toHaveText(["Closed", "Market P2", "Far away"]);
  const cancelled = page.waitForEvent("requestfailed", (r) => r === old.request());
  await page.getByRole("button", { name: "Open now", exact: true }).click();
  const current = await request(parking, 1);
  await cancelled;
  await expect(names).toHaveText(["Market P2", "Far away"]);
  expect(await map.evaluate((m) => m.getZoom())).toBeCloseTo(16);
  // The phone layout has no zoom buttons beside the sheet.
  if (isMobile) await page.locator(".maplibregl-canvas").press("=");
  else await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await mapIdle(page);
  await current.fulfill({ json: { sites } });
  await expect(page.locator(".category .charging-badge")).toHaveText("5 spaces free");
  await expect(names).toHaveText(["Market P2", "Far away"]);
  await mapIdle(page);
  expect(await map.evaluate((m) => m.getZoom())).toBeCloseTo(17);
  expect(parking).toHaveLength(2);
});

test("the app's own camera moves during a lookup don't keep the results out of view", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap to move the camera");
  const { parking } = await nearby(page, [garage]);
  await mapIdle(page);
  await page.getByRole("button", { name: "Parking", exact: true }).click();
  const area = await request(parking);
  await expect(page.locator(".category .result-name")).toHaveText("Market P2");
  // Like the locate button following a new position, or the map following a live share.
  await page.evaluate(
    ([x, y]: [number, number]) => {
      const m = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      m.flyTo({ center: [x + 0.05, y], duration: 200 }, { geolocateSource: true });
    },
    [lon, lat] as [number, number],
  );
  await mapIdle(page);
  const inView = () =>
    page.evaluate(
      ([x, y]: [number, number]) => {
        const m = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
        return m.getBounds().contains([x, y]);
      },
      [lon, lat + 0.0015] as [number, number],
    );
  expect(await inView()).toBe(false);
  await area.fulfill({ json: { sites } });
  await expect(page.locator(".category .charging-badge")).toHaveCount(2);
  await mapIdle(page);
  expect(await inView()).toBe(true);
});

test("the same chargers keep their counts until a new search has newer ones", async ({ page }) => {
  const open = { opening_hours: "24/7" };
  const { charging } = await nearby(page, [
    osm(1, "East", "charging_station", 0.0015, open),
    osm(2, "West", "charging_station", 0.004, open),
  ]);
  await page.getByRole("button", { name: "Charging", exact: true }).click();
  const cut = { json: { locations: capped(), fetched: {} } };
  await (await request(charging)).fulfill(cut);
  // Truncated as well, so the next lookup can't reuse it.
  const counts = (east: number, west: number) => ({
    json: {
      locations: capped(station("East", 0.0015, east), station("West", 0.004, west)),
      fetched: {},
    },
  });
  await (await request(charging, 1)).fulfill(counts(1, 2));
  const badges = page.locator(".category .charging-badge");
  await expect(badges).toHaveText(["1 of 4 free", "2 of 4 free"]);
  await page.getByRole("button", { name: "Open now", exact: true }).click();
  await (await request(charging, 2)).fulfill(cut);
  // The new list is there and asks for its counts, for the stations it had before.
  const newer = await request(charging, 3);
  await expect(page.locator(".category .place-list")).toHaveAttribute("aria-busy", "false");
  await expect(badges).toHaveText(["1 of 4 free", "2 of 4 free"]);
  await newer.fulfill(counts(3, 4));
  await expect(badges).toHaveText(["3 of 4 free", "4 of 4 free"]);
});

test("a failed feed leaves the OSM places and the other feed's stations intact", async ({
  page,
  devBuild,
}) => {
  const { parking, fuel } = await nearby(page, [garage, osm(2, "West Fuel", "fuel", 0.005)]);
  await page.getByRole("button", { name: "Parking", exact: true }).click();
  await request(parking);
  await page.getByRole("button", { name: "Gas stations", exact: true }).click();
  const parks = await request(parking, 1);
  const stations = await request(fuel);
  const names = page.locator(".category .result-name");
  await expect(names).toHaveText(["Market P2", "West Fuel"]);
  // Closing a phone keyboard resizes the map. The final fit must still bring West into view.
  const size = page.viewportSize();
  if (devBuild && size) {
    await page.setViewportSize({ ...size, height: size.height + 80 });
    await mapIdle(page);
  }
  await stations.fulfill({ status: 503 });
  await parks.fulfill({ json: { sites } });
  await expect(names).toHaveText(["Market P1", "Market P2", "West Fuel"]);
  await expect(page.locator(".category .charging-badge")).toHaveText([
    "8 spaces free",
    "5 spaces free",
  ]);
  // A failed answer isn't cached. The ordinary prices lookup may still succeed.
  const prices = await request(fuel, 1);
  expect(prices.request().url()).not.toBe(stations.request().url());
  await prices.fulfill({ status: 503 });
  await expect(page.locator(".category .list-item").last()).toContainText("West Fuel");
  await expect(page.locator(".category .status.error")).toHaveCount(0);
  if (devBuild && size) {
    await mapIdle(page);
    const zoom = await page.evaluate(() =>
      (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap.getZoom(),
    );
    expect(zoom).toBeLessThan(16);
  }
});

test("feed-only gas stations appear without a false empty state and sort by price", async ({
  page,
}) => {
  const { fuel } = await nearby(page, []);
  await page.getByRole("button", { name: "Gas stations", exact: true }).click();
  const area = await request(fuel);
  await expect(page.getByText("Searching…", { exact: true })).toBeVisible();
  await expect(page.getByText(/Nothing found in this area/)).toHaveCount(0);
  const station = {
    name: "Market Fuel",
    id: "mtsk:1",
    lngLat: [lon, lat],
    prices: { e10: 1.777 },
    address: "Market Street 1",
  };
  const cheaper = {
    ...station,
    name: "East Fuel",
    id: "mtsk:2",
    lngLat: [lon + 0.01, lat],
    prices: { e10: 1.699 },
    address: "East Street 1",
  };
  await area.fulfill({ json: { stations: [cheaper, station], max: [] } });
  const row = page.locator(".category .list-item").first();
  await expect(row).toContainText("Market Fuel");
  await expect(row).toContainText("Market Street 1");
  await expect(row).toContainText("Super E10 1.777 €");
  await expect(page.locator(".fuel-source")).toContainText("MTS-K");
  await page.getByRole("button", { name: "Cheapest first", exact: true }).click();
  await expect(row).toContainText("East Fuel");
  await expect(row).toContainText("Super E10 1.699 €");
  expect(fuel).toHaveLength(1);
});
