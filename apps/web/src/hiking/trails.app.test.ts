// @vitest-environment page
import { expect, test } from "vitest";
import { LABELS_START_LAYER } from "../map/style.ts";
import { act, button, click, openApp, type Routes, screen, waitFor } from "../test/app.tsx";

const TILES = "/tiles/trails.pmtiles";
const SOURCE = "owm-trails";
const AT: [number, number] = [11.4, 47.3];
const here: Routes = { [TILES]: () => new Response(null) };
const card = () => screen.queryByRole("region", { name: "Hiking routes" })?.textContent;

const open = (routes: Routes = here) =>
  openApp("/#map=14/47.3/11.4", { routes, stored: { "map-layers": { hiking: true } } });
type App = Awaited<ReturnType<typeof open>>;
const feature = (id: string, properties: object = {}, source = SOURCE) => ({
  layer: { id },
  source,
  geometry: /huts|places/.test(id)
    ? { type: "Point", coordinates: AT }
    : { type: "LineString", coordinates: [AT, [11.41, 47.31]] },
  properties: { ...properties },
});
const draw = ({ map }: App, ...features: ReturnType<typeof feature>[]) =>
  act(async () => {
    map.features = features;
    // their archives have answered
    for (const id of [SOURCE, "owm-overlays"]) {
      const source = map.getSource(id);
      if (source) source.tiles = [];
    }
    map.settle();
  });

test("the hiking map says how hard paths are, and what a missing line means", async () => {
  const app = await open();
  await waitFor(() => expect(app.map.getLayer("owm-trails-easy")).toBeDefined());
  // (a valley without a signed route: not "nothing here")
  await draw(app, feature("owm-trails-easy"));
  await waitFor(() => expect(card()).toContain("T2–T3 mountain hiking"));
  expect(card()).toContain("nobody has noted its difficulty");
  expect(card()).toContain("whether a hut is open");
  // too far out for them: only the routes
  await act(async () => {
    app.map.features = [feature("owm-routes-hiking", {}, "owm-overlays")];
    app.map.jumpTo({ zoom: 9 });
  });
  await waitFor(() => expect(card()).toContain("Regional route"));
  expect(card()).not.toContain("T2–T3");
  expect(card()).not.toContain("nobody has noted");
  // switched off: nothing of it stays
  await click(button("Map layers"));
  await click(button("Hiking routes"));
  await waitFor(() => expect(app.map.getSource(SOURCE)).toBeUndefined());
  expect(app.map.layers.filter((l) => l.source === SOURCE)).toEqual([]);
});

test("the paths are under the labels, the huts among the places of the map", async () => {
  const { map } = await open();
  await waitFor(() => expect(map.getLayer("owm-trails-huts")).toBeDefined());
  const at = (id: string) => map.layers.findIndex((l) => l.id === id);
  const inPlace = () => {
    expect(at("owm-trails-labels")).toBeLessThan(at("owm-routes-hiking"));
    expect(at("owm-trails-labels")).toBeLessThan(at(LABELS_START_LAYER));
    expect(at("owm-trails-places")).toBe(at("pois") + 1);
    expect(at("owm-trails-huts")).toBe(at("pois") + 2);
  };
  inPlace();
  // whatever else is switched on
  await click(button("Map layers"));
  await click(button("Public transport"));
  await waitFor(() => expect(at("owm-pt-rail")).toBeGreaterThan(0));
  inPlace();
});

test("nobody loads them who hasn't switched the hiking map on", async () => {
  const { map, requests } = await openApp("/#map=14/47.3/11.4", { routes: here });
  await act(async () => map.settle());
  expect(requests.filter(({ url }) => url.endsWith(TILES))).toEqual([]);
  expect(map.getSource(SOURCE)).toBeUndefined();
});

test("a tap says in words how hard a path is, and what else is there", async () => {
  const app = await open();
  await waitFor(() => expect(app.map.getLayer("owm-trails-hit")).toBeDefined());
  const line = (properties: object) => feature("owm-trails-hit", properties);
  const place = (properties: object) => feature("owm-trails-places", properties);
  const popup = async (...features: ReturnType<typeof feature>[]) => {
    app.map.features = features;
    await act(async () => void app.map.pointer("click", AT));
    return app
      .$$(".route-popup li")
      .map((li) => [...li.childNodes].map((n) => n.textContent).join(" | "));
  };
  expect(
    await popup(
      line({ grade: 1, route: 2 }),
      line({ grade: 3, faint: 1, ropes: 1, closed: 1 }),
      line({ ferrata: 1, name: "Seebener Klettersteig", scale: "K5", grade: 6 }),
      line({ ferrata: 1 }),
    ),
  ).toMatchInlineSnapshot(`
    [
      "T1 · Hiking | ",
      "T3 · Demanding mountain hiking | with ropes, rungs or ladders · hard to find in places · closed at certain times",
      "Seebener Klettersteig | Via ferrata · K5 · T6 · Difficult alpine hiking",
      "Via ferrata | ",
      "There can be exposed, steep places: for experienced, sure-footed people.",
    ]
  `);
  expect(
    await popup(
      place({ kind: "drinking_water", spring: 1, seasonal: 1 }),
      place({ kind: "drinking_water", name: "St. Wendelin" }),
      place({ kind: "shelter" }),
    ),
  ).toMatchInlineSnapshot(`
    [
      "Spring with drinking water | not all year round",
      "St. Wendelin | Drinking water",
      "Shelter | ",
    ]
  `);
  expect(app.$(".place-card")).toBeNull();
});

test("a hut opens the card of a place", async () => {
  const app = await open();
  await waitFor(() => expect(app.map.getLayer("owm-trails-huts")).toBeDefined());
  app.map.features = [
    feature("owm-trails-huts", { kind: "alpine_hut", name: "Pfeishütte" }),
    feature("owm-trails-hit", { grade: 2 }),
    // (most huts are on a signed route)
    feature("owm-routes-hiking", { route: "hiking", name: "Adlerweg", id: 5 }, "owm-overlays"),
  ];
  await act(async () => void app.map.pointer("click", AT));
  await waitFor(() => expect(app.$(".place-card")?.textContent).toContain("Pfeishütte"));
  expect(app.$(".route-popup")).toBeNull();
});

test("a server without the tiles: the hiking routes are as before", async () => {
  const app = await open({});
  await draw(app, feature("owm-routes-hiking", {}, "owm-overlays"));
  await waitFor(() => expect(card()).toContain("Local route"));
  expect(card()).not.toContain("T1");
  expect(card()).not.toContain("nobody has noted");
  expect(app.map.getSource(SOURCE)).toBeUndefined();
});
