import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "./fixtures.ts";

test.use({ permissions: [] });

test("place time asks for one drive on demand and clears it when the user moves", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["geolocation"]);
  const bodies: unknown[] = [];
  const shape = encodePolyline(
    [
      [13.3694, 52.5251],
      [13.3777, 52.51627],
    ],
    6,
  );
  await page.route("**/api/route/route", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      json: { trip: { summary: { time: 565.554, length: 4.34 }, legs: [{ shape }] } },
    });
  });
  await page.goto("/?place=13.3777,52.51627&name=Brandenburg%20Gate");
  const card = page.locator(".place-header");
  const ask = card.getByRole("button", { name: "Time from my location · Car" });
  await expect(ask).toBeInViewport();
  expect(bodies).toHaveLength(0);
  await context.setGeolocation({ longitude: 13.3694, latitude: 52.5251 });
  await ask.click();
  await expect(card.getByRole("status")).toHaveText("Car · 9 min");
  expect(bodies[0]).toMatchObject({
    locations: [
      { lon: 13.3694, lat: 52.5251 },
      { lon: 13.3777, lat: 52.51627 },
    ],
    costing: "auto",
    date_time: { type: 0 },
    directions_type: "none",
  });
  await context.setGeolocation({ longitude: 13.38, latitude: 52.52 });
  await expect(ask).toBeVisible();
  expect(bodies).toHaveLength(1);
});

test("place time keeps Directions available without a location", async ({ page }) => {
  let requests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/route/route")) requests++;
  });
  await page.goto("/?place=13.3777,52.51627&name=Brandenburg%20Gate");
  const card = page.locator(".place-card");
  await card.getByRole("button", { name: /Time from my location/ }).click();
  await expect(card.locator(".place-time")).toContainText(
    "Your position can't be found right now.",
  );
  await expect(card.getByRole("button", { name: "Directions", exact: true })).toBeEnabled();
  expect(requests).toBe(0);
});
