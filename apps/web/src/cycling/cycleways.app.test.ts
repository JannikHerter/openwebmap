// @vitest-environment page
import { expect, test } from "vitest";
import { act, button, click, openApp, type Routes, screen, waitFor } from "../test/app.tsx";

const TILES = "/tiles/cycleways.pmtiles";
const SOURCE = "owm-cycleways";
const AT: [number, number] = [4.9, 52.37];
const here: Routes = { [TILES]: () => new Response(null) };
const card = () => screen.queryByRole("region", { name: "Cycle routes" })?.textContent;

const open = (routes: Routes = here, zoom = 14) =>
  openApp(`/#map=${zoom}/52.37/4.9`, { routes, stored: { "map-layers": { cycling: true } } });
type App = Awaited<ReturnType<typeof open>>;
const feature = (id: string, source = SOURCE, properties: object = {}) => ({
  layer: { id },
  source,
  geometry: { type: "LineString", coordinates: [AT, [4.91, 52.38]] },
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

test("the map of the cycle routes has the tracks and lanes, and says what a missing line means", async () => {
  const app = await open();
  await waitFor(() => expect(app.map.getLayer("owm-cycleways-track")).toBeDefined());
  // (a town without a signed route: not "nothing here")
  await draw(app, feature("owm-cycleways-track"));
  await waitFor(() => expect(card()).toContain("Cycle track, apart from cars"));
  expect(card()).toContain("Main road with none of these");
  expect(card()).toContain("nobody has mapped");
  // too far out for them: only the routes
  await act(async () => {
    app.map.features = [feature("owm-routes-cycling", "owm-overlays")];
    app.map.jumpTo({ zoom: 9 });
  });
  await waitFor(() => expect(card()).toContain("Regional route"));
  expect(card()).not.toContain("Cycle track");
  expect(card()).not.toContain("nobody has mapped");
  // switched off: nothing of it stays
  await click(button("Map layers"));
  await click(button("Cycle routes"));
  await waitFor(() => expect(app.map.getSource(SOURCE)).toBeUndefined());
  expect(app.map.layers.filter((l) => l.source === SOURCE)).toEqual([]);
});

test("the signed routes stay above them, whatever else is switched on", async () => {
  const { map } = await open();
  await waitFor(() => expect(map.getLayer("owm-cycleways-none")).toBeDefined());
  const at = (id: string) => map.layers.findIndex((l) => l.id === id);
  const under = () =>
    expect(at("owm-cycleways-none")).toBe(
      map.layers.findIndex((l) => l.id.startsWith("owm-routes-")) - 1,
    );
  under();
  await click(button("Map layers"));
  await click(button("Terrain"));
  await waitFor(() => expect(at("owm-hillshade")).toBeGreaterThan(0));
  under();
  await click(button("Hiking routes"));
  await waitFor(() => expect(at("owm-routes-hiking")).toBeGreaterThan(0));
  under();
});

test("nobody loads them who hasn't switched the cycling map on", async () => {
  const { map, requests } = await openApp("/#map=14/52.37/4.9", { routes: here });
  await act(async () => map.settle());
  expect(requests.filter(({ url }) => url.endsWith(TILES))).toEqual([]);
  expect(map.getSource(SOURCE)).toBeUndefined();
});

test("a tap says in words what is there for bikes", async () => {
  const app = await open();
  await waitFor(() => expect(app.map.getLayer("owm-cycleways-hit")).toBeDefined());
  const line = (properties: object) => feature("owm-cycleways-hit", SOURCE, properties);
  app.map.features = [
    line({ kind: "track", route: 3 }),
    line({ kind: "lane", own: 1, against: 1 }),
    line({ kind: "advisory", both: 1 }),
    line({ kind: "street" }),
    line({ kind: "none", signs: 1 }),
  ];
  await act(async () => void app.map.pointer("click", AT));
  expect(app.$$(".route-popup li").map((li) => li.textContent)).toMatchInlineSnapshot(`
    [
      "Cycle track, apart from cars",
      "Painted cycle lanefor bikes only · against the one-way street",
      "Painted cycle lane that cars may use tooon both sides",
      "Cycle street",
      "No cycle track or laneonly bike symbols on the road",
      "Cars may be allowed too.",
    ]
  `);
  expect(app.$(".place-card")).toBeNull();
});

test("a server without the tiles: the cycle routes are as before", async () => {
  const app = await open({});
  await draw(app, feature("owm-routes-cycling", "owm-overlays"));
  await waitFor(() => expect(card()).toContain("Local route"));
  expect(card()).not.toContain("Cycle track");
  expect(card()).not.toContain("nobody has mapped");
  expect(app.map.getSource(SOURCE)).toBeUndefined();
});

test("tiles that can't be loaded don't look like streets without a track", async () => {
  let status = 503;
  const app = await open({ [TILES]: () => new Response(null, { status }) });
  await draw(app, feature("owm-routes-cycling", "owm-overlays"));
  await waitFor(() => expect(card()).toContain("Can't be loaded right now"));
  status = 200;
  await click(button("Try again"));
  await waitFor(() => expect(app.map.getLayer("owm-cycleways-track")).toBeDefined());
});
