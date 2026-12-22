import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "./fixtures.ts";

test("a named stop changes active guidance only on Add stop, and driving closes search", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 560 });
  await page.route(/\/api\/search\/(api|brand)\?/, (request) =>
    request.fulfill({
      json: {
        features: [
          {
            geometry: { type: "Point", coordinates: [7.001, 50.96] },
            properties: { name: "Cafe Roma", osm_type: "N", osm_id: 1, city: "Cologne" },
          },
        ],
      },
    }),
  );
  const detours: number[][] = [];
  await page.route("**/api/route/route", (request) => {
    const { locations } = request.request().postDataJSON();
    const via = locations.length === 3;
    if (via) detours.push(locations.map((p: { lat: number }) => p.lat));
    const time = via ? 900 : 600;
    const shape = encodePolyline(
      [
        [7, 50.94],
        [7, 50.96],
        [7, 50.98],
      ],
      6,
    );
    const maneuvers = [
      {
        type: 1,
        instruction: "Drive north",
        begin_shape_index: 0,
        end_shape_index: 1,
        length: 2.22,
        time: 300,
      },
      {
        type: 15,
        instruction: via ? "Turn towards the cafe" : "Turn left",
        begin_shape_index: 1,
        end_shape_index: 2,
        length: 2.22,
        time: time - 300,
      },
    ];
    return request.fulfill({
      json: { trip: { summary: { length: 4.44, time }, legs: [{ shape, maneuvers }] } },
    });
  });
  await page.goto("/?dir=7,50.94;7,50.98&names=Start|Destination&mode=auto");
  const gps = await page.evaluateHandle(() => {
    let send: (speed: number) => void;
    navigator.geolocation.watchPosition = (fix) => {
      send = (speed) =>
        fix({
          timestamp: Date.now(),
          coords: { latitude: 50.94, longitude: 7, speed, accuracy: 3 },
        } as GeolocationPosition);
      send(0);
      return 1;
    };
    return (speed: number) => send(speed);
  });
  await page.locator(".start-button").click({ timeout: 20000 });
  const button = page.getByRole("button", { name: "Search along route" });
  const dialog = page.getByRole("dialog", { name: "Search along route" });
  const search = async () => {
    await button.click();
    await dialog.getByRole("searchbox").fill("Cafe Roma");
    await dialog.getByRole("searchbox").press("Enter");
    await expect(dialog.getByRole("article")).toContainText("Cafe Roma");
    await expect(dialog).toContainText("+5 min");
  };
  await search();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".nav-main")).toContainText("Turn left");
  await button.click();
  await gps.evaluate((send) => send(10));
  await expect(dialog).toBeHidden();
  await expect(button).toBeHidden();
  await gps.evaluate((send) => send(0));
  await search();
  await dialog.getByRole("button", { name: "Add stop" }).click();
  await expect(page.locator(".nav-main")).toContainText("Turn towards the cafe");
  expect(detours).toEqual([
    [50.94, 50.96, 50.98],
    [50.94, 50.96, 50.98],
  ]);
});
