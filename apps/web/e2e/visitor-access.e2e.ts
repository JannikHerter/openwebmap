import { expect, test } from "./fixtures.ts";

test("the castle card shows the restriction and its source before opening directions", async ({
  page,
}) => {
  // The current index has the Wikidata ID even without an access tag.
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
              extra: { wikidata: "Q694782" },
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
  await expect(header).toContainText("The castle is closed to visitors.");
  const source = header.getByRole("link", { name: "Liechtenstein Marketing" });
  await expect(source).toHaveAttribute(
    "href",
    /^https:\/\/en\.tourismus\.li\/map\/poi\/schloss-vaduz-/,
  );
  await expect(source).toBeInViewport({ ratio: 1 });
});
