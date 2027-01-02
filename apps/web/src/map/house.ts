import type * as maplibregl from "maplibre-gl";
import { bboxOf, distanceM, inPolygon, type LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { polygonsOf } from "./buildings3d.ts";
import { BUILDINGS_3D_LAYER } from "./style.ts";

/** A building's outline: its polygons, each an outer ring and its holes. */
export type Outline = LngLat[][][];

/** From here a house is big enough on the map (some 10 px) that a tap on it means that house. */
export const HOUSE_MIN_ZOOM = 15;

/** Pixels around a tap that still count as on the building (a finger is not a pointer). */
const TOLERANCE_PX = 6;

/** A vertex average can land in a courtyard. Cut each polygon across its middle and
 * take the nearest solid span's midpoint. Only done for a tap on a 3D building. */
function roofPoint(outline: Outline, ground: LngLat): LngLat | undefined {
  let best: LngLat | undefined;
  for (const rings of outline) {
    const [, s, , n] = bboxOf(rings[0] ?? []);
    const y = (s + n) / 2;
    const xs: number[] = [];
    for (const ring of rings) {
      let a = ring[0];
      for (const b of ring) {
        if (a && a[1] > y !== b[1] > y)
          xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
        a = b;
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 2) {
      const left = xs[i - 1] as number;
      const right = xs[i] as number;
      if (left === right) continue;
      const p: LngLat = [(left + right) / 2, y];
      if (!best || distanceM(p, ground) < distanceM(best, ground)) best = p;
    }
  }
  return best;
}

/** The building drawn under a click (or a few pixels from it) and where to look for its address. */
export function buildingAt(
  map: maplibregl.Map,
  point: { x: number; y: number },
  ground: LngLat,
): { outline: Outline; lngLat: LngLat } | undefined {
  if (map.getZoom() < HOUSE_MIN_ZOOM || !map.getLayer("buildings")) return undefined;
  const layer =
    map.getLayer(BUILDINGS_3D_LAYER) &&
    map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility") === "visible"
      ? BUILDINGS_3D_LAYER
      : "buildings";
  const r = TOLERANCE_PX;
  const query = (at: maplibregl.PointLike | [maplibregl.PointLike, maplibregl.PointLike]) =>
    map.queryRenderedFeatures(at, { layers: [layer] });
  const hit = query([point.x, point.y]);
  const features = hit.length
    ? hit
    : query([
        [point.x - r, point.y - r],
        [point.x + r, point.y + r],
      ]);
  const front = features[0];
  if (!front) return undefined;
  let outline = polygonsOf(front);
  const center = layer === BUILDINGS_3D_LAYER ? roofPoint(outline, ground) : undefined;
  // Extrusions are nearest first. A tower's parent lies flat at its base, so the
  // buildings under the tapped pixel can all be unrelated houses behind it.
  if (front.properties.kind === "building_part") {
    const below = center ? query(map.project(center)) : features;
    const parent = below.find(
      (f) =>
        f.properties.kind === "building" &&
        (!center || polygonsOf(f).some((rings) => inPolygon(center, rings))),
    );
    if (parent) outline = polygonsOf(parent);
  }
  // At 60° the ground point behind a 20 m roof can be a whole street away.
  const lngLat = center && !outline.some((rings) => inPolygon(ground, rings)) ? center : ground;
  return { outline, lngLat };
}

/** The building itself in the search index, not a shop or flat in it. */
export const isBuilding = (p: Place) =>
  p.category === "place=house" || !!p.category?.startsWith("building=");

/**
 * The house a tap on a building means: of the places nearest the tap (nearest first), one with
 * an address inside that building, the building itself before a shop or flat in it. An
 * outbuilding without an address of its own stays a dropped pin: the neighbour's address would
 * name the wrong house. Pure.
 */
export function houseIn(nearby: Place[], outline: Outline): Place | undefined {
  const inside = nearby.filter(
    (p) => p.addr?.housenumber && outline.some((rings) => inPolygon(p.lngLat, rings)),
  );
  return inside.find(isBuilding) ?? inside[0];
}
