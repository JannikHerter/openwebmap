import type { GeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { inPolygon } from "../lib/geo.ts";
import { BASEMAP_SOURCE, BUILDINGS_3D_LAYER, CANOPY_LAYER, OVERLAY_SOURCE } from "./style.ts";

type Point = [number, number];
type Ring = Point[];

/** A monument register can name a church that is missing from the basemap POIs.
 * Its label already lives on the map in the extra layer. Pass its position to
 * the tile workers and reparse only the affected tiles, without holding up the
 * first draw or the next pan on the arrival of another source. */
function extraChurches(map: MapLibreMap) {
  if (!map.getLayer(CANOPY_LAYER) || map.getZoom() < 15) return;
  const found = map.querySourceFeatures(OVERLAY_SOURCE, {
    sourceLayer: "pois",
    filter: ["all", ["==", "kind", "place_of_worship"], ["==", "kind_detail", "christian"]],
  });
  if (!found.length) return;
  const points = (map.getGlobalState().owmChurches ?? []) as { x: number; y: number }[];
  const visible = [];
  const tiles = [];
  for (const f of found) {
    const { _x: x, _y: y, _z: z, _vectorTileFeature: feature } = f;
    const p = feature.loadGeometry()[0]?.[0];
    if (!p) continue;
    const a = (x + p.x / feature.extent) / 2 ** z,
      b = (y + p.y / feature.extent) / 2 ** z;
    visible.push({ x: a, y: b });
    if (points.some((p) => p.x === a && p.y === b)) continue;
    tiles.push({ x, y, z });
  }
  if (!tiles.length) return;
  map.setGlobalStateProperty("owmChurches", visible);
  map.refreshTiles(BASEMAP_SOURCE, tiles);
}

/**
 * OSM convention for 3D buildings: when a building has `building:part`s, only the parts are
 * drawn — the outline usually carries the height of the tallest part (Kölner Dom: a 157 m
 * block over the whole cathedral). The tiles don't say which outlines have parts, so we find
 * them geometrically in the loaded tiles and mark them with feature-state `hasParts`, which
 * the extrusion layer draws flat. Yield periodically to share the work across frames.
 */
function* matchOutlines(map: MapLibreMap) {
  extraChurches(map);
  yield;
  const matches = new Set<string | number>();
  const features = map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: "buildings" });
  yield;
  const parts: Point[] = [];
  const outlines: GeoJSONFeature[] = [];
  let checked = 0;
  for (const f of features) {
    if (++checked % 32 === 0) yield;
    if (f.properties.kind === "building_part") {
      const p = representativePoint(f);
      if (p) parts.push(p);
    } else if (f.properties.kind === "building" && f.id !== undefined) {
      outlines.push(f);
    }
  }
  if (!parts.length) return { matches, features };
  const grid = indexPoints(parts);
  for (const outline of outlines) {
    if (++checked % 32 === 0) yield;
    const id = outline.id;
    if (id !== undefined && !matches.has(id) && containsAny(polygonsOf(outline), grid)) {
      matches.add(id);
    }
  }
  return { matches, features };
}

/**
 * Match the loaded tiles when the map is at rest. Yield between slices for the next input,
 * and discard a partial scan on movement or a tile change. Only publish the finished set:
 * each change affects the visibility of the labels behind these buildings.
 */
