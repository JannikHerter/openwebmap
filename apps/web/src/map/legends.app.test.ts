// @vitest-environment page
import { expect, test } from "vitest";
import {
  type AppOptions,
  act,
  button,
  click,
  openApp,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { straightRoutes } from "../test/router.ts";

const OVERLAYS = "owm-overlays";
const VIEW = "/#map=14/50.94/6.96";
const card = (name: string) => screen.queryByRole("region", { name });
const text = (name: string) => card(name)?.textContent;

const open = async (layers: object, options: AppOptions = {}) => {
  const app = await openApp(VIEW, {
    ...options,
    stored: { "map-layers": layers, ...options.stored },
  });
  const { map } = app;
  return {
    ...app,
    /** The map has finished drawing; its tiles have these layers in view. */
    draw: (...ids: string[]) =>
      act(async () => {
        map.features = ids.map((id) => ({
          layer: { id },
          geometry: { type: "Point", coordinates: [6.96, 50.94] },
          properties: {},
        }));
        // (the archive's index, which the fake map doesn't read)
        for (const source of map.sources.values()) if (source.url) source.tiles ??= [];
        map.settle();
      }),
    move: (camera: object) => act(async () => void map.jumpTo(camera)),
    fail: (sourceId: string) =>
      act(async () => void map.fire("error", { sourceId, error: new Error("503") })),
  };
};

test("a layer's legend names the lines of its zoom, and only them", async () => {
  const { draw, move } = await open({ hiking: true });
  await draw("owm-routes-hiking");
  await waitFor(() => expect(text("Hiking routes")).toContain("Local route"));
  expect(text("Hiking routes")).toContain("Numbered junction");
  expect(text("Hiking routes")).not.toContain("Zoom in for more");
  await move({ zoom: 6 });
  expect(text("Hiking routes")).toContain("International or national route");
  expect(text("Hiking routes")).not.toContain("Local route");
  expect(text("Hiking routes")).toContain("Zoom in for more");
});

test("a layer says why the map shows nothing of it", async () => {
  const { draw, move, fail, map } = await open({ hiking: true, cycling: true });
  await waitFor(() => expect(card("Hiking routes")).not.toBeNull());
  await draw();
  await waitFor(() => expect(text("Hiking routes")).toContain("Nothing in this part of the map"));
  expect(text("Hiking routes")).not.toContain("Local route");
  await move({ zoom: 3 });
  expect(text("Hiking routes")).toContain("Zoom in to see this layer");
  await move({ zoom: 14 });
  expect(text("Hiking routes")).toContain("Nothing in this part of the map");
  // tiles that come later than the map's first rest
  const tile = { sourceId: OVERLAYS, tile: {} };
  await act(async () => void map.fire("sourcedataloading", tile));
  expect(text("Hiking routes")).toContain("Loading…");
  await draw("owm-routes-hiking");
  expect(text("Hiking routes")).toContain("Local route");

  // tiles that can't be loaded, and asked for again
  await fail("another");
  expect(text("Hiking routes")).not.toContain("Can't be loaded");
  await fail(OVERLAYS);
  expect(text("Hiking routes")).toContain("Can't be loaded right now");
  // (the archive is the cycle routes' too: their card starts over with it)
  expect(text("Cycle routes")).toContain("Can't be loaded right now");
  await click(within(card("Hiking routes") as HTMLElement).getByText("Try again"));
  expect(text("Hiking routes")).toContain("Loading…");
  expect(text("Cycle routes")).toContain("Loading…");
  await draw("owm-routes-hiking");
  expect(text("Hiking routes")).toContain("Local route");
});

test("back over tiles that are there already, an old failure is over", async () => {
  const { draw, move, fail } = await open({ hiking: true });
  await draw("owm-routes-hiking");
  await fail(OVERLAYS);
  expect(text("Hiking routes")).toContain("Can't be loaded right now");
  await move({ center: [7, 51] });
  expect(text("Hiking routes")).toContain("Local route");
});

test("an archive that failed before the legend was there is no empty place", async () => {
  const { map } = await open({ hiking: true });
  await act(async () => map.settle());
  expect(map.getSource(OVERLAYS).tiles).toBeUndefined();
  await waitFor(() => expect(text("Hiking routes")).toContain("Can't be loaded right now"));
});

test("a country without data is told apart from an empty place", async () => {
  const { draw, move } = await open({ transit: true });
  await draw();
  await move({ center: [27.56, 53.9], zoom: 12 }); // Minsk
  await waitFor(() => expect(text("Public transport")).toContain("No data for this area yet"));
});

test("legends stand in one stack, fold to a button each, and stay folded", async () => {
  const layers = { hiking: true, cycling: true, contours: true, transit: true };
  const { $ } = await open(layers);
  const cards = () => document.querySelectorAll(".layer-stack > .layer-legend");
  await waitFor(() => expect(cards()).toHaveLength(4));
  await click(button("Hide the legend: Cycle routes"));
  expect(card("Cycle routes")).toBeNull();
  expect($(".layer-stack > .legend-folded")?.getAttribute("aria-label")).toContain("Cycle routes");
  expect(JSON.parse(localStorage.getItem("owm:legends-folded") ?? "")).toEqual(["cycling"]);

  await open(layers, { keepStorage: true });
  await waitFor(() => expect(card("Hiking routes")).not.toBeNull());
  expect(card("Cycle routes")).toBeNull();
  await click(button(/^Show the legend: Cycle routes/));
  expect(card("Cycle routes")).not.toBeNull();
});

test("a folded legend's button says that its layer failed", async () => {
  const { fail, $ } = await open({ hiking: true }, { stored: { "legends-folded": ["hiking"] } });
  await waitFor(() => expect($(".legend-folded")).not.toBeNull());
  await fail(OVERLAYS);
  expect($(".legend-folded")?.className).toContain("failed");
  expect($(".legend-folded")?.getAttribute("aria-label")).toContain("Can't be loaded right now");
});

test("a phone trip starts with the map keys folded without changing the saved choice", async () => {
  await openApp("/?dir=6.96,50.94;6.97,50.95&names=Start|End&mode=pedestrian", {
    mobile: true,
    stored: { "map-layers": { hiking: true, contours: true } },
    routes: straightRoutes(),
  });
  const hiking = await screen.findByRole("button", { name: /^Show the legend: Hiking routes/ });
  expect(button(/^Show the legend: Contour lines/).getAttribute("aria-expanded")).toBe("false");
  expect(localStorage.getItem("owm:legends-folded")).toBeNull();
  await click(hiking);
  expect(card("Hiking routes")).not.toBeNull();
  expect(card("Contour lines")).toBeNull();
  await click(button("Hide the legend: Hiking routes"));
  expect(JSON.parse(localStorage.getItem("owm:legends-folded") ?? "")).toEqual(["hiking"]);
  await click(button("Back"));
  await waitFor(() => expect(card("Contour lines")).not.toBeNull());
  expect(card("Hiking routes")).toBeNull();
});
