// @vitest-environment page
import { expect, test } from "vitest";
import { act, openApp, type Routes, waitFor } from "../test/app.tsx";
import { BUILDINGS_3D_LAYER } from "./style.ts";
import { ABOVE_TREES, TREE_SOURCE, TREE_TILES } from "./trees.ts";

const CLOSE = "/#map=17.5/48.2/16.37";
const TILTED = `${CLOSE}/0/50`;
type App = Awaited<ReturnType<typeof openApp>>;

/** The app with a server that has trees (or answers `status`), and how often it was asked. */
async function open(url: string, stored: Record<string, unknown> = {}, status = 200) {
  let asked = 0;
  const routes: Routes = {
    [TREE_TILES]: () => {
      asked++;
      return new Response(null, { status });
    },
  };
  return { ...(await openApp(url, { routes, stored })), asked: () => asked };
}
const trees = ({ map }: Pick<App, "map">) =>
  map.layers.filter((l) => l.source === TREE_SOURCE).map((l) => l.id);
const settled = (app: Pick<App, "map">) => act(async () => app.map.settle());

test("trees are on the tilted map close up, under every street, and gone when it is flat", async () => {
  const app = await open(TILTED);
  await waitFor(() => expect(trees(app)).toEqual(["owm-tree-rows", "owm-trees"]));
  const order = app.map.getLayersOrder();
  expect(order.indexOf("owm-trees")).toBeLessThan(order.indexOf(ABOVE_TREES));
  expect(order.indexOf("owm-trees")).toBeLessThan(order.indexOf(BUILDINGS_3D_LAYER));
  for (const [i, id] of order.entries())
    if (/^roads_(path|minor|major|pedestrian)/.test(id))
      expect(order.indexOf("owm-trees"), id).toBeLessThan(i);
  await act(async () => void app.map.setPitch(0));
  await waitFor(() => expect(app.map.getSource(TREE_SOURCE)).toBeUndefined());
  expect(trees(app)).toEqual([]);
});

test.each([
  ["a flat map", CLOSE, {}],
  ["a map further out", "/#map=16.5/48.2/16.37/0/50", {}],
  ["aerial photos", TILTED, { "map-layers": { base: "satellite" } }],
  ["the 3D terrain", TILTED, { "map-layers": { base: "map", terrain: true } }],
  ["the lite map", TILTED, { "map-detail": "light" }],
])("%s asks for nothing of the trees", async (_, url, stored) => {
  const app = await open(url, stored);
  await settled(app);
  expect(app.asked()).toBe(0);
  expect(trees(app)).toEqual([]);
});

test("a server without the tiles has no trees, and is asked once", async () => {
  const app = await open(TILTED, {}, 404);
  await waitFor(() => expect(app.asked()).toBe(1));
  await act(async () => void app.map.setPitch(0));
  await act(async () => void app.map.setPitch(50));
  await settled(app);
  expect(app.asked()).toBe(1);
  expect(app.map.getSource(TREE_SOURCE)).toBeUndefined();
});

test("another look of the map keeps the trees under the streets", async () => {
  const app = await open(TILTED);
  await waitFor(() => expect(trees(app)).toHaveLength(2));
  // a style swap puts our overlays right below the labels (carryOverOverlays)
  await act(async () => {
    app.map.moveLayer("owm-trees");
    app.map.fire("styledata");
  });
  const order = app.map.getLayersOrder();
  expect(order.indexOf("owm-trees")).toBeLessThan(order.indexOf(ABOVE_TREES));
});
