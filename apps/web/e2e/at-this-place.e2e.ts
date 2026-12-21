import { viewFromHash } from "../src/embed/params.ts";
import { expect, test } from "./fixtures.ts";

/**
 * "At this place": the shops and services inside a venue on its card. The geocoder's answer
 * is given here (its /inside needs the venue outlines, which a stack may not have yet).
 */
const feature = (
  id: number,
  name: string,
  key: string,
  value: string,
  extra = {},
  at = [4.885, 52.36],
) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: at },
  properties: { osm_type: "N", osm_id: id, osm_key: key, osm_value: value, name, extra },
});

const INSIDE = {
  type: "FeatureCollection",
  features: [
    feature(1, "Rijks", "amenity", "restaurant", { level: "0" }, [4.884, 52.3604]),
    feature(2, "Rijksshop", "shop", "gift", { level: "-1", opening_hours: "Mo-Su 00:00-24:00" }),
    feature(3, "Het Café", "amenity", "cafe", { level: "1" }),
    feature(4, "Coffee Corner", "amenity", "cafe"),
    feature(5, "Bibliotheek", "amenity", "library", { level: "0;1" }),
    feature(6, "Teekenschool", "amenity", "arts_centre", { level: "0" }),
  ],
  venue: {
    osm: "W29989787",
    name: "Rijksmuseum",
    bbox: [4.8834, 52.3589, 4.8866, 52.3608],
    parts: 1,
  },
};

test("a museum's card lists what's inside it, by floor, with the floor plan", async ({
  page,
  devBuild,
}) => {
  let asked: URL | undefined;
  await page.route("**/api/search/inside?*", (route) => {
    asked = new URL(route.request().url());
    return route.fulfill({ json: INSIDE });
  });
  await page.goto("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum");
  const section = page.locator(".at-this-place");
  await expect(section.getByRole("heading", { name: "At this place" })).toBeVisible();
  expect(asked?.searchParams.get("osm")).toBe("W29989787");
  expect(asked?.searchParams.get("osm_key")).toBe("tourism");
  // the first four, most important first, with kind and floor; open now from the hours
  const items = section.locator(".list-item");
  await expect(items).toHaveCount(4);
  await expect(items.nth(1)).toContainText("Rijksshop");
  await expect(items.nth(1)).toContainText("Floor -1");
  await expect(items.nth(1)).toContainText("Open now");

  // all of them, by floor: -1, 0, 1, then the ones without a floor
  await section.getByRole("button", { name: "View all (6)" }).click();
  await expect(items).toHaveCount(6);
  await expect(section.locator("h4")).toHaveText([
    "Floor -1",
    "Floor 0",
    "Floor 1",
    "Floor not mapped",
  ]);

  // a floor on the indoor map: the layer on, zoomed in far enough for the floor picker, the
  // floor's places in the middle (not the venue's box: an airport's spans its terminals)
  await section.getByRole("button", { name: "Floor plan" }).nth(1).click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("owm:map-layers") ?? ""))
    .toContain('"indoor":true');
  // Only the dev build exposes MapLibre. In production the URL gives the view after each move.
  const view = async () => {
    if (!devBuild) return viewFromHash(new URL(page.url()).hash);
    return page.evaluate(() => {
      const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
      return { zoom: map.getZoom(), center: map.getCenter().toArray() };
    });
  };
  await expect.poll(async () => (await view())?.zoom ?? 0).toBeGreaterThanOrEqual(17);
  await expect
    .poll(async () => {
      const center = (await view())?.center;
      return (
        center && Math.abs(center[0] - 4.8845) < 0.0001 && Math.abs(center[1] - 52.3602) < 0.0001
      );
    })
    .toBe(true);

  // a place in the list opens its own card
  await items.filter({ hasText: "Het Café" }).click();
  await expect(page.locator(".place-card h2")).toHaveText("Het Café");
});

