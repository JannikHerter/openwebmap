import type * as maplibregl from "maplibre-gl";
import { inPolygon } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";

type Ring = Array<[number, number]>;
/** A building's outline: its polygons, each an outer ring and its holes. */
export type Outline = Ring[][];

/** From here a house is big enough on the map (some 10 px) that a tap on it means that house. */
export const HOUSE_MIN_ZOOM = 15;

/** Pixels around a tap that still count as on the building (a finger is not a pointer). */
const TOLERANCE_PX = 6;

/** The building drawn under a click (or a few pixels from it), as polygons, if any. */
export function buildingAt(
  map: maplibregl.Map,
  point: { x: number; y: number },
): Outline | undefined {
  if (map.getZoom() < HOUSE_MIN_ZOOM || !map.getLayer("buildings")) return undefined;
  const r = TOLERANCE_PX;
  const query = (at: maplibregl.PointLike | [maplibregl.PointLike, maplibregl.PointLike]) =>
    map.queryRenderedFeatures(at, { layers: ["buildings"] });
  const hit = query([point.x, point.y]);
  const features = hit.length
    ? hit
    : query([
        [point.x - r, point.y - r],
        [point.x + r, point.y + r],
      ]);
  // a building before its parts: the address lies in the whole building, not in each part
  const sorted = [...features].sort(
    (a, b) => Number(a.properties.kind !== "building") - Number(b.properties.kind !== "building"),
  );
  for (const f of sorted) {
    const g = f.geometry;
    if (g.type === "Polygon") return [g.coordinates as Ring[]];
    if (g.type === "MultiPolygon") return g.coordinates as Ring[][];
  }
  return undefined;
}

/** The building itself in the search index: an address of its own, or a named building. */
const isBuilding = (p: Place) =>
  p.category === "place=house" || !!p.category?.startsWith("building=");

/**
 * The house a tap on a building means: of the places nearest the tap (nearest first), one with
 * an address inside that building, the building itself before a shop or flat in it. An
 * outbuilding without an address of its own stays a dropped pin: the neighbour's address would
 * name the wrong house. Pure.
 */
export function houseIn(nearby: Place[], outline: Outline): Place | undefined {
  const inside = nearby.filter(
    (p) =>
      (p.kind === "house" || isBuilding(p)) && outline.some((rings) => inPolygon(p.lngLat, rings)),
  );
  return inside.find(isBuilding) ?? inside[0];
}
