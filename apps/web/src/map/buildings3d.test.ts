import type { MapGeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inPolygon } from "../lib/geo.ts";
import { coveredByParts, extraChurches, indexParts, trackBuildingParts } from "./buildings3d.ts";

it("reparses both sides of a chapel once, even across zooms, and remembers hidden labels", () => {
  const state: Record<string, unknown> = {};
  const refreshTiles = vi.fn();
  const tiles = [
    { x: 20000, y: 10000, z: 15 },
    { x: 40000, y: 20000, z: 16 },
    { x: 20001, y: 10000, z: 15 },
  ];
  const map = {
    style: {
      tileManagers: {
        protomaps: { getVisibleCoordinates: () => tiles.map((canonical) => ({ canonical })) },
      },
    },
    getLayer: () => ({}),
    getZoom: () => 17,
    getGlobalState: () => state,
    setGlobalStateProperty: (key: string, value: unknown) => {
      state[key] = value;
    },
    refreshTiles,
  } as unknown as MapLibreMap;
  const label = (x: number, source = "owm-overlays", faith = "christian") =>
    ({
      source,
      properties: { kind: "place_of_worship", kind_detail: faith },
      _x: 20000,
      _y: 10000,
      _z: 15,
      _vectorTileFeature: { extent: 4096, loadGeometry: () => [[{ x, y: 1024 }]] },
    }) as unknown as MapGeoJSONFeature;
  const labels = [
    label(2048),
    label(1800, "protomaps"),
    label(2048),
    label(128, "owm-overlays", "muslim"),
    label(3072),
  ];
  extraChurches(map, labels);
  extraChurches(map, [label(3072)]);
  expect(refreshTiles).toHaveBeenCalledExactlyOnceWith("protomaps", tiles.slice(0, 2));
  expect(state.owmChurches).toEqual([
    { x: 20000.5 / 32768, y: 10000.25 / 32768 },
    { x: 20000.75 / 32768, y: 10000.25 / 32768 },
  ]);
});

describe("inPolygon", () => {
  const square: Array<[number, number]> = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const hole: Array<[number, number]> = [
    [4, 4],
    [6, 4],
    [6, 6],
    [4, 6],
    [4, 4],
  ];

  it("finds points inside, outside and in holes", () => {
    expect(inPolygon([2, 2], [square])).toBe(true);
    expect(inPolygon([12, 2], [square])).toBe(false);
    expect(inPolygon([5, 5], [square, hole])).toBe(false);
    expect(inPolygon([3, 5], [square, hole])).toBe(true);
  });
});

describe("coveredByParts", () => {
  const at = (x: number, y: number, area = 4, ground = true) => ({
    p: [x, y] as [number, number],
    area,
    ground,
  });
  const box = (w: number, s: number, e: number, n: number): Array<[number, number]> => [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];

  it("finds a part inside a building and ignores one next to it", () => {
    const grid = indexParts([at(6.9581, 50.9411)]);
    expect(coveredByParts([[box(6.958, 50.941, 6.9583, 50.9413)]], grid)).toBe(true);
    expect(coveredByParts([[box(6.9585, 50.941, 6.9588, 50.9413)]], grid)).toBe(false);
  });

  it("finds parts of a building that spans several grid cells", () => {
    const grid = indexParts([at(6.9651, 50.9455)]);
    expect(coveredByParts([[box(6.95, 50.94, 6.97, 50.95)]], grid)).toBe(true);
  });

  it("respects courtyards and west/south coordinates", () => {
    const yard = [box(-1, -1, 1, 1), box(-0.5, -0.5, 0.5, 0.5)];
    expect(coveredByParts([yard], indexParts([at(0, 0)]))).toBe(false);
    expect(coveredByParts([yard], indexParts([at(-0.75, -0.75)]))).toBe(true);
  });

  it("keeps the house below a rooftop extension or next to a small porch", () => {
    const house = [[box(0, 0, 0.001, 0.001)]];
    const porch = at(0.0001, 0.0005, 0.1e-6);
    const roof = at(0.0005, 0.0005, 0.92e-6, false);
    expect(coveredByParts(house, indexParts([porch]))).toBe(false);
    expect(coveredByParts(house, indexParts([roof]))).toBe(false);
    expect(coveredByParts(house, indexParts([porch, at(0.00075, 0.0005, 0.45e-6)]))).toBe(true);
  });

  it("handles empty geometry", () => {
    expect(coveredByParts([], indexParts([at(0, 0)]))).toBe(false);
  });
});

