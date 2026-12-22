import { expect, test } from "./fixtures.ts";

test("opening everything inside a venue scrolls its card, not the app around it", async ({
  page,
}) => {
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
  await page.goto("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum");
  const section = page.locator(".at-this-place");
  await section.getByRole("button", { name: "View all (30)" }).click();
  await expect(section.getByRole("searchbox", { name: "Search by name here" })).toBeInViewport();
  const appScroll = await section.evaluate((el) => {
    let moved = 0;
    for (let n = el.closest(".panel-body")?.parentElement; n; n = n.parentElement)
      moved += n.scrollTop;
    return moved;
  });
  expect(appScroll).toBe(0);
});
