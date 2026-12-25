// @vitest-environment page
import { expect, test } from "vitest";
import { act, button, change, click, openApp, screen, waitFor } from "../test/app.tsx";
import { DEFAULT_LAYERS, layerNames, layersNamed } from "./layers.ts";

const AMSTERDAM = "/#map=15/52.373/4.893";
const own = () => JSON.parse(localStorage.getItem("owm:map-layers") ?? "{}");
const pressed = () =>
  [...document.querySelectorAll(".layers-panel [aria-pressed=true]")].map((b) => b.textContent);
const inAddress = (hash: string) => waitFor(() => expect(location.hash).toBe(hash));

test("a link's layers: known ones only, and every layer finds its way back", () => {
  expect(layersNamed("satellite2018,contours,warpdrive")).toEqual({
    ...DEFAULT_LAYERS,
    base: "satellite",
    imageryYear: 2018,
    contours: true,
  });
  expect(layerNames(DEFAULT_LAYERS)).toBe("");
  const all = Object.fromEntries(Object.keys(DEFAULT_LAYERS).map((name) => [name, true]));
  const full = { ...all, base: "satellite", imageryYear: 0 } as typeof DEFAULT_LAYERS;
  expect(layersNamed(layerNames(full))).toEqual(full);
});

test("the address has the own layers, and a reload keeps them the own ones", async () => {
  await openApp(AMSTERDAM);
  await click(button("Map layers"));
  await click(button("Satellite"));
  await inAddress("#map=15/52.373/4.893&layers=satellite");
  await change(screen.getByRole("combobox", { name: "Year (Netherlands)" }), "2020");
  await inAddress("#map=15/52.373/4.893&layers=satellite2020");

  await openApp(location.href, { keepStorage: true });
  await click(button("Map layers"));
  expect(screen.queryByText(/came with a link/)).toBeNull();
  await click(button("Map"));
  expect(own().base).toBe("map");
  await inAddress("#map=15/52.373/4.893");
});

test("a link's layers are for this visit, and the own ones come back", async () => {
  const stored = { "map-layers": { hiking: true } };
  await openApp(`${AMSTERDAM}&layers=satellite,contours`, { stored });
  await click(button("Map layers"));
  expect(pressed()).toEqual(["Satellite", "Contour lines", "Live traffic"]);
  await click(button("Contour lines"));
  await inAddress("#map=15/52.373/4.893&layers=satellite");
  expect(own()).toEqual(stored["map-layers"]);

  await click(button("Show my layers"));
  expect(pressed()).toEqual(["Map", "Live traffic", "Hiking routes"]);
  await inAddress("#map=15/52.373/4.893&layers=hiking");
  expect(screen.queryByText(/came with a link/)).toBeNull();

  await openApp("/", { keepStorage: true });
  await click(button("Map layers"));
  expect(pressed()).toEqual(["Map", "Live traffic", "Hiking routes"]);
});

test("Back keeps the layers, and a link pasted into the tab brings its own", async () => {
  const app = await openApp(`${AMSTERDAM}&layers=satellite`);
  await click(button("Map layers"));
  const go = (hash: string, state: unknown) =>
    act(async () => {
      history.replaceState(state, "", hash);
      window.dispatchEvent(new PopStateEvent("popstate", { state }));
    });
  await go("#map=14/52/5&layers=radar", history.state);
  expect(pressed()).toContain("Satellite");
  expect(location.hash).toBe("#map=14/52/5&layers=satellite");
  await go("#map=14/52/5&layers=hiking", null);
  expect(pressed()).toEqual(["Map", "Live traffic", "Hiking routes"]);
  expect(app.map.getSource("owm-imagery")).toBeUndefined();
});
