import type { GeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { BASEMAP_SOURCE, BUILDINGS_3D_LAYER } from "./style.ts";

type Ring = Array<[number, number]>;

/**
 * OSM convention for 3D buildings: when a building has `building:part`s, only the parts are
 * drawn — the outline usually carries the height of the tallest part (Kölner Dom: a 157 m
 * block over the whole cathedral). The tiles don't say which outlines have parts, so we find
 * them geometrically in the loaded tiles and mark them with feature-state `hasParts`, which
 * the extrusion layer draws flat.
 */
export function hideOutlinesWithParts(map: MapLibreMap): void {
  if (map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility") !== "visible") return;
  const features = map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: "buildings" });
  const parts: Array<[number, number]> = [];
  const outlines: GeoJSONFeature[] = [];
  for (const f of features) {
    if (f.properties.kind === "building_part") {
      const p = representativePoint(f);
      if (p) parts.push(p);
    } else if (f.properties.kind === "building" && f.id !== undefined) {
      outlines.push(f);
    }
  }
  if (!parts.length) return;
  for (const outline of outlines) {
    const target = { source: BASEMAP_SOURCE, sourceLayer: "buildings", id: outline.id };
    if (map.getFeatureState(target).hasParts) continue;
    const polygons = polygonsOf(outline);
    const bbox = bboxOf(polygons);
    const contains = parts.some(
      (p) =>
        p[0] >= bbox[0] &&
        p[0] <= bbox[2] &&
        p[1] >= bbox[1] &&
        p[1] <= bbox[3] &&
        polygons.some((rings) => inPolygon(p, rings)),
    );
    if (contains) map.setFeatureState(target, { hasParts: true });
  }
}

function polygonsOf(f: GeoJSONFeature): Ring[][] {
  const g = f.geometry;
  if (g.type === "Polygon") return [g.coordinates as Ring[]];
  if (g.type === "MultiPolygon") return g.coordinates as Ring[][];
  return [];
}

/** Average of the outer ring's vertices (inside for the compact shapes parts usually are). */
function representativePoint(f: GeoJSONFeature): [number, number] | undefined {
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

/** Even-odd ray casting over all rings (holes included). */
export function inPolygon([x, y]: [number, number], rings: Ring[]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (!a || !b) continue;
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    }
  }
  return inside;
}
