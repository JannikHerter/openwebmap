import type { GeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CameraView,
  cameraFrame,
  type Hit,
  isOccluded,
  type Local,
  lineHitsBlock,
  screenPointAt,
  trackLabelOcclusion,
} from "./labelOcclusion.ts";

type Point = [number, number];

const square = (w: number, s: number, e: number, n: number): Point[][][] => [
  [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ],
];

const box = (id: number, w: number, s: number, e: number, n: number, height: number): Hit => ({
  id,
  polygons: square(w, s, e, n),
  height,
  base: 0,
});

describe("isOccluded", () => {
  const anchor: Point = [5, 5];
  const own = box(1, 0, 0, 10, 10, 20);
  const tower = box(2, 20, 0, 30, 10, 90);
  const everything = () => true;
  const nothing = () => false;

  it("hides a POI only behind a building that really stands in the way", () => {
    expect(isOccluded([15, 5], [], () => [], everything)).toBe(false);
    expect(isOccluded([15, 5], [tower], () => [], everything)).toBe(true);
    // drawn there, but the line of sight passes above it
    expect(isOccluded([15, 5], [tower], () => [], nothing)).toBe(false);
  });

  it("looks at the spot under its own building's roof", () => {
    const asked: number[] = [];
    const blockedAt: number[] = [];
    const hidden = isOccluded(
      anchor,
      [tower, own],
      (height) => {
        asked.push(height);
        return [tower, own];
      },
      (b, height) => {
        blockedAt.push(height);
        return b === tower;
      },
    );
    expect(hidden).toBe(true);
    expect(asked).toEqual([19.5]);
    // its own building is never asked
    expect(blockedAt).toEqual([19.5]);
    // a tower's roof above the camera: the highest spot below it
    const tall = box(7, 0, 0, 10, 10, 300);
    const heights: number[] = [];
    const candidates = (h: number) => {
      heights.push(h);
      return [tall];
    };
    isOccluded(anchor, [tall], candidates, nothing, 99);
    expect(heights).toEqual([99]);
    // a roof spot that can't be projected: the buildings at the anchor
    expect(isOccluded(anchor, [tower, own], () => undefined, everything)).toBe(true);
  });

  it("doesn't let the parts of its building hide it (a church and its towers)", () => {
    const church = box(4, 0, 0, 40, 10, 0);
    const westTower = box(5, 30, 2, 38, 8, 99);
    expect(isOccluded(anchor, [westTower, church], () => [westTower], everything)).toBe(false);
    // another building's tower does hide it
    const neighbour = box(6, 50, 2, 58, 8, 99);
    expect(isOccluded(anchor, [neighbour, church], () => [neighbour], everything)).toBe(true);
  });

  it("tells buildings without an id apart by their shape (most have none in the tiles)", () => {
    const { id: _, ...house } = own;
    const again = (b: Omit<Hit, "id">): Hit => structuredClone({ ...b, id: undefined });
    const next = { ...again(house), polygons: square(10, 0, 20, 10) };
    expect(isOccluded(anchor, [again(house)], () => [again(house)], everything)).toBe(false);
    expect(isOccluded(anchor, [again(house)], () => [again(next)], everything)).toBe(true);
    // one with an id beside it is another one
    expect(isOccluded(anchor, [again(house)], () => [{ ...next, id: 3 }], everything)).toBe(true);
  });
});

describe("lineHitsBlock", () => {
  // the camera 100 m up, 200 m south of a spot on the ground at the origin
  const camera: Local = { e: 0, n: -200, u: 100 };
  const spot: Local = { e: 0, n: 0, u: 0 };

  it("is hit by a tall building between the two", () => {
    // 100 m south of the spot the line is 50 m up
    expect(lineHitsBlock(camera, spot, square(-10, -110, 10, -90), 0, 60)).toBe(true);
    expect(lineHitsBlock(camera, spot, square(-10, -110, 10, -90), 0, 40)).toBe(false);
  });

  it("passes over a low house near the camera (what MapLibre reported on a phone)", () => {
    expect(lineHitsBlock(camera, spot, square(-10, -195, 10, -185), 0, 8)).toBe(false);
  });

  it("misses buildings beside the line or behind the spot", () => {
    expect(lineHitsBlock(camera, spot, square(20, -110, 40, -90), 0, 300)).toBe(false);
    expect(lineHitsBlock(camera, spot, square(-10, 10, 10, 30), 0, 300)).toBe(false);
  });

  it("is passed under by a part that starts high (a roof part)", () => {
    // 50 m up there: a part from 60 m to 90 m lets the line through below it
    expect(lineHitsBlock(camera, spot, square(-10, -101, 10, -99), 60, 90)).toBe(false);
    expect(lineHitsBlock(camera, spot, square(-10, -101, 10, -99), 40, 90)).toBe(true);
  });
});

