// @vitest-environment page
import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { expect, test } from "vitest";
import {
  type App,
  act,
  box,
  button,
  click,
  type FakeFeature,
  fill,
  openApp,
  option,
  press,
  type Routes,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";

/** What the overlays do with the basemap's POIs and with clicks. */

const at = (zoom: number, [lon, lat]: [number, number]) => `/#map=${zoom}/${lat}/${lon}`;
const clickAt = ({ map }: App, spot: [number, number], type = "click") =>
  act(async () => map.pointer(type, spot));
const texts = (elements: HTMLElement[]) => elements.map((el) => el.textContent);

test("indoor maps show a floor picker where buildings have levels", async () => {
  const STATION: [number, number] = [13.3694, 52.525];
  const { map } = await openApp(at(17, STATION));
  Object.defineProperties(map.getCanvas(), {
    clientWidth: { value: map.width },
    clientHeight: { value: map.height },
  });
  const [lon, lat] = STATION;
  const room = (level: string, name: string): FakeFeature => ({
    layer: { id: "owm-indoor-hit" },
    source: "owm-overlays",
    sourceLayer: "indoor",
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [lon, lat],
          [lon + 0.0002, lat],
          [lon + 0.0002, lat + 0.0002],
          [lon, lat],
        ],
      ],
    },
    properties: { indoor: "room", level, name },
  });
  map.features = [room("-2", "Gleis 1"), room("0", "Bäckerei"), room("1", "Buchhandlung")];
  // Two rooms in the loaded tile are just outside the viewport (no hit layer).
  const { layer: _list, ...shop } = room("0;2", "Store");
  const { layer: _range, ...lift } = room("-2-3", "Lift");
  map.features.push(shop, lift);
  await click(button("Map layers"));
  await click(button("Indoor maps"));
  const picker = await screen.findByRole("group", { name: "Floor" });
  expect(texts(within(picker).getAllByRole("button"))).toEqual(["1", "0", "-2"]);

  const floor = (name: string) => click(within(picker).getByRole("button", { name }));
  const chosen = () => texts([...picker.querySelectorAll<HTMLElement>('[aria-pressed="true"]')]);
  // off the ground floor the street map underneath is dimmed, on it not
  const dim = () => map.getLayoutProperty("owm-indoor-dim", "visibility");
  const draws = (level: string | number) => {
    const filter = featureFilter(map.getFilter("owm-indoor-fill") as never, "layers[0].filter");
    return filter.filter({ zoom: 17 }, { type: 3, properties: { level }, geometry: [] } as never);
  };
  // the basemap doesn't know its shops' floors: those of the others hide (named before the
  // exceptions, the shops that are on this floor too)
  const pois = () => JSON.stringify(map.getFilter("pois")).split('["!",["match",["get","name"]')[0];
  expect(chosen()).toEqual(["0"]);
  expect(dim()).toBe("none");
  expect(draws(0)).toBe(true);
  // Ready to draw during a pan, without adding 2 and 3 to the picker.
  expect(draws("0;2")).toBe(true);
  expect(draws("-2-3")).toBe(true);
  expect(draws("1")).toBe(false);
  await waitFor(() => expect(pois()).toContain("Buchhandlung"));
  expect(pois()).not.toContain("Bäckerei");
  await floor("1");
  expect(chosen()).toEqual(["1"]);
  await waitFor(() => expect(dim()).toBe("visible"));
  expect(draws("1")).toBe(true);
  expect(draws("0")).toBe(false);
  expect(pois()).toContain("Bäckerei");
  expect(pois()).not.toContain("Buchhandlung");
  await floor("0");
  await waitFor(() => expect(dim()).toBe("none"));

  // Pan to a building with multi-floor rooms, still on the ground floor.
  map.features = [room("-2-1", "Lift"), room("-2--1", "Stairs"), room("0;1", "Books")];
  await act(async () => void map.fire("idle"));
  expect(texts(within(picker).getAllByRole("button"))).toEqual(["1", "0", "-1", "-2"]);
  expect(draws("-2-1")).toBe(true);
  expect(draws("-2--1")).toBe(false);
  expect(draws("0;1")).toBe(true);
  await floor("-1");
  expect(draws("-2-1")).toBe(true);
  expect(draws("-2--1")).toBe(true);
  expect(draws("0;1")).toBe(false);

  // one floor in view: nothing to pick, no shop to hide
  map.features = [room("0", "Bäckerei")];
  await act(async () => void map.fire("idle"));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Floor" })).toBeNull());
  expect(pois()).not.toContain("Buchhandlung");
});

