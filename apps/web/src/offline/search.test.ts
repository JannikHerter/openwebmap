import { type Feature, fromVectorTileJs, GeoJSONWrapper } from "@maplibre/vt-pbf";
import { afterEach, expect, it, vi } from "vitest";
import { search, searchPlaces } from "../search/photon.ts";
import type { OfflineArea } from "./offline.ts";

const point = (name: string, kind: string, x: number): Feature => ({
  type: 1,
  geometry: [[x, 2048]],
  tags: { name, kind },
});
function layer(name: string, features: Feature[]) {
  const layer = new GeoJSONWrapper(features);
  layer.name = name;
  return layer;
}

const tile = vi.fn(() => ({
  data: fromVectorTileJs({
    layers: {
      places: layer("places", [point("München", "locality", 2050)]),
      pois: layer("pois", [
        point("Markt", "platform", 2048),
        point("Markt", "pedestrian", 2100),
        point("Markthalle", "museum", 100), // same tile, outside the saved view
      ]),
    },
  }),
}));

const opened: string[] = [];
vi.mock("pmtiles", () => ({
  PMTiles: class {
    constructor(source: { getKey(): string }) {
      opened.push(source.getKey());
    }
    getHeader = () => ({ maxZoom: 14 });
    getZxy = tile;
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("searches only the saved part of a tile, reuses it and forgets deleted views", async () => {
  const areas: Partial<OfflineArea>[] = [
    { id: "one", bbox: [11.566, 48.142, 11.57, 48.146], minZoom: 9, maxZoom: 15 },
  ];
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(areas) });
  vi.stubGlobal("navigator", { onLine: false });
  const fetch = vi.fn().mockRejectedValue(new Error("unreachable"));
  vi.stubGlobal("fetch", fetch);
  const { places } = await search("Markt Muenchen");
  expect(places.map((p) => p.name)).toEqual(["Markt"]);
  expect(places[0]?.lngLat[0]).toBeGreaterThan(11.5687); // the square before its platform
  expect(fetch).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { onLine: true });
  expect((await search("Markt")).places).toEqual(places);
  expect(tile).toHaveBeenCalledTimes(1);
  // a tap on the map keeps the tapped place, which knows its kind
  await expect(searchPlaces("Markt")).rejects.toThrow("unreachable");
  // an automatic update keeps the area but moves it to a new cache
  areas[0] = { ...areas[0], cacheId: "update-two" };
  expect((await search("Markt")).places).toEqual(places);
  expect(opened).toEqual(["owm-area-one", "owm-area-update-two"]);
  areas.pop();
  await expect(search("Markt")).rejects.toThrow("unreachable");
});