describe("screenPointAt", () => {
  // a map that projects lng/lat linearly, to see which ground point the camera's ray meets
  const view = (pitch: number, bearing = 0): CameraView => ({
    getCenter: () => ({ lng: 0, lat: 0 }) as ReturnType<CameraView["getCenter"]>,
    getZoom: () => 16,
    getPitch: () => pitch,
    getBearing: () => bearing,
    getVerticalFieldOfView: () => 36.87,
    getCanvas: () => ({ clientHeight: 800 }),
    project: (ll) => {
      const [lng, lat] = ll as Point;
      return { x: lng, y: lat } as ReturnType<CameraView["project"]>;
    },
  });
  const at = (map: CameraView, p: Point, height: number) =>
    screenPointAt(map, cameraFrame(map), p, height);

  it("projects a point on the ground where it is", () => {
    expect(at(view(60), [0.001, 0.002], 0)).toEqual({ x: 0.001, y: 0.002 });
  });

  it("looking straight down, a high point moves away from the centre", () => {
    const p = at(view(0), [0.001, 0], 10);
    expect(p?.x).toBeGreaterThan(0.001);
    expect(p?.y).toBeCloseTo(0, 9);
  });

  it("tilted towards the north, a high point lies further north than its foot", () => {
    const p = at(view(60), [0, 0], 10);
    expect(p?.y).toBeGreaterThan(0);
    expect(p?.x).toBeCloseTo(0, 9);
    // facing east, it lies further east
    expect(at(view(60, 90), [0, 0], 10)?.x).toBeGreaterThan(0);
  });

  it("has no screen point at or above the camera", () => {
    expect(at(view(80), [0, 0], 10_000)).toBeUndefined();
  });
});