test("a click on a public transport line names it, one on a stop on the line opens the stop", async () => {
  const NEUMARKT: [number, number] = [6.9455, 50.9365];
  const app = await openApp(at(15, NEUMARKT), { stored: { "map-layers": { transit: true } } });
  const { map, $, $$ } = app;
  await waitFor(() => expect(map.getLayer("owm-pt-urban")).toBeDefined());
  expect(map.getLayer("owm-pt-dim")).toBeDefined();
  const line = (properties: object): FakeFeature => ({
    layer: { id: "owm-pt-urban" },
    geometry: { type: "LineString", coordinates: [NEUMARKT, [6.95, 50.937]] },
    properties: { g: "urban", ...properties },
  });
  map.features = [
    line({ m: "tram", ref: "1", name: "1: Weiden West – Bensberg" }),
    line({ m: "light_rail", ref: "18", name: "<i>Stadtbahn</i> 18" }),
    line({ m: "tram", ref: "1", name: "1: Weiden West – Bensberg" }), // its other direction
    line({ m: "subway" }),
  ];
  await clickAt(app, NEUMARKT);
  expect(texts($$(".route-popup li"))).toEqual([
    "1: Weiden West – BensbergTram",
    "18 <i>Stadtbahn</i> 18Light rail",
    "Metro",
  ]);
  expect($(".place-card")).toBeNull();
  await click($(".maplibregl-popup-close-button"));

  // from zoom 16 the stops are drawn right on the track
  map.features.push({
    layer: { id: "pois" },
    id: 1,
    geometry: { type: "Point", coordinates: NEUMARKT },
    properties: { kind: "station", name: "Neumarkt" },
  });
  await clickAt(app, NEUMARKT);
  await waitFor(() => expect($(".place-card h2")?.textContent).toBe("Neumarkt"));
  expect($(".route-popup")).toBeNull();
});

test("a ferry line shows its refs or just its mode, and yields to Directions", async () => {
  const ij: [number, number] = [4.90021, 52.38099];
  const app = await openApp(at(14.4, ij), { stored: { "map-layers": { transit: true } } });
  const { map, $, $$ } = app;
  await waitFor(() => expect(map.getLayer("owm-pt-ferry")).toBeDefined());
  const ferry: FakeFeature = {
    layer: { id: "owm-pt-ferry" },
    geometry: { type: "LineString", coordinates: [ij, [4.901, 52.382]] },
    properties: { g: "ferry", refs: "F3", n: 1 },
  };
  map.features = [ferry];
  await clickAt(app, ij, "mousemove");
  expect(map.getCanvas().style.cursor).toBe("pointer");
  await clickAt(app, ij);
  expect(texts($$(".route-popup li"))).toEqual(["F3Ferry"]);
  expect($(".place-card")).toBeNull();
  await click($(".maplibregl-popup-close-button"));

  map.features = [{ ...ferry, properties: { g: "ferry", n: 1 } }];
  await clickAt(app, ij);
  expect(texts($$(".route-popup li"))).toEqual(["Ferry"]);
  await click($(".maplibregl-popup-close-button"));

  await click(button("Directions"));
  await clickAt(app, ij);
  expect($(".route-popup")).toBeNull();
  expect(screen.getAllByRole<HTMLInputElement>("combobox").map((i) => i.value)).toContain(
    "52.38099, 4.90021",
  );
});

