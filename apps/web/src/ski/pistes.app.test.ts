// @vitest-environment page
import { expect, test } from "vitest";
import { act, button, click, openApp, type Routes, screen, waitFor } from "../test/app.tsx";

const TILES = "/tiles/pistes.pmtiles";
const SOURCE = "owm-pistes";
const LECH: [number, number] = [10.14, 47.21];
const VIEW = "/#map=14/47.21/10.14";
const here: Routes = { [TILES]: () => new Response(null) };
const card = () => screen.queryByRole("region", { name: "Ski pistes" })?.textContent;

const open = (layers: object, routes: Routes = here) =>
  openApp(VIEW, { routes, stored: { "map-layers": layers } });
type App = Awaited<ReturnType<typeof open>>;
const feature = (id: string, properties: object) => ({
  layer: { id },
  source: SOURCE,
  geometry: { type: "LineString", coordinates: [LECH, [10.15, 47.22]] },
  properties: { ...properties },
});
const tap = async ({ map, $$ }: App, ...features: ReturnType<typeof feature>[]) => {
  map.features = features;
  await act(async () => void map.pointer("click", LECH));
  return $$(".route-popup li").map((li) => li.textContent);
};

test("the layer says what it doesn't know where it is switched on", async () => {
  const { map } = await open({});
  await click(button("Map layers"));
  await click(button("Ski pistes"));
  await waitFor(() => expect(map.getLayer("owm-pistes-downhill")).toBeDefined());
  expect(map.getLayer("owm-lifts")).toBeDefined();
  expect(card()).toContain("not whether they are open, groomed or safe");
  expect(card()).toContain("nothing about avalanche danger");
  await click(button("Ski pistes"));
  await waitFor(() => expect(map.getSource(SOURCE)).toBeUndefined());
  expect(map.layers.filter((l) => l.source === SOURCE)).toEqual([]);
});

test("a tap names a piste and its difficulty, one on a tour says that it isn't secured", async () => {
  const app = await open({ pistes: true });
  await waitFor(() => expect(app.map.getLayer("owm-pistes-downhill")).toBeDefined());
  const slope = { kind: "downhill", level: 3, name: "<b>Schlegelkopf</b>", ref: "36" };
  // (the fake map calls once per layer, MapLibre once for all of them)
  const texts = await tap(
    app,
    feature("owm-pistes-casing", slope),
    feature("owm-pistes-casing", slope),
    feature("owm-pistes-casing", { kind: "downhill", level: 2, novice: 1 }),
    feature("owm-pistes-casing", { kind: "nordic", style: "both", lit: 1 }),
    feature("owm-pistes-casing", { kind: "offpiste", level: 4, name: "Langer Zug" }),
  );
  expect(texts).toEqual([
    "36 <b>Schlegelkopf</b>Ski piste · Medium",
    "Ski pisteVery easy",
    "Cross-country trailDifficulty unknown · classic and skating · lit in the evening",
    "Langer ZugOff-piste descent",
    expect.stringContaining("not whether they are open, groomed or safe"),
    "Don’t expect it to be groomed, checked or secured.",
  ]);
  expect(app.$(".place-card")).toBeNull();
});

test("the hiking map has the lifts that carry walkers, and no pistes", async () => {
  const app = await open({ hiking: true });
  await waitFor(() => expect(app.map.getLayer("owm-lifts")).toBeDefined());
  expect(app.map.getLayer("owm-pistes-downhill")).toBeUndefined();
  expect(app.map.getLayer("owm-pistes-drag-lifts")).toBeUndefined();
  expect(card()).toBeUndefined();
  const lift = { kind: "gondola", name: "Oberlechbahn", seats: 8, minutes: 5 };
  expect(await tap(app, feature("owm-lifts-ticks", lift))).toEqual([
    "OberlechbahnGondola lift · Places per cabin or chair: 8 · 5 min",
    "Ask the operator whether it is running.",
  ]);
  // its line is explained where one is in view
  app.map.features = [feature("owm-lifts", lift), feature("owm-routes-hiking", {})];
  await act(async () => app.map.settle());
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "Hiking routes" }).textContent).toContain("Lift"),
  );
});

test("a server without the tiles: the layer says so, and the hiking map is as before", async () => {
  const older: Routes = { [TILES]: () => new Response(null, { status: 404 }) };
  const { map } = await open({ pistes: true, hiking: true }, older);
  await waitFor(() => expect(card()).toContain("No data for this area yet"));
  expect(map.getSource(SOURCE)).toBeUndefined();
  expect(map.getLayer("owm-routes-hiking")).toBeDefined();
});

test("a server that doesn't answer is asked again", async () => {
  let status = 503;
  const { map } = await open({ pistes: true }, { [TILES]: () => new Response(null, { status }) });
  await waitFor(() => expect(card()).toContain("Can't be loaded right now"));
  status = 200;
  await click(button("Try again"));
  await waitFor(() => expect(map.getLayer("owm-pistes-downhill")).toBeDefined());
});
