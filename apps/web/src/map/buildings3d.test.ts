import type { Map as MapLibreMap } from "maplibre-gl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inPolygon } from "../lib/geo.ts";
import { containsAny, indexPoints, trackBuildingParts } from "./buildings3d.ts";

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

describe("containsAny", () => {
  const box = (w: number, s: number, e: number, n: number): Array<[number, number]> => [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];

  it("finds a part inside a building and ignores one next to it", () => {
    const grid = indexPoints([[6.9581, 50.9411]]);
    expect(containsAny([[box(6.958, 50.941, 6.9583, 50.9413)]], grid)).toBe(true);
    expect(containsAny([[box(6.9585, 50.941, 6.9588, 50.9413)]], grid)).toBe(false);
  });

  it("finds parts of a building that spans several grid cells", () => {
    const grid = indexPoints([[6.9651, 50.9455]]);
    expect(containsAny([[box(6.95, 50.94, 6.97, 50.95)]], grid)).toBe(true);
  });

  it("respects courtyards and west/south coordinates", () => {
    const yard = [box(-1, -1, 1, 1), box(-0.5, -0.5, 0.5, 0.5)];
    expect(containsAny([yard], indexPoints([[0, 0]]))).toBe(false);
    expect(containsAny([yard], indexPoints([[-0.75, -0.75]]))).toBe(true);
  });

  it("handles empty geometry", () => {
    expect(containsAny([], indexPoints([[0, 0]]))).toBe(false);
  });
});

describe("matching 3D buildings at rest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("discards interrupted scans and publishes the completed set once before checking labels", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { requestIdleCallback: setTimeout, cancelIdleCallback: clearTimeout });
    let time = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (time += 8));
    const listeners = new Map<string, (event?: unknown) => void>();
    const fire = (type: string, event?: unknown) => listeners.get(type)?.(event);
    const geometry = {
      type: "Polygon",
      coordinates: [
        [
          [6, 51],
          [6.001, 51],
          [6.001, 51.001],
          [6, 51.001],
          [6, 51],
        ],
      ],
    };
    let id = 1;
    const setFeatureState = vi.fn();
    const querySourceFeatures = vi.fn(() => [
      { geometry, properties: { kind: "building_part" } },
      ...Array(40).fill({ id, geometry, properties: { kind: "building" } }),
    ]);
    const map = {
      on: (type: string, fn: () => void) => listeners.set(type, fn),
      isMoving: () => false,
      getLayer: () => ({}),
      getZoom: () => 14,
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
