import type { GeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { inPolygon } from "../lib/geo.ts";
import { BASEMAP_SOURCE, BUILDINGS_3D_LAYER } from "./style.ts";

type Point = [number, number];
type Ring = Point[];

/**
 * OSM convention for 3D buildings: when a building has `building:part`s, only the parts are
 * drawn — the outline usually carries the height of the tallest part (Kölner Dom: a 157 m
 * block over the whole cathedral). The tiles don't say which outlines have parts, so we find
 * them geometrically in the loaded tiles and mark them with feature-state `hasParts`, which
 * the extrusion layer draws flat.
 */
function hideOutlinesWithParts(map: MapLibreMap): boolean {
  const features = map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: "buildings" });
  const parts: Point[] = [];
  const outlines: GeoJSONFeature[] = [];
  for (const f of features) {
    if (f.properties.kind === "building_part") {
      const p = representativePoint(f);
      if (p) parts.push(p);
    } else if (f.properties.kind === "building" && f.id !== undefined) {
      outlines.push(f);
    }
  }
  if (!parts.length) return false;
  let changed = false;
  const grid = indexPoints(parts);
  for (const outline of outlines) {
    const polygons = polygonsOf(outline);
    if (!containsAny(polygons, grid)) continue;
    const target = { source: BASEMAP_SOURCE, sourceLayer: "buildings", id: outline.id };
    if (map.getFeatureState(target).hasParts) continue;
    map.setFeatureState(target, { hasParts: true });
    changed = true;
  }
  return changed;
}

/**
 * Runs the matching when the map is at rest and new building tiles have arrived. Scanning all
 * loaded buildings takes tens of milliseconds, so it never runs during a movement.
 * `onChange` hears when outlines were flattened (what hides the labels behind them changed).
 */
export function trackBuildingParts(map: MapLibreMap, onChange?: () => void): void {
  let stale = true;
  let scheduled = false;
  const idleSoon = window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 0));
  const scan = () => {
    scheduled = false;
    if (!stale || map.isMoving() || !map.getLayer(BUILDINGS_3D_LAYER)) return;
    if (map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility") !== "visible") return;
    stale = false;
    if (hideOutlinesWithParts(map)) onChange?.();
  };
  map.on("sourcedata", (event) => {
    if (event.sourceId === BASEMAP_SOURCE && event.tile) stale = true;
  });
  map.on("idle", () => {
    if (!stale || scheduled) return;
    scheduled = true;
    idleSoon(scan);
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

function bboxOf(polygons: Ring[][]): [number, number, number, number] {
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
