import { type Feature, fromVectorTileJs, GeoJSONWrapper } from "@maplibre/vt-pbf";
import { afterEach, expect, it, vi } from "vitest";
import { search, searchPlaces } from "../search/photon.ts";
import type { OfflineArea } from "./offline.ts";

const point = (name: string, kind: string, x: number, y = 2048): Feature => ({
  type: 1,
  geometry: [[x, y]],
  tags: { name, kind },
});
function layer(name: string, features: Feature[]) {
  const layer = new GeoJSONWrapper(features);
  layer.name = name;
  return layer;
}

const header = vi.fn(() => ({ maxZoom: 14 }));
const tile = vi.fn((_z: number) => ({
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
    getHeader = header;
    getZxy = tile;
  },
}));

afterEach(() => {
  tile.mockReset();
  opened.length = 0;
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

it("uses a translated town name only within 5 km of its saved label", async () => {
  const areas = [{ id: "town", bbox: [11.43, 48.15, 11.59, 48.18], minZoom: 9, maxZoom: 11 }];
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(areas) });
  vi.stubGlobal("navigator", { onLine: false });
  const town = point("München", "locality", 3500);
  town.tags = { ...town.tags, "name:en": "Munich", "name:it": "Monaco di Baviera" };
  tile.mockReturnValueOnce({
    data: fromVectorTileJs({
      layers: {
        places: layer("places", [town]),
        pois: layer("pois", [
          point("Marienplatz", "pedestrian", 3530),
          point("Marienplatz", "pedestrian", 1810), // about 5.4 km away
        ]),
      },
    }),
  });
  expect((await search("Marienplatz")).places).toHaveLength(2);
  for (const query of ["Marienplatz Munich", "Marienplatz Monaco di Baviera"]) {
    const { places } = await search(query);
    expect(places.map((p) => p.name)).toEqual(["Marienplatz"]);
    expect(places[0]?.lngLat[0]).toBeGreaterThan(11.57);
  }
  expect((await search("Munich")).places.map((p) => p.name)).toEqual(["München"]);
});

it("finds detailed POIs together with names and translations only saved at zoom 14", async () => {
  const areas = [{ id: "detail", bbox: [6.947, 50.938, 6.954, 50.944], minZoom: 10, maxZoom: 15 }];
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(areas) });
  vi.stubGlobal("navigator", { onLine: false });
  header.mockReturnValueOnce({ maxZoom: 15 });
  const town = point("Köln", "locality", 1500, 1200);
  town.tags = { ...town.tags, "name:en": "Cologne" };
  tile.mockImplementation((z) => ({
    data: fromVectorTileJs({
      layers: {
        places: layer("places", z === 14 ? [town] : []),
        pois: layer("pois", [
          z === 15
            ? point("Kolumba Kunstmuseum", "museum", 3000)
            : point("Rathausturm", "tower", 1400, 1100),
        ]),
      },
    }),
  }));
  expect((await search("Kolumba Cologne")).places.map((p) => p.name)).toEqual([
    "Kolumba Kunstmuseum",
  ]);
  expect((await search("Rathausturm")).places.map((p) => p.name)).toEqual(["Rathausturm"]);
  expect(tile).toHaveBeenCalledTimes(2);
});

it("keeps the single coarser level when both levels would exceed 128 tiles", async () => {
  // 30 tiles at zoom 14 and 110 at zoom 15.
  const areas = [{ id: "wide", bbox: [6.9, 50.9, 7, 50.97], minZoom: 8, maxZoom: 15 }];
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(areas) });
  vi.stubGlobal("navigator", { onLine: false });
  header.mockReturnValueOnce({ maxZoom: 15 });
  await search("Markt");
  expect(tile).toHaveBeenCalledTimes(30);
  expect(tile.mock.calls.every(([z]) => z === 14)).toBe(true);
});