export function trackBuildingParts(
  map: MapLibreMap,
  onIdle: (changed: boolean, features?: GeoJSONFeature[]) => void,
): void {
  let stale = true;
  let cancelPending: (() => void) | undefined;
  const visible = () =>
    !!map.getLayer(BUILDINGS_3D_LAYER) &&
    map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility") === "visible";

  const cancel = () => {
    cancelPending?.();
    cancelPending = undefined;
  };

  map.on("movestart", cancel);
  map.on("remove", cancel);
  map.on("sourcedata", (event) => {
    if (event.sourceId !== BASEMAP_SOURCE || !event.tile) return;
    cancel();
    stale = true;
  });
  map.on("idle", () => {
    if (cancelPending) return;
    if (!stale || !visible()) return onIdle(false);

    const job = matchOutlines(map);
    function slice() {
      cancelPending = undefined;
      if (map.isMoving()) return;
      if (!visible()) return onIdle(false);
      const until = performance.now() + 5;
      let result = job.next();
      while (!result.done && performance.now() < until) result = job.next();
      if (!result.done) {
        const timer = setTimeout(slice, 0);
        cancelPending = () => clearTimeout(timer);
        return;
      }
      stale = false;
      let changed = false;
      for (const id of result.value.matches) {
        const target = { source: BASEMAP_SOURCE, sourceLayer: "buildings", id };
        if (map.getFeatureState(target).hasParts) continue;
        map.setFeatureState(target, { hasParts: true });
        changed = true;
      }
      // The label pass needs the same footprints. MapLibre has already decoded them here.
      onIdle(changed, result.value.features);
    }
    if (window.requestIdleCallback) {
      const idle = window.requestIdleCallback(slice, { timeout: 100 });
      cancelPending = () => window.cancelIdleCallback(idle);
    } else {
      const timer = setTimeout(slice, 0);
      cancelPending = () => clearTimeout(timer);
    }
  });
}

/** About 150–220 m here: most buildings touch one or two cells. */
const CELL_DEG = 0.002;
const cellOf = (v: number) => Math.floor(v / CELL_DEG);
const cellKey = (x: number, y: number) => x * 1_000_000 + y;

type PointGrid = Map<number, Point[]>;

/** Tens of thousands of outlines meet thousands of parts: compare only what is close. */
export function indexPoints(points: Point[]): PointGrid {
  const grid: PointGrid = new Map();
  for (const p of points) {
    const key = cellKey(cellOf(p[0]), cellOf(p[1]));
    const cell = grid.get(key);
    if (cell) cell.push(p);
    else grid.set(key, [p]);
  }
  return grid;
}

/** Whether any indexed point lies inside the (multi)polygon. */
export function containsAny(polygons: Ring[][], grid: PointGrid): boolean {
  const bbox = bboxOf(polygons);
  if (!Number.isFinite(bbox[0])) return false;
  for (let x = cellOf(bbox[0]); x <= cellOf(bbox[2]); x++) {
    for (let y = cellOf(bbox[1]); y <= cellOf(bbox[3]); y++) {
      for (const p of grid.get(cellKey(x, y)) ?? []) {
        if (
          p[0] >= bbox[0] &&
          p[0] <= bbox[2] &&
          p[1] >= bbox[1] &&
          p[1] <= bbox[3] &&
          polygons.some((rings) => inPolygon(p, rings))
        )
          return true;
      }
    }
  }
  return false;
}

export function polygonsOf(f: Pick<GeoJSONFeature, "geometry">): Ring[][] {
  const g = f.geometry;
  if (g.type === "Polygon") return [g.coordinates as Ring[]];
  if (g.type === "MultiPolygon") return g.coordinates as Ring[][];
  return [];
}

/** Average of the outer ring's vertices (inside for the compact shapes parts usually are). */
export function representativePoint(f: Pick<GeoJSONFeature, "geometry">): Point | undefined {
  const ring = polygonsOf(f)[0]?.[0];
  if (!ring?.length) return undefined;
  let x = 0;
  let y = 0;
  for (const [px, py] of ring) {
    x += px;
    y += py;
  }
  return [x / ring.length, y / ring.length];
}

export function bboxOf(polygons: Ring[][]): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const rings of polygons)
    for (const [x, y] of rings[0] ?? []) {
      b[0] = Math.min(b[0], x);
      b[1] = Math.min(b[1], y);
      b[2] = Math.max(b[2], x);
      b[3] = Math.max(b[3], y);
    }
  return b;
}
