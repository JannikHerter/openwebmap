import { regionBoxes } from "@openwebmap/shared/served-region";
import { expect, it, vi } from "vitest";
import { phoneCameraBounds } from "../config.ts";
import { servedRegion } from "../lib/servedRegion.ts";

// The Android app's 3D view: the page its WebView runs, with a stub for its copy of MapLibre.
const PAGE = new URL("../../../android/app/src/main/assets/terrain/", import.meta.url).pathname;

type Listener = (event?: unknown) => void;
const maps: StubMap[] = [];
type Layer = { id: string; layout?: { visibility?: string } };

class StubMap {
  listeners: Record<string, Listener> = {};
  view = [0, 0, 0, 0];
  setLayoutProperty = vi.fn();
  options: {
    center: number[];
    maxBounds: number[][];
    maxZoom: number;
    zoomLevelsToOverscale: number;
    style: { layers: Layer[] };
  };
  constructor(options: StubMap["options"]) {
    this.options = options;
    maps.push(this);
  }
  on(name: string, listener: Listener) {
    this.listeners[name] = listener;
  }
  getLayer = (id: string) => this.options.style.layers.find((l) => l.id === id);
  addLayer(layer: Layer, above: string) {
    const layers = this.options.style.layers;
    layers.splice(
      layers.findIndex((l) => l.id === above),
      0,
      layer,
    );
  }
  removeLayer(id: string) {
    this.options.style.layers = this.options.style.layers.filter((l) => l.id !== id);
  }
  getCenter = () => ({ lng: 0, lat: 0 });
  getZoom = () => 12;
  getBearing = () => 0;
  getPitch = () => 61;
  getBounds() {
    const [w, s, e, n] = this.view;
    return { getWest: () => w, getSouth: () => s, getEast: () => e, getNorth: () => n };
  }
}

it("the Android app's 3D view opens anywhere in the served region, with the world only beyond it", async () => {
  const style = {
    sources: { "owm-dem": {} },
    layers: [
      { id: "owm-ground", layout: { visibility: "none" } },
      { id: "owm-water_river", layout: { visibility: "none" } },
      { id: "water" },
      { id: "water_river" },
      { id: "buildings" },
      { id: "owm-canopy", layout: { visibility: "none" } },
      { id: "owm-buildings-3d", layout: { visibility: "none" } },
      { id: "backdrop-water" },
    ],
  };
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("devicePixelRatio", 2);
  vi.stubGlobal("fetch", async () => ({ json: async () => style }));
  const trackBuildingParts = vi.fn();
  vi.doMock(`${PAGE}maplibre-gl.mjs`, () => ({
    Map: StubMap,
    owmBuildings: { trackBuildingParts },
  }));
  await import(/* @vite-ignore */ `${PAGE}terrain.mjs`);

  // The North Cape, right at the edge of a region that reaches further than the first countries
  const port = { postMessage: vi.fn(), onmessage: (_: { data: string }) => {} };
  const start = new MessageEvent("message", {
    data: `25.78,71.17,12,0,61,${regionBoxes(servedRegion())}`,
  });
  Object.defineProperty(start, "ports", { value: [port] });
  window.dispatchEvent(start);
  await vi.waitFor(() => expect(maps).toHaveLength(1));
  const map = maps[0] as StubMap;
  expect(map.options.maxZoom - map.options.zoomLevelsToOverscale).toBeGreaterThanOrEqual(17);
  expect(map.options.center).toEqual([25.78, 71.17]);
  expect(map.options.maxBounds).toEqual(phoneCameraBounds());
  expect(trackBuildingParts).toHaveBeenCalledWith(map, expect.any(Function));
  for (const id of ["owm-buildings-3d", "owm-canopy", "owm-water_river"]) {
    expect(map.getLayer(id)?.layout?.visibility).toBe("visible");
  }
  for (const id of ["buildings", "water_river", "owm-ground"])
    expect(map.getLayer(id)).toBeUndefined();
  // The host can withdraw permission while the camera stays put.
  port.onmessage({ data: "ground" });
  port.onmessage({ data: "ground" });
  expect(map.options.style.layers.slice(0, 2).map((l) => l.id)).toEqual([
    "owm-ground",
    "owm-water_river",
  ]);
  port.onmessage({ data: "vector" });
  expect(map.getLayer("owm-ground")).toBeUndefined();

  const look = (...view: number[]) => {
    map.view = view;
    map.listeners.moveend?.();
    return map.setLayoutProperty.mock.lastCall;
  };
  map.view = [-22.1, 64, -21.8, 64.3];
  map.listeners.sourcedata?.({ sourceId: "owm-terrain", tile: { dem: {} } });
  expect(look(26, 44, 27, 45)).toBeUndefined();
  expect(look(25, 70.9, 26.5, 71.6)).toEqual(["backdrop-water", "visibility", "visible"]);
  expect(look(25, 70, 26, 70.5)).toEqual(["backdrop-water", "visibility", "none"]);
  // an island has its own box, the sea around it hasn't
  expect(look(-19, 28, -16, 28.5)).toEqual(["backdrop-water", "visibility", "visible"]);
  expect(look(-17, 28, -16, 28.5)).toEqual(["backdrop-water", "visibility", "none"]);
});
