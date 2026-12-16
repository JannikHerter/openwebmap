import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "./fixtures.ts";

const coarse = { longitude: 6.99, latitude: 50.94, accuracy: 3_000 };
const start = { longitude: 6.9603, latitude: 50.9375, accuracy: 5 };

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
