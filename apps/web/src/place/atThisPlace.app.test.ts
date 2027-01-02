// @vitest-environment page
import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { expect, test, vi } from "vitest";
import { act, button, click, fill, openApp, screen, tick, waitFor, within } from "../test/app.tsx";

/** "At this place": the shops and services inside a venue on its card. */

const feature = (
  id: number,
  name: string,
  key: string,
  value: string,
  extra: Record<string, string> = {},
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
const MUSEUM = "/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum";
const INSIDE_API = "/api/search/inside";

test("the card and directory refresh when each place closes and on return", async () => {
  const museum = feature(29989787, "Rijksmuseum", "tourism", "museum", {
    opening_hours: "09:00-18:00",
  });
  museum.properties.osm_type = "W";
  const shop = feature(2, "Rijksshop", "shop", "gift", { opening_hours: "09:00-18:01; PH off" });
  const { $, $$, asked } = await openApp(MUSEUM, {
    now: "2026-12-19T16:59:00Z", // 17:59 in Amsterdam
    timeZone: "America/New_York",
    routes: {
      "/api/search/api": { features: [museum] },
      [INSIDE_API]: { ...INSIDE, features: [shop] },
    },
  });
  const states = () =>
    $$(".oh-state, .at-this-place .result-open").map((el) => el.textContent.split(" · ")[0]);
  await waitFor(() => expect(states()).toEqual(["Open now", "Open now"]));
  const requests = asked("/api/search/*").length;
  await click($(".oh-week summary"));
  await tick(60_000);
  expect(states()).toEqual(["Closed", "Open now"]);
  await tick(60_000);
  expect(states()).toEqual(["Closed", "Closed"]);
  expect($<HTMLDetailsElement>(".oh-week")?.open).toBe(true);

  const hidden = vi.spyOn(document, "hidden", "get");
  const visible = (shown: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!shown);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await visible(false);
  vi.setSystemTime(new Date("2026-12-20T08:01:00Z")); // next morning, 09:01
  await visible(true);
  expect(states()).toEqual(["Open now", "Open now"]);
  expect($(".oh-week .today th")?.textContent).toBe("Sun");
  expect(asked("/api/search/*")).toHaveLength(requests);
});

test("a museum's card lists what's inside it, by floor, with the floor plan", async () => {
  const { asked, map, $, $$ } = await openApp(MUSEUM, {
    now: "2026-03-10T12:00:00Z",
    routes: { [INSIDE_API]: INSIDE },
  });
  await screen.findByRole("heading", { name: "At this place" });
  const query = asked(INSIDE_API)[0]?.searchParams;
  expect(query?.get("osm")).toBe("W29989787");
  expect(query?.get("osm_key")).toBe("tourism");
  // the first four, most important first, with kind and floor; open now from the hours
  const items = () => $$(".at-this-place .list-item");
  expect(items()).toHaveLength(4);
  await waitFor(() => expect(items()[1]?.textContent).toMatch(/Rijksshop.*Floor -1.*Open now/));

  // all of them, by floor: -1, 0, 1, then the ones without a floor
  await click(button("View all (6)"));
  expect(items()).toHaveLength(6);
  expect($$(".at-this-place h4").map((h) => h.textContent)).toEqual([
    "Floor -1",
    "Floor 0",
    "Floor 1",
    "Floor not mapped",
  ]);

  // a floor on the indoor map: the layer on, zoomed in far enough for the floor picker, the
  // floor's places in the middle (not the venue's box: an airport's spans its terminals)
  await tick(200); // the camera has settled on the card's pin (Markers.tsx)
  // The card requests a basement floor before the picker has loaded for the first time.
  Object.defineProperties(map.getCanvas(), {
    clientWidth: { value: map.width },
    clientHeight: { value: map.height },
  });
  map.features = [
    {
      layer: { id: "owm-indoor-hit" },
      source: "owm-overlays",
      sourceLayer: "indoor",
      geometry: { type: "Point", coordinates: [4.885, 52.36] },
      properties: { indoor: "corridor", level: "-1-1" },
    },
  ];
  await click(screen.getAllByRole("button", { name: "Floor plan" })[0]);
  const picker = await screen.findByRole("group", { name: "Floor" });
  expect(within(picker).getByRole("button", { pressed: true }).textContent).toBe("-1");
  await click(screen.getAllByRole("button", { name: "Floor plan" })[1]);
  expect(JSON.parse(localStorage.getItem("owm:map-layers") ?? "{}")).toMatchObject({
    indoor: true,
  });
  expect(map.getZoom()).toBeGreaterThanOrEqual(17);
  expect(map.getCenter().lng).toBeCloseTo(4.8845, 4);
  expect(map.getCenter().lat).toBeCloseTo(52.3602, 4);

  // a place in the list opens its own card
  await click(items().find((item) => item.textContent.includes("Het Café")));
  expect($(".place-card h2")?.textContent).toBe("Het Café");
});

test("a filtered floor plan still uses the whole directory for shops without rooms", async () => {
  const bar = feature(11833268403, "Café", "amenity", "bar", { level: "0;1" });
  const features = [
    ...INSIDE.features,
    bar,
    { ...bar, properties: { ...bar.properties, osm_key: "shop", osm_value: "bookmaker" } },
    feature(11833268404, "Café", "amenity", "bar", { level: "-1" }),
    feature(11833268405, "Café", "amenity", "bar"),
  ];
  const { map, asked, $ } = await openApp(MUSEUM, {
    now: "2026-03-10T12:00:00Z",
    routes: { [INSIDE_API]: { ...INSIDE, features } },
  });
  Object.defineProperties(map.getCanvas(), {
    clientWidth: { value: map.width },
    clientHeight: { value: map.height },
  });
  map.features = ["-1", "0", "1"].map((level) => ({
    layer: { id: "owm-indoor-hit" },
    source: "owm-overlays",
    sourceLayer: "indoor",
    geometry: { type: "Point", coordinates: [4.885, 52.36] },
    properties: { indoor: "corridor", level },
  }));
  await click(await screen.findByRole("button", { name: "View all (10)" }));
  const before = asked(INSIDE_API).length;
  await fill(screen.getByRole("searchbox", { name: "Search by name here" }), "Rijksshop");
  await tick(200);
  await click(button("Floor plan"));
  const picker = await screen.findByRole("group", { name: "Floor" });
  const visible = () => {
    const filter = featureFilter(map.getFilter("pois"), "layers[0].filter");
    return [17604019312819, 17604019312820, 17604019312821].map((id) =>
      filter.filter({ zoom: 19 }, {
        type: 1,
        id,
        properties: { kind: "bar", name: "Café" },
        geometry: [],
      } as never),
    );
  };
  await waitFor(() => expect(visible()).toEqual([false, true, true]));
  for (const name of ["0", "1"]) {
    await click(within(picker).getByRole("button", { name }));
    expect(visible()).toEqual([true, false, true]);
  }
  expect(asked(INSIDE_API)).toHaveLength(before);
  // Opening the shop leaves the directory. Its filters must leave with it.
  await click($(".at-this-place .list-item"));
  await waitFor(() => expect(visible()).toEqual([true, true, true]));
});

test("a venue search combines name and category and survives Back from a result", async () => {
  // One OSM object with two tags comes back twice: neither row may outlive a filter.
  const fountain = [
    feature(7, "Triton", "tourism", "artwork", { level: "0" }),
    feature(7, "Triton", "amenity", "fountain", { level: "0" }),
  ];
  const { asked, $, $$ } = await openApp(MUSEUM, {
    routes: { [INSIDE_API]: { ...INSIDE, features: [...fountain, ...INSIDE.features] } },
  });
  await click(await screen.findByRole("button", { name: "View all (8)" }));
  const before = asked(INSIDE_API).length;
  const search = () =>
    screen.getByRole<HTMLInputElement>("searchbox", { name: "Search by name here" });
  const names = () => $$(".at-this-place .result-name").map((n) => n.textContent);
  await fill(search(), "school");
  expect(names()).toEqual(["Teekenschool"]);
  await click(button("Food and drink"));
  expect(names()).toEqual([]);
  expect($(".at-this-place [role=status]")?.textContent).toBe("No results");
  await fill(search(), "");
  expect(names()).toEqual(["Rijks", "Het Café", "Coffee Corner"]);
  await fill(search(), "cafe");
  expect(names()).toEqual(["Het Café"]);
  expect($$(".at-this-place h4").map((h) => h.textContent)).toEqual(["Floor 1"]);
  expect(asked(INSIDE_API)).toHaveLength(before);
  expect(location.href).not.toContain("cafe");

  await click($(".at-this-place .list-item"));
  expect($(".place-card h2")?.textContent).toBe("Het Café");
  await click($(".search-bar button[aria-label=Back]"));
  await waitFor(() => expect($(".place-card h2")?.textContent).toBe("Rijksmuseum"));
  await waitFor(() => expect(search().value).toBe("cafe"));
  expect(button(/Food and drink/).getAttribute("aria-pressed")).toBe("true");
  expect(names()).toEqual(["Het Café"]);
});

test("the zoo's limited access stays separate from accessible toilets inside", async () => {
  const zoo = feature(42, "Zoo", "tourism", "zoo", {
    wheelchair: "limited",
    "wheelchair:description": "Use the side gate",
  });
  const { $ } = await openApp("/?place=4.885,52.36&name=Zoo&osm=n42&cat=tourism%3Dzoo", {
    routes: {
      "/api/search/api": { features: [zoo] },
      [INSIDE_API]: {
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
    },
  });
  const section = () => screen.getByRole("region", { name: "Accessibility" });
  const links = () => within(section()).queryAllByRole("button");
  await waitFor(() =>
    expect(links().map((b) => b.textContent)).toEqual([
      "Accessible toilet at East WC",
      "Accessible toilet at Aquarium",
      "Accessible toilet at Kiosk",
      "View all (4)",
    ]),
  );
  await waitFor(() => expect(section().textContent).toContain("Wheelchair access: limited"));
  expect(section().textContent).toContain("Use the side gate");
  await click(screen.getByRole("button", { name: "View all (4)", description: "Accessibility" }));
  button("Accessible toilet at Bistro");
  await click(button("Accessible toilet at East WC"));
  expect($(".place-card h2")?.textContent).toBe("East WC");
  await waitFor(() => expect(section().textContent).toContain("Wheelchair access to toilets: yes"));
  expect(links()).toEqual([]);
  expect(section().textContent).not.toContain("Use the side gate");
});

test("no section when the geocoder can't answer, no question for a place that isn't a venue", async () => {
  const refused = { [INSIDE_API]: () => new Response("not found", { status: 404 }) };
  const museum = await openApp(MUSEUM, { routes: refused });
  await waitFor(() => expect(museum.asked(INSIDE_API)).not.toEqual([]));
  await screen.findByRole("article", { name: "Rijksmuseum" });
  expect(museum.$(".at-this-place")).toBeNull();

  const cafe = await openApp("/?place=6.951,50.9401&name=Caf%C3%A9&osm=n42&cat=amenity%3Dcafe", {
    routes: refused,
  });
  await screen.findByRole("article", { name: "Café" });
  // its details are asked for in the same step as a venue's places
  await waitFor(() => expect(cafe.asked("/api/search/api")).not.toEqual([]));
  expect(cafe.asked(INSIDE_API)).toEqual([]);
});