describe("matching 3D buildings at rest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shares a church id only with slices missing its point, once and in either order", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const listeners = new Map<string, (event?: unknown) => void>();
    const state: Record<string, unknown> = {};
    const slice = (id: number, x: number, church = false) => ({
      id,
      properties: { kind: "building" },
      _vectorTileFeature: { owmChurch: church },
      geometry: { type: "Polygon", coordinates: [] },
      _x: x,
      _y: 40000,
      _z: 17,
    });
    const refreshTiles = vi.fn();
    const map = {
      on: (type: string, fn: () => void) => listeners.set(type, fn),
      isMoving: () => false,
      getLayer: () => ({}),
      getLayoutProperty: () => "visible",
      getGlobalState: () => state,
      setGlobalStateProperty: (key: string, value: unknown) => {
        state[key] = value;
      },
      refreshTiles,
      querySourceFeatures: () => [
        slice(1, 20000, true),
        slice(1, 19999),
        slice(2, 20001),
        slice(2, 19999, true),
        slice(3, 20000, true),
        slice(3, 20001, true),
        slice(4, 20002),
        slice(4, 20003),
      ],
    };
    trackBuildingParts(map as unknown as MapLibreMap, vi.fn());
    for (let pass = 0; pass < 2; pass++) {
      listeners.get("sourcedata")?.({ sourceId: "protomaps", tile: {} });
      listeners.get("idle")?.();
      vi.runAllTimers();
    }
    expect(state.owmChurchIds).toEqual({ "4999/10000": [1], "5000/10000": [2] });
    expect(refreshTiles).toHaveBeenCalledExactlyOnceWith("protomaps", [
      { x: 19999, y: 40000, z: 17 },
      { x: 20001, y: 40000, z: 17 },
    ]);
  });

  it("shares the strongest height across cuts but leaves parts and surveyed heights alone", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    const listeners = new Map<string, () => void>();
    const setFeatureState = vi.fn();
    const slice = (id: number, hint: number, height?: number) => ({
      id,
      properties: { kind: "building", height },
      geometry: { type: "Polygon", coordinates: [] },
      _vectorTileFeature: { owmBorderHeight: hint },
    });
    const map = {
      on: (type: string, fn: () => void) => listeners.set(type, fn),
      isMoving: () => false,
      getLayer: () => ({}),
      getLayoutProperty: () => "visible",
      getFeatureState: ({ id }: { id: number }) =>
        id === 2 ? { hasParts: true } : id === 4 ? { borderHeight: 15 } : {},
      querySourceFeatures: () => [
        slice(1, 13),
        slice(1, 11),
        slice(2, 12),
        slice(3, 14, 7),
        slice(4, 12),
      ],
      setFeatureState,
    };
    trackBuildingParts(map as unknown as MapLibreMap, vi.fn());
    listeners.get("idle")?.();
    vi.runAllTimers();
    expect(setFeatureState).toHaveBeenCalledExactlyOnceWith(
      { source: "protomaps", sourceLayer: "buildings", id: 1 },
      { borderHeight: 13 },
    );
  });

  it("discards interrupted scans and publishes the completed set once before checking labels", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { requestIdleCallback: setTimeout, cancelIdleCallback: clearTimeout });
    let time = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (time += 8));
    const listeners = new Map<string, (event?: unknown) => void>();
    const fire = (type: string, event?: unknown) => listeners.get(type)?.(event);
    const box = (west = 6, width = 0.001) => ({
      type: "Polygon",
      coordinates: [
        [
          [west, 51],
          [west + width, 51],
          [west + width, 51.001],
          [west, 51.001],
          [west, 51],
        ],
      ],
    });
    let id = 1;
    const setFeatureState = vi.fn();
    const querySourceFeatures = vi.fn(() => [
      { geometry: box(), properties: { kind: "building_part" } },
      ...Array(70).fill({ id, geometry: box(), properties: { kind: "building" } }),
      // The next house has a porch covering 30%. An adjacent tile repeats
      // the porch and a sliver of the house. Neither should hide the house.
      { id: 8, geometry: box(6.01, 0.0004), properties: { kind: "building" } },
      { id: 9, geometry: box(6.01, 0.00025), properties: { kind: "building_part" } },
      { id: 8, geometry: box(6.01), properties: { kind: "building" } },
      { id: 9, geometry: box(6.01, 0.0003), properties: { kind: "building_part" } },
    ]);
    const map = {
      on: (type: string, fn: () => void) => listeners.set(type, fn),
      isMoving: () => false,
      getLayer: () => ({}),
      getLayoutProperty: () => "visible",
      getFeatureState: () => ({}),
      setFeatureState,
      querySourceFeatures,
    };
    const labels = vi.fn();
    trackBuildingParts(map as unknown as MapLibreMap, labels);
    for (const event of ["movestart", "sourcedata"]) {
      fire("idle");
      // The query and two batches have run, with matches still to check.
      for (let i = 0; i < 3; i++) vi.advanceTimersToNextTimer();
      fire(event, { sourceId: "protomaps", tile: {} });
      vi.runAllTimers();
      expect(setFeatureState).not.toHaveBeenCalled();
      expect(labels).not.toHaveBeenCalled();
      id++;
    }
    fire("idle");
    vi.runAllTimers();
    expect(setFeatureState).toHaveBeenCalledExactlyOnceWith(
      { source: "protomaps", sourceLayer: "buildings", id: 3 },
      { hasParts: true },
    );
    expect(labels).toHaveBeenCalledExactlyOnceWith(
      true,
      querySourceFeatures.mock.results.at(-1)?.value,
    );
    fire("sourcedata", { sourceId: "owm-flow", tile: {} });
    fire("idle");
    vi.runAllTimers();
    expect(labels).toHaveBeenLastCalledWith(false);
    fire("sourcedata", { sourceId: "protomaps", tile: {} });
    fire("idle");
    fire("remove");
    vi.runAllTimers();
    expect(querySourceFeatures).toHaveBeenCalledTimes(3);
  });
});
