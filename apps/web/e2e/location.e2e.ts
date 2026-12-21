import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "./fixtures.ts";

const coarse = { longitude: 6.99, latitude: 50.94, accuracy: 3_000 };
const start = { longitude: 6.9603, latitude: 50.9375, accuracy: 5 };

test("the blue dot shares only the fix at the tap, separately from live sharing", async ({
  page,
  context,
  isMobile,
}, testInfo) => {
  await context.setGeolocation({ longitude: 6.131898, latitude: 49.6116, accuracy: 5 });
  const requests: URL[] = [];
  await page.route("**/api/search/reverse?*", (route) => {
    const url = new URL(route.request().url());
    // radius 3: the start screen's area card asks for the town at the map's rounded centre
    if (url.searchParams.get("radius") !== "3") requests.push(url);
    return route.fulfill({
      json: {
        features: [
          {
            geometry: { coordinates: [6.132, 49.6118] },
            properties: { type: "street", name: "Rue du Marché-aux-Herbes", city: "Luxembourg" },
          },
        ],
      },
    });
  });
  const shared: ShareData[] = [];
  const copied: string[] = [];
  await page.exposeFunction("recordShare", (data: ShareData) => shared.push(data));
  await page.exposeFunction("recordCopy", (url: string) => copied.push(url));
  await page.clock.install();
  await page.goto("/?simulate=1#map=15/49.6116/6.1319");
  await page.evaluate((mobile) => {
    const record = window as unknown as {
      recordShare: Navigator["share"];
      recordCopy: Clipboard["writeText"];
    };
    Object.defineProperty(navigator, "share", {
      value: mobile
        ? async (data: ShareData) => {
            await record.recordShare(data);
            throw new DOMException("Cancelled", "AbortError");
          }
        : undefined,
    });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: record.recordCopy } });
  }, isMobile);
  await expect(page.locator(".maplibregl-ctrl-geolocate")).toBeEnabled();
  await page.getByRole("button", { name: "Show my location" }).click();
  const dot = page.getByRole("button", { name: "Your location", exact: true });
  if (isMobile) await dot.tap();
  else await dot.click();
  const dialog = page.getByRole("dialog", { name: "Your location" });
  await expect(dialog).toContainText("49.611600, 6.131898");
  expect(requests).toHaveLength(0);
  await context.setGeolocation(coarse);
  await expect(page.locator(".location-accuracy")).toHaveText("±3 km");
  await dialog.getByRole("button", { name: "Look up address on the server" }).click();
  await expect(dialog).toContainText("Rue du Marché-aux-Herbes, Luxembourg");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get("lon")).toBe("6.131898");
  expect(requests[0]?.searchParams.get("lat")).toBe("49.611600");
  await page.screenshot({ path: testInfo.outputPath("location.png") });
  const url = `${new URL(page.url()).origin}/?place=6.131898,49.611600`;
  if (isMobile) {
    await dialog.getByRole("button", { name: "Share this location once" }).click();
    await expect.poll(() => shared).toEqual([{ url }]);
  } else {
    await dialog.getByRole("button", { name: "Copy link to this location" }).click();
    await expect(dialog.getByText("Link copied")).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Live location" }).click();
  await expect(dialog.getByRole("button", { name: "Start sharing" })).toBeVisible();
  expect(copied).toEqual(isMobile ? [] : [url]);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".place-card")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("place")).toBe(false);
  // a browser may send no position while the device stands still: a later tap asks for one
  await page.clock.fastForward(61_000);
  await dot.press("Enter");
  await expect(dialog).toContainText("50.940000, 6.990000");
});

test("Your location waits for a better route start than the first coarse position", async ({
  page,
  context,
}) => {
  await context.setGeolocation(coarse);
  const starts: number[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/route/route"))
      starts.push(request.postDataJSON().locations[0].lon);
  });
  await page.goto("/?dir=;6.7735,51.2277&names=|Düsseldorf&mode=auto");
  await page.getByRole("combobox", { name: "Start", exact: true }).click();
  await page.getByRole("option", { name: "Your location" }).click();
  await expect(page.getByText("Waiting for a GPS signal…")).toBeVisible();
  await context.setGeolocation(start);
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
  expect(starts[0]).toBe(start.longitude);
});

test("guidance ignores coarse positions and follows real turns through arrival", async ({
  page,
  context,
}) => {
  await context.setGeolocation(coarse);
  // A traffic alert can cover the label on a phone. It waits for both events and flow.
  await page.route(
    (url) =>
      url.pathname === "/api/traffic/v1/events" || url.pathname.startsWith("/api/traffic/v1/flow/"),
    (route) => route.fulfill({ status: 503 }),
  );
  // The comparison without traffic can finish first. Its summary has no turns.
  const response = page.waitForResponse((r) => {
    if (!r.ok() || !r.url().endsWith("/api/route/route")) return false;
    const body = r.request().postDataJSON();
    return body.costing === "auto" && body.directions_type !== "none";
  });
  await page.goto("/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto");
  const leg = (await (await response).json()).trip.legs[0];
  const shape = decodePolyline(leg.shape, 6);
  const moveTo = async (index: number) => {
    const point = shape[index];
    if (!point) throw new Error(`No route point at ${index}`);
    const [longitude, latitude] = point;
    await context.setGeolocation({ longitude, latitude, accuracy: 5 });
  };
  const begin = page.getByRole("button", { name: "Start", exact: true });
  await expect(begin).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Show my location" }).click();
  await expect(page.locator(".location-accuracy")).toHaveText("±3 km");
  await expect(page.locator(".traffic-alert")).toBeVisible();
  await page.locator(".location-accuracy").click({ trial: true });
  const dot = page.locator(".maplibregl-user-location-dot");
  await expect(dot).toBeVisible();
  await expect
    .poll(async () => {
      const marker = await dot.boundingBox();
      const sheet = await page.locator(".directions-panel").boundingBox();
      if (!marker || !sheet) return false;
      return marker.y + marker.height < sheet.y || marker.x > sheet.x + sheet.width;
    })
    .toBe(true);
  await begin.click();
  await expect(page.locator(".navigation")).toBeVisible();
  await expect(page.locator(".maplibregl-user-location-dot")).toHaveCount(0);
  await context.setGeolocation({ ...coarse, longitude: 6.99001 });
  const waiting = page.locator(".nav-gps");
  const turn = page.locator(".nav-main");
  await expect(waiting).toContainText("Waiting for a GPS signal");
  await expect(page.locator(".nav-position")).toHaveCount(0);
  await moveTo(0);
  await expect(page.locator(".nav-distance")).toBeVisible();
  const first = (await turn.textContent()) ?? "";
  await context.setGeolocation(coarse);
  await expect(waiting).toContainText("Waiting for a GPS signal");
  await expect(page.locator(".nav-distance")).toBeHidden();
  await expect(turn).toContainText(first);
  await moveTo(leg.maneuvers[1].begin_shape_index + 1);
  await expect(waiting).toBeHidden();
  await expect(page.locator(".nav-distance")).toBeVisible();
  await expect(turn).not.toHaveText(first);
  await moveTo(shape.length - 1);
  await expect(turn).toHaveText("You have arrived");
});
