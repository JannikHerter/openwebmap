import { expect, test } from "./fixtures.ts";

test.use({ permissions: [] });

test("a town start stays in town when the last walking stop is removed", async ({ page }) => {
  // The geocoder puts the municipal boundary first and calls the town a district.
  const town = { lon: 10.2774409, lat: 47.4104347 };
  const area = { lon: 10.311929, lat: 47.370854 };
  const inn = { lon: 10.305223, lat: 47.347422 };
  const valley = { lon: 10.297769, lat: 47.378268 };
  const common = { name: "Oberstdorf", countrycode: "DE" };
  // An old search result has the same id but still points to the boundary's centre.
  const old = {
    id: "R958128",
    name: common.name,
    kind: "city",
    category: "boundary=administrative",
    lngLat: [area.lon, area.lat],
  };
  const station = { id: "N2878674660", name: "Oberstdorf Bahnhof", lngLat: [10.27825, 47.4112728] };
  await page.addInitScript(
    (ps) => localStorage.setItem("owm:recent", JSON.stringify(ps)),
    [old, station],
  );
  const features = [
    {
      geometry: { coordinates: [area.lon, area.lat] },
      properties: {
        ...common,
        osm_type: "R",
        osm_id: 958128,
        osm_key: "boundary",
        osm_value: "administrative",
        type: "city",
        extent: [10.0829025, 47.4715831, 10.3892998, 47.2701114],
      },
    },
    {
      geometry: { coordinates: [town.lon, town.lat] },
      properties: {
        ...common,
        osm_type: "N",
        osm_id: 1580312096,
        osm_key: "place",
        osm_value: "town",
        type: "district",
        city: "Oberstdorf",
      },
    },
  ];
  await page.route("**/api/search/**", (route) => {
    const url = new URL(route.request().url());
    const text = url.pathname.endsWith("/api") && !url.searchParams.has("osm_tag");
    return route.fulfill({ json: { features: text ? features : [] } });
  });
  const walks: unknown[] = [];
  await page.route("**/api/route/route", (route) => {
    const body = route.request().postDataJSON();
    if (body.costing === "pedestrian") walks.push(body.locations);
    return route.abort();
  });
  await page.goto(
    "/?dir=10.311929,47.370854;10.305223,47.347422;10.297769,47.378268&names=Oberstdorf|Berggasthof+Spielmannsau|Trettachtal&mode=pedestrian#map=12/47.38/10.3",
  );
  // A named pin in a link stays where it was put until the user picks a search result.
  await expect.poll(() => walks.at(-1)).toMatchObject([area, inn, valley]);
  const start = page.getByRole("combobox", { name: "Start" });
  await start.fill("oberstdorf");
  await page
    .getByRole("option", { name: /Oberstdorf/ })
    .first()
    .click();
  await expect.poll(() => walks.at(-1)).toMatchObject([town, inn, valley]);
  await page.getByRole("button", { name: "Remove stop" }).last().click();
  await expect.poll(() => walks.at(-1)).toMatchObject([town, inn]);
  await expect(page.getByRole("combobox", { name: "Destination" })).toHaveValue(
    "Berggasthof Spielmannsau",
  );
});

test("removing an empty stop cancels the map click meant for it", async ({ page, isMobile }) => {
  // Keep both clicks over the Müggelsee, away from POIs. A route after removal would move the map.
  await page.route("**/api/route/route", (route) => route.abort());
  await page.goto(
    "/?dir=13.38,52.51;;13.41,52.54&names=Origin||Destination#map=16/52.4395/13.6460",
  );
  const stop = page.getByRole("combobox", { name: "Stop" });
  const destination = page.getByRole("combobox", { name: "Destination" });
  const map = page.getByRole("application", { name: "Map" });
  const position = isMobile ? { x: 120, y: 145 } : { x: 930, y: 330 };
  await expect(stop).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Click on the map to choose", pressed: false }),
  ).toHaveCount(3);

  const reverse = "**/api/search/reverse?*";
  await page.route(
    reverse,
    async (route) => {
      await page.getByRole("button", { name: "Remove stop" }).nth(1).click();
      await expect(stop).toHaveCount(0);
      await expect(destination).toHaveValue("Destination");
      await route.continue();
    },
    { times: 1 },
  );
  const reply = page.waitForResponse(reverse);
  await map.click({ position });
  await (await reply).finished();
  // Let React paint the result before checking that the destination stayed put.
  await page.evaluate(
    () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))),
  );
  await expect(destination).toHaveValue("Destination");

  await page.getByRole("button", { name: "Add stop" }).click();
  await expect(stop).toHaveValue("");
  await map.click({ position });
  await expect(stop).not.toHaveValue("");
  await expect(destination).toHaveValue("Destination");
});
