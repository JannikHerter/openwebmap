import { expect, test } from "./fixtures.ts";

test("opening everything inside a venue scrolls its card, not the app around it", async ({
  page,
  isMobile,
}) => {
  // In a short desktop window the new rows can push the whole search field out of the card.
  if (!isMobile) await page.setViewportSize({ width: 1024, height: 360 });
  const features = Array.from({ length: 30 }, (_, i) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [4.885, 52.36] },
    properties: {
      osm_type: "N",
      osm_id: i + 1,
      osm_key: "amenity",
      osm_value: "cafe",
      name: `Café ${i + 1}`,
    },
  }));
  await page.route("**/api/search/inside?*", (route) =>
    route.fulfill({
      json: { features, venue: { bbox: [4.8834, 52.3589, 4.8866, 52.3608], parts: 1 } },
    }),
  );
  // On a shared link the directory can arrive before the venue's own details.
  let release = () => {};
  const details = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/places/v1/**", async (route) => {
    await details;
    return route.abort();
  });
  await page.route("**/api/search/api?*", async (route) => {
    await details;
    const museum = {
      geometry: { type: "Point", coordinates: [4.88504, 52.359843] },
      properties: {
        osm_type: "W",
        osm_id: 29989787,
        osm_key: "tourism",
        osm_value: "museum",
        name: "Rijksmuseum",
        extra: {
          fee: "yes",
          website: "https://museum.example/",
          phone: "+31 20 555 1234; +31 20 555 1235",
          email: "info@museum.example",
        },
      },
    };
    return route.fulfill({ json: { features: [museum] } });
  });
  await page.goto("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum");
  const section = page.locator(".at-this-place");
  await section.getByRole("button", { name: "View all (30)" }).click();
  const search = section.getByRole("searchbox", { name: "Search by name here" });
  await expect(search).toBeInViewport({ ratio: 1 });
  release();
  await expect(page.getByRole("link", { name: "info@museum.example" })).toBeAttached();
  await expect(search).toBeInViewport({ ratio: 1 });
  const appScroll = await section.evaluate((el) => {
    let moved = 0;
    for (let n = el.closest(".panel-body")?.parentElement; n; n = n.parentElement)
      moved += n.scrollTop;
    return moved;
  });
  expect(appScroll).toBe(0);
});