test("a list or a place found by searching quiets the basemap's own POIs on every map look", async () => {
  const COLOGNE: [number, number] = [6.9603, 50.9375];
  const found = (type: string, name: string, id: object) => ({
    geometry: { type: "Point", coordinates: COLOGNE },
    properties: { ...id, osm_key: "amenity", osm_value: "restaurant", type, name },
  });
  const routes: Routes = {
    "/api/search/*": {
      type: "FeatureCollection",
      features: [
        found("house", "Früh", { osm_type: "N", osm_id: 1 }),
        found("city", "Köln", { osm_type: "N", osm_id: 2 }),
        found("other", "Päffgen", { extra: { "overture:id": "a-b" } }),
      ],
    },
  };
  const { map, $ } = await openApp(at(17, COLOGNE), { routes });
  // the part of the filter that leaves landmarks (and what else, by the case), in both layers
  const quiet = () =>
    ["pois", "pois_extra"].map(
      (id) =>
        /\["in",\["get","kind"\],\["literal",(\["(?:hospital|supermarket)"[^\]]*\])\]\]/.exec(
          JSON.stringify(map.getFilter(id)),
        )?.[1],
    );
  const landmarks = [expect.stringContaining('"station"'), expect.stringContaining('"station"')];
  const all = [undefined, undefined];
  const styleOfTransit = () => JSON.stringify(map.getFilter("pois")).includes('[">=",["zoom"],17]');
  expect(quiet()).toEqual(all);
  await click(button("Restaurants"));
  await waitFor(() => expect($(".category .list-item")).not.toBeNull());
  expect(quiet()).toEqual(landmarks);
  expect(quiet()[0]).not.toMatch(/bus_stop|museum/);

  // the transit map's style has its own POI filter: ours goes in again, and leaves the stops
  await click(button("Map layers"));
  await click(button("Public transport"));
  await waitFor(() => expect(styleOfTransit()).toBe(true));
  expect(quiet()).toEqual(landmarks);
  expect(quiet()[0]).toContain("bus_stop");
  await press("Escape");

  // a result's card keeps the map quiet, and the place's name next to its pin
  await click($(".category .list-item"));
  await waitFor(() => expect($(".place-card h2")?.textContent).toBe("Früh"));
  expect(quiet()).toEqual(landmarks);
  expect(JSON.stringify(map.getFilter("pois"))).toContain('["==",["get","name"],"Früh"]');

  // closed, ours leaves the transit map's filter, not the one from before
  await click(button("Back"));
  await waitFor(() => expect($(".category")).not.toBeNull());
  await click(button("Back"));
  await waitFor(() => expect(quiet()).toEqual(all));
  expect(styleOfTransit()).toBe(true);

  // the search: a single place, but not a town, whose places people want to see
  const search = "Search places and addresses";
  await fill(box(search), "Früh");
  await click(await option(/^Früh Restaurant/));
  await waitFor(() => expect(quiet()).toEqual(landmarks));
  expect(quiet()[0]).toContain('"museum"'); // more than with a list
  expect(quiet()[0]).not.toContain('"restaurant"');
  await fill(box(search), "Köln");
  await click(await option(/^Köln Restaurant/));
  await waitFor(() => expect(quiet()).toEqual(all));
  await fill(box(search), "Päffgen"); // one only Overture Maps has
  await click(await option(/^Päffgen Restaurant/));
  await waitFor(() => expect(quiet()).toEqual(landmarks));
});

test("a dropped pin's card shows the address its lookup found", async () => {
  const DOM: [number, number] = [6.9583, 50.9413];
  const app = await openApp(at(17, DOM), {
    routes: {
      "/api/search/reverse": (_, url) => ({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Point",
              coordinates: ["lon", "lat"].map((k) => Number(url.searchParams.get(k))),
            },
            properties: {
              ...{ type: "house", name: "Kölner Dom", street: "Domkloster", housenumber: "4" },
              ...{ postcode: "50667", city: "Köln", countrycode: "DE" },
            },
          },
        ],
      }),
    },
  });
  await clickAt(app, DOM, "contextmenu");
  await click(button("What's here?"));
  expect(app.$(".context-menu")).toBeNull();
  await waitFor(() =>
    expect(app.$(".place-details")?.textContent).toContain("Domkloster 4, 50667 Köln, Germany"),
  );
  expect(new URLSearchParams(location.search).get("place")).toBe("6.958300,50.941300");
});
