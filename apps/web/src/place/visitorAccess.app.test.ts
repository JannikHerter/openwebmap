// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { openApp, screen, within } from "../test/app.tsx";

test("a private castle's card says so, with its source, before the way there", async () => {
  await openApp("/?place=9.524516,47.139569&name=Vaduz+Castle&osm=r1252853&cat=historic%3Dcastle", {
    routes: {
      // what the search answers once an index has been built with the access tags
      "/api/search/api": {
        features: [
          {
            geometry: { coordinates: [9.5245157, 47.1395686] },
            properties: {
              name: "Vaduz Castle",
              osm_type: "R",
              osm_id: 1252853,
              osm_key: "historic",
              osm_value: "castle",
              extra: { access: "private" },
            },
          },
        ],
      },
    },
  });
  const notice = await screen.findByText(/Private access\. Permission required\./);
  expect(notice.querySelector("a")?.href).toBe("https://www.openstreetmap.org/relation/1252853");
  const card = within(screen.getByRole("article", { name: "Vaduz Castle" }));
  const directions = card.getByRole("button", { name: "Directions" });
  expect(notice.compareDocumentPosition(directions)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});
