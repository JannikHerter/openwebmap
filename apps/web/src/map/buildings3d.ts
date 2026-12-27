import type { GeoJSONFeature, MapGeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { inPolygon } from "../lib/geo.ts";
import { BASEMAP_SOURCE, BUILDINGS_3D_LAYER, CANOPY_LAYER, OVERLAY_SOURCE } from "./style.ts";

type Point = [number, number];
type Ring = Point[];

/** A monument register can name a church that is missing from the basemap POIs.
 * Its label already lives on the map in the extra layer. Pass its position to
 * the tile workers and reparse only the affected tiles, without holding up the
 * first draw or the next pan on the arrival of another source. */
export function extraChurches(map: MapLibreMap, labels: MapGeoJSONFeature[]) {
  if (!map.getLayer(CANOPY_LAYER) || map.getZoom() < 15) return;
  const found = labels.filter(
    (f) =>
      f.source === OVERLAY_SOURCE &&
      f.properties.kind === "place_of_worship" &&
      f.properties.kind_detail === "christian",
  );
  if (!found.length) return;
  const points = (map.getGlobalState().owmChurches ?? []) as { x: number; y: number }[];
  const visible: { x: number; y: number }[] = [];
  const tiles: { x: number; y: number; z: number }[] = [];
  for (const f of found) {
    const { _x: x, _y: y, _z: z, _vectorTileFeature: feature } = f;
    const p = feature.loadGeometry()[0]?.[0];
    if (!p) continue;
    const a = (x + p.x / feature.extent) / 2 ** z,
      b = (y + p.y / feature.extent) / 2 ** z;
    if (visible.some((p) => p.x === a && p.y === b)) continue;
    visible.push({ x: a, y: b });
    if (points.some((p) => p.x === a && p.y === b)) continue;
    if (!tiles.some((t) => t.x === x && t.y === y && t.z === z)) tiles.push({ x, y, z });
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
  const matches = new Set<string | number>();
  const features = map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: "buildings" });
  yield;
  const parts: Part[] = [];
  const outlines: GeoJSONFeature[] = [];
  let checked = 0;
  for (const f of features) {
    if (++checked % 32 === 0) yield;
    if (f.properties.kind === "building_part") {
      const p = representativePoint(f);
      if (p)
        parts.push({ p, ground: !(f.properties.min_height > 0), area: footprint(polygonsOf(f)) });
    } else if (f.properties.kind === "building" && f.id !== undefined) {
      outlines.push(f);
    }
  }
  if (!parts.length) return { matches, features };
  const grid = indexParts(parts);
  for (const outline of outlines) {
    if (++checked % 32 === 0) yield;
    const id = outline.id;
    if (id !== undefined && !matches.has(id) && coveredByParts(polygonsOf(outline), grid)) {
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

interface Part {
  p: Point;
  ground: boolean;
  area: number;
}

// Compare areas inside the same outline. The common metres-per-degree
// conversion cancels. Vector tile rings have opposite windings at holes.
function footprint(polygons: Ring[][]) {
  let twice = 0;
  for (const polygon of polygons)
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1] as Point,
          b = ring[i] as Point;
        twice += (a[0] - b[0]) * (a[1] + b[1]);
      }
    }
  return Math.abs(twice) * 0.5;
}

/** Tens of thousands of outlines meet thousands of parts: compare only what is close. */
export function indexParts(parts: Part[]) {
  const grid = new Map<number, Part[]>();
  for (const part of parts) {
    const key = cellKey(cellOf(part.p[0]), cellOf(part.p[1]));
    const cell = grid.get(key);
    if (cell) cell.push(part);
    else grid.set(key, [part]);
  }
  return grid;
}

/** Replacing a whole house with a porch or a rooftop extension would leave
 * a mostly empty footprint or a floating upper floor. Look for a base at
 * ground level and enough parts to account for at least half the footprint.
 * Areas can overlap, so this is deliberately a cheap approximation. */
export function coveredByParts(polygons: Ring[][], grid: ReturnType<typeof indexParts>): boolean {
  const bbox = bboxOf(polygons);
  if (!Number.isFinite(bbox[0])) return false;
  let total = 0,
    ground = false;
  let minimum: number | undefined;
  for (let x = cellOf(bbox[0]); x <= cellOf(bbox[2]); x++) {
    for (let y = cellOf(bbox[1]); y <= cellOf(bbox[3]); y++) {
      for (const part of grid.get(cellKey(x, y)) ?? []) {
        const { p } = part;
        if (
          p[0] >= bbox[0] &&
          p[0] <= bbox[2] &&
          p[1] >= bbox[1] &&
          p[1] <= bbox[3] &&
          polygons.some((rings) => inPolygon(p, rings))
        ) {
          ground ||= part.ground;
          total += part.area;
          minimum ??= 0.5 * footprint(polygons);
          if (ground && total >= minimum) return true;
        }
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
