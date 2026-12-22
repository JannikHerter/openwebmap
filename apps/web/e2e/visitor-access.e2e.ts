import { expect, test } from "./fixtures.ts";

test("the castle card shows the restriction and its source before opening directions", async ({
  page,
}) => {
  // What the search answers once an index has been built with the access tags.
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: {
        features: [
          {
            geometry: { coordinates: [9.5245157, 47.1395686] },
            properties: {
              name: "Vaduz Castle",
              osm_type: "R",
              osm_id: 1252853,
              osm_key: "historic",
              osm_value: "castle",
              extra: { access: "private", wikidata: "Q694782" },
            },
          },
        ],
      },
    }),
  );
  await page.goto(
    "/?place=9.524516,47.139569&name=Vaduz+Castle&osm=r1252853&cat=historic%3Dcastle",
  );
  const header = page.locator(".place-header");
  await expect(header).toContainText("Private access. Permission required.");
  const source = header.getByRole("link", { name: "OpenStreetMap" });
  await expect(source).toHaveAttribute("href", "https://www.openstreetmap.org/relation/1252853");
  await expect(source).toBeInViewport({ ratio: 1 });
});