describe("label passes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // Looking north. At this zoom the camera is about 670 m south, 390 m up.
  function scene(count = 40) {
    const listeners = new Map<string, (event?: unknown) => void>();
    const fire = (type: string, event?: unknown) => listeners.get(type)?.(event);
    const pois = Array.from({ length: count }, (_, id) => ({
      id,
      source: "protomaps",
      sourceLayer: "pois",
      state: {},
      geometry: { type: "Point", coordinates: [1 + id * 0.00001, 1] },
    }));
    const tower = {
      id: 100,
      properties: { kind: "building", height: 100 },
      geometry: { type: "Polygon", coordinates: square(0.999, 0.999, 1.001, 0.9992)[0] },
      _x: 8237,
      _y: 8146,
      _z: 14,
    };
    const features = [tower];
    const querySourceFeatures = vi.fn(() => features);
    const queryRenderedFeatures = vi.fn((point: unknown) =>
      Array.isArray(point) ? [tower] : pois,
    );
    const setFeatureState = vi.fn();
    const removeFeatureState = vi.fn();
    const map = {
      on: (type: string, fn: () => void) => listeners.set(type, fn),
      getLayer: () => ({ minzoom: 13 }),
      getLayoutProperty: () => "visible",
      getTerrain: () => false,
      getSource: () => true,
      isMoving: () => false,
      getCenter: () => ({ lng: 1, lat: 1 }),
      getCanvas: () => ({ clientHeight: 800 }),
      getZoom: () => 17,
      getPitch: () => 60,
      getBearing: () => 0,
      getVerticalFieldOfView: () => 36.87,
      project: () => ({ x: 0, y: 0 }),
      getFeatureState: () => ({}),
      setFeatureState,
      removeFeatureState,
      querySourceFeatures,
      queryRenderedFeatures,
    };
    const idle = trackLabelOcclusion(map as unknown as MapLibreMap);
    return { map, idle, fire, features, tower, pois };
  }

  it("keeps point queries for sparse views", () => {
    vi.useFakeTimers();
    const { map, idle } = scene(2);
    idle(false);
    vi.runAllTimers();
    expect(map.querySourceFeatures).not.toHaveBeenCalled();
    expect(map.queryRenderedFeatures).toHaveBeenCalledTimes(3);
    expect(map.setFeatureState).toHaveBeenCalledTimes(2);
  });

  it("shares candidates but preserves roofs, tile fragments and source-local POI IDs", () => {
    vi.useFakeTimers();
    const { map, idle, features, tower, pois } = scene();
    const roof = {
      ...tower,
      id: 101,
      geometry: { type: "Polygon", coordinates: square(0.99999, 0.99999, 1.000005, 1.00001)[0] },
    };
    features.unshift({ ...tower, _x: 8236 }, roof);
    pois.push({
      id: 0,
      state: {},
      sourceLayer: "pois",
      source: "extra",
      geometry: { type: "Point", coordinates: [1.0002, 1] },
    });
    idle(false);
    vi.runAllTimers();
    expect(map.querySourceFeatures).toHaveBeenCalledTimes(1);
    expect(map.queryRenderedFeatures).toHaveBeenCalledTimes(1);
    expect(map.setFeatureState).toHaveBeenCalledTimes(40);
    expect(map.setFeatureState).toHaveBeenCalledWith(
      { id: 0, source: "extra", sourceLayer: "pois" },
      { occluded: true },
    );
    expect(map.setFeatureState).not.toHaveBeenCalledWith(
      { id: 0, source: "protomaps", sourceLayer: "pois" },
      { occluded: true },
    );
  });

  it.each([
    [29, 0],
    [100, 40],
  ])(
    "a building of %i m in a tile of zoom 13 hides %i labels: low ones aren't drawn",
    (height, hidden) => {
      vi.useFakeTimers();
      const { map, idle, tower } = scene();
      Object.assign(tower, { _x: 4118, _y: 4073, _z: 13 }).properties.height = height;
      idle(false);
      vi.runAllTimers();
      expect(map.setFeatureState).toHaveBeenCalledTimes(hidden);
    },
  );

  it("keeps labels when a tower above the camera misses them on screen", () => {
    vi.useFakeTimers();
    const { map, idle, tower, pois } = scene();
    tower.properties.height = 500;
    map.queryRenderedFeatures.mockImplementation((point) => (Array.isArray(point) ? [] : pois));
    idle(false);
    vi.runAllTimers();
    expect(map.setFeatureState).not.toHaveBeenCalled();
  });

  it("uses the last building scan once, checking raised parts and wall anchors against the renderer", () => {
    vi.useFakeTimers();
    const { map, idle, fire, tower } = scene();
    const raised = {
      ...tower,
      id: 101,
      properties: { kind: "building_part", height: 90, min_height: 80 },
      geometry: { type: "Polygon", coordinates: square(0.99999, 0.99999, 1.000005, 1.00001)[0] },
    };
    const wall = {
      ...tower,
      id: 102,
      geometry: { type: "Polygon", coordinates: square(1.00001, 1, 1.000015, 1.00001)[0] },
    };
    idle(true, [tower, raised, wall] as unknown as GeoJSONFeature[]);
    idle(false);
    vi.runAllTimers();
    expect(map.querySourceFeatures).not.toHaveBeenCalled();
    expect(map.queryRenderedFeatures).toHaveBeenCalledTimes(3);
    expect(map.setFeatureState).toHaveBeenCalledTimes(40);
    fire("movestart");
    map.getFeatureState = () => ({ hasParts: true });
    idle(false);
    vi.runAllTimers();
    expect(map.querySourceFeatures).toHaveBeenCalledTimes(1);
    expect(map.setFeatureState).toHaveBeenCalledTimes(40);
  });

  it("drops interrupted setup, rechecks new tiles and clears hidden state on terrain", () => {
    vi.useFakeTimers();
    let time = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (time += 8));
    const { map, idle, fire, features, tower } = scene();
    features.push(...Array(64).fill(tower));
    for (const event of ["movestart", "sourcedata", "resize", "styledata", "remove"]) {
      idle(false);
      vi.advanceTimersToNextTimer(); // after the source query and the first batch of buildings
      fire(event, { sourceId: "protomaps", tile: {} });
      vi.runAllTimers();
      expect(map.setFeatureState).not.toHaveBeenCalled();
    }
    idle(false);
    vi.runAllTimers();
    expect(map.setFeatureState).toHaveBeenCalledTimes(40);
    map.getTerrain = () => true;
    fire("styledata");
    idle(false);
    expect(map.removeFeatureState).toHaveBeenCalledTimes(2);
  });
});