test("the zoo's limited access stays separate from accessible toilets inside", async ({ page }) => {
  const zoo = feature(42, "Zoo", "tourism", "zoo", {
    wheelchair: "limited",
    "wheelchair:description": "Use the side gate",
  });
  await page.route("**/api/search/api?*", (route) => route.fulfill({ json: { features: [zoo] } }));
  await page.route("**/api/search/inside?*", (route) =>
    route.fulfill({
      json: {
        venue: { ...INSIDE.venue, osm: "N42", name: "Zoo" },
        features: [
          feature(1, "Aquarium", "tourism", "aquarium", { "toilets:wheelchair": "yes" }),
          feature(2, "West WC", "amenity", "toilets", { wheelchair: "no" }),
          feature(3, "Café", "amenity", "cafe", { wheelchair: "yes" }),
          feature(4, "Shop", "shop", "gift", { "toilets:wheelchair": "limited" }),
          feature(5, "East WC", "amenity", "toilets", { wheelchair: "yes" }),
          feature(6, "Kiosk", "shop", "kiosk", { "toilets:wheelchair": "yes" }),
          feature(7, "Bistro", "amenity", "restaurant", { "toilets:wheelchair": "yes" }),
        ],
      },
    }),
  );
  await page.goto("/?place=4.885,52.36&name=Zoo&osm=n42&cat=tourism%3Dzoo");
  const section = page.getByRole("region", { name: "Accessibility" });
  await expect(section).toContainText("Wheelchair access: limited");
  await expect(section).toContainText("Use the side gate");
  await expect(section.getByRole("button")).toHaveText([
    "Accessible toilet at East WC",
    "Accessible toilet at Aquarium",
    "Accessible toilet at Kiosk",
    "View all (4)",
  ]);
  const more = section.getByRole("button", { name: "View all (4)" });
  await expect(more).toHaveAccessibleDescription("Accessibility");
  await more.click();
  await expect(section.getByRole("button", { name: "Accessible toilet at Bistro" })).toBeVisible();
  await section.getByRole("button", { name: "Accessible toilet at East WC" }).click();
  await expect(page.locator(".place-card h2")).toHaveText("East WC");
  await expect(section).toContainText("Wheelchair access to toilets: yes");
  await expect(section.getByRole("button")).toHaveCount(0);
  await expect(section).not.toContainText("Use the side gate");
});

test("a venue search combines name and category and survives Back from a result", async ({
  page,
}) => {
  // One OSM object with two tags comes back twice: neither row may outlive a filter.
  const fountain = ["tourism=artwork", "amenity=fountain"].map((tag) => {
    const [key = "", value = ""] = tag.split("=");
    return feature(7, "Triton", key, value, { level: "0" });
  });
  const inside = { ...INSIDE, features: [...fountain, ...INSIDE.features] };
  let requests = 0;
  await page.route("**/api/search/inside?*", (route) => {
    requests++;
    return route.fulfill({ json: inside });
  });
  await page.goto("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum");
  const section = page.locator(".at-this-place");
  await section.getByRole("button", { name: "View all (8)" }).click();
  const before = requests;
  const search = section.getByRole("searchbox", { name: "Search by name here" });
  const food = section.getByRole("button", { name: "Food and drink" });
  const names = section.locator(".result-name");
  await search.fill("school");
  await expect(names).toHaveText(["Teekenschool"]);
  await food.click();
  await expect(section.getByRole("status")).toHaveText("No results");
  await search.clear();
  await expect(names).toHaveText(["Rijks", "Het Café", "Coffee Corner"]);
  await search.fill("cafe");
  await expect(names).toHaveText(["Het Café"]);
  await expect(section.locator("h4")).toHaveText(["Floor 1"]);
  expect(requests).toBe(before);
  await names.click();
  await expect(page.locator(".place-card h2")).toHaveText("Het Café");
  await page.locator(".search-bar").getByRole("button", { name: "Back" }).click();
  await expect(page.locator(".place-card h2")).toHaveText("Rijksmuseum");
  await expect(search).toHaveValue("cafe");
  await expect(food).toHaveAttribute("aria-pressed", "true");
  await expect(names).toHaveText(["Het Café"]);
  await expect(search).toBeInViewport();
  // opening the list scrolls the card, not the app around it
  const appScroll = await section.evaluate((el) => {
    let moved = 0;
    for (let n = el.closest(".panel-body")?.parentElement; n; n = n.parentElement)
      moved += n.scrollTop;
    return moved;
  });
  expect(appScroll).toBe(0);
});

test("no section for a place that isn't a venue, or when the geocoder can't answer", async ({
  page,
}) => {
  let asked = 0;
  await page.route("**/api/search/inside?*", (route) => {
    asked++;
    return route.fulfill({ status: 404, body: "not found" });
  });
  await page.goto("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum");
  await expect(page.locator(".place-card h2")).toHaveText("Rijksmuseum");
  // (React's development mode runs the effect twice: one aborted request more)
  await expect.poll(() => asked).toBeGreaterThan(0);
  await expect(page.locator(".at-this-place")).toHaveCount(0);
  const before = asked;
  await page.goto("/?place=6.951,50.9401&name=Caf%C3%A9&osm=n42&cat=amenity%3Dcafe");
  await expect(page.locator(".place-card h2")).toHaveText("Café");
  await page.waitForTimeout(500);
  expect(asked).toBe(before);
});
