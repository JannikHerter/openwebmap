import type { GeoJSONFeature, MapGeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { inPolygon } from "../lib/geo.ts";
import { OCCLUDED_STATE } from "./basemap/pois.ts";
import { polygonsOf, representativePoint } from "./buildings3d.ts";
import { BASEMAP_SOURCE, BUILDINGS_3D_LAYER } from "./style.ts";

/**
 * MapLibre draws every label above the 3D buildings: a café behind a church tower shows its
 * name on the tower. It has no way to hide labels behind extrusions (Mapbox GL has one,
 * MapLibre doesn't), so we hide those POIs ourselves, through feature-state
 * (`OCCLUDED_STATE`, the POI layer's opacity).
 *
 * A POI counts as being on the roof of its own building, not on the ground: tilted far, the
 * buildings in front cover nearly every street, and hiding all ground points would empty the
 * map. So a label goes only when something else stands between the camera and its own
 * building's roof. Parts of the same building (the towers of a church) don't hide its labels.
 *
 * MapLibre's `queryRenderedFeatures` finds the buildings drawn at a screen point, but only as
 * candidates: it also reports buildings close to the camera that the line of sight passes far
 * above (seen on a phone's tall view, where it reported an 8 m house under the camera for every
 * POI). Whether one really stands in the way is measured here, on the line from the camera.
 */

type Point = [number, number];

/** A building drawn at a screen point. */
export interface Hit {
  id: string | number | undefined;
  polygons: Point[][][];
  /** Its drawn height in metres (0 for an outline drawn flat because it has parts). */
  height: number;
  /** Where its block starts, in metres above the ground (`min_height`, a part on a roof). */
  base: number;
}

function contains(building: Hit, p: Point): boolean {
  return building.polygons.some((rings) => inPolygon(p, rings));
}

/** The buildings a POI belongs to: the ones it stands in and the parts inside those. */
function sameBuilding(anchor: Point, ground: Hit[]): (hit: Hit) => boolean {
  const own = ground.filter((b) => contains(b, anchor));
  const ownIds = new Set(own.map((b) => b.id));
  return (hit) => {
    if (ownIds.has(hit.id)) return true;
    const inner = representativePoint({ geometry: geometryOf(hit) });
    return inner !== undefined && own.some((o) => contains(o, inner));
  };
}

const geometryOf = (hit: Hit): GeoJSONFeature["geometry"] => ({
  type: "MultiPolygon",
  coordinates: hit.polygons,
});

/**
 * Whether a POI is hidden. `ground` are the buildings drawn at its anchor on screen. Its spot
 * is just under its own building's roof (the ground without one); `candidatesAt(height)` gives
 * the buildings drawn where that spot is on screen (undefined when it can't be projected), and
 * `blocks(building, height)` whether one stands between the camera and the spot.
 */
export function isOccluded(
  anchor: Point,
  ground: Hit[],
  candidatesAt: (height: number) => Hit[] | undefined,
  blocks: (building: Hit, height: number) => boolean,
  /** Below the camera (a tower's roof above it has no screen point to look at). */
  ceiling = Number.POSITIVE_INFINITY,
): boolean {
  const own = ground.filter((b) => contains(b, anchor));
  // just under the roof, so the line ends in this building and doesn't graze past its edge
  const height = Math.min(ceiling, Math.max(0, ...own.map((b) => b.height - 0.5)));
  const candidates = height > 0 ? (candidatesAt(height) ?? ground) : ground;
  const same = sameBuilding(anchor, ground);
  return candidates.some((b) => !same(b) && blocks(b, height));
}

/** Metres east, north and up of the map's centre. */
export interface Local {
  e: number;
  n: number;
  u: number;
}

const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;

/**
 * Whether the straight line from `a` to `b` passes through a building's block: its footprint
 * (`footprints`, in local metres) from `base` up to `height`.
 */
export function lineHitsBlock(
  a: Local,
  b: Local,
  footprints: Point[][][],
  base: number,
  height: number,
): boolean {
  if (height <= base) return false;
  const de = b.e - a.e;
  const dn = b.n - a.n;
  for (const rings of footprints) {
    // where the line crosses the outline: between two crossings it is inside or outside
    const ts = [0, 1];
    for (const ring of rings) {
      for (let i = 0; i + 1 < ring.length; i++) {
        const p = ring[i];
        const q = ring[i + 1];
        if (!p || !q) continue;
        const ee = q[0] - p[0];
        const en = q[1] - p[1];
        const denominator = cross(de, dn, ee, en);
        if (Math.abs(denominator) < 1e-12) continue;
        const t = cross(p[0] - a.e, p[1] - a.n, ee, en) / denominator;
        const s = cross(p[0] - a.e, p[1] - a.n, de, dn) / denominator;
        if (t > 0 && t < 1 && s >= 0 && s <= 1) ts.push(t);
      }
    }
    ts.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ts.length; i++) {
      const t0 = ts[i] ?? 0;
      const t1 = ts[i + 1] ?? 1;
      if (t1 - t0 < 1e-9) continue;
      const mid = (t0 + t1) / 2;
      if (!inPolygon([a.e + de * mid, a.n + dn * mid], rings)) continue;
      const u0 = a.u + (b.u - a.u) * t0;
      const u1 = a.u + (b.u - a.u) * t1;
      if (Math.min(u0, u1) < height && Math.max(u0, u1) > base) return true;
    }
  }
  return false;
}

const EARTH_CIRCUMFERENCE = 40_075_016.686;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** What the camera's position needs of the map: its public camera state. */
export type CameraView = Pick<
  MapLibreMap,
  "getCenter" | "getZoom" | "getPitch" | "getBearing" | "getVerticalFieldOfView" | "project"
> & { getCanvas(): { clientHeight: number } };

/** The camera in local metres around the map's centre, and the way there and back. */
export interface CameraFrame {
  camera: Local;
  toLocal(p: Point, up?: number): Local;
  toLngLat(e: number, n: number): Point;
}

/**
 * Where the camera stands: `cameraToCenterDistance` (as MapLibre computes it) from the centre,
 * tilted back by the pitch, against the bearing.
 */
export function cameraFrame(map: CameraView): CameraFrame {
  const center = map.getCenter();
  const metresPerPixel =
    (EARTH_CIRCUMFERENCE * Math.cos(rad(center.lat))) / (512 * 2 ** map.getZoom());
  const fov = rad(map.getVerticalFieldOfView());
  const distance = (0.5 / Math.tan(fov / 2)) * map.getCanvas().clientHeight * metresPerPixel;
  const pitch = rad(map.getPitch());
  const bearing = rad(map.getBearing());
  const perDegreeLat = EARTH_CIRCUMFERENCE / 360;
  const perDegreeLng = perDegreeLat * Math.cos(rad(center.lat));
  return {
    camera: {
      e: -Math.sin(bearing) * Math.sin(pitch) * distance,
      n: -Math.cos(bearing) * Math.sin(pitch) * distance,
      u: Math.cos(pitch) * distance,
    },
    toLocal: ([lng, lat], up = 0) => ({
      e: (lng - center.lng) * perDegreeLng,
      n: (lat - center.lat) * perDegreeLat,
      u: up,
    }),
    toLngLat: (e, n) => [center.lng + e / perDegreeLng, center.lat + n / perDegreeLat],
  };
}

/**
 * The screen point of a spot `height` metres above the ground. MapLibre only projects points on
 * the ground, so this one takes the ground point behind it, seen from the camera. Undefined for
 * a spot as high as the camera or higher.
 */
export function screenPointAt(
  map: CameraView,
  frame: CameraFrame,
  p: Point,
  height: number,
): { x: number; y: number } | undefined {
  if (height <= 0) return map.project(p);
  const { camera } = frame;
  if (height >= camera.u) return undefined;
  const spot = frame.toLocal(p);
  const k = camera.u / (camera.u - height);
  return map.project(
    frame.toLngLat(camera.e + (spot.e - camera.e) * k, camera.n + (spot.n - camera.n) * k),
  );
}

function hitsAt(map: MapLibreMap, point: { x: number; y: number }): Hit[] {
  return map
    .queryRenderedFeatures([point.x, point.y], { layers: [BUILDINGS_3D_LAYER] })
    .map((f) => ({
      id: f.id,
      polygons: polygonsOf(f),
      height: f.state?.hasParts ? 0 : Number(f.properties.height ?? 8),
      base: Number(f.properties.min_height ?? 0),
    }));
}

/** Whether the map hides this feature behind a building (for clicks and the keyboard). */
export const occluded = (f: Pick<MapGeoJSONFeature, "state">): boolean =>
  f.state?.[OCCLUDED_STATE] === true;

/** How long one slice of the work may take: the map stays responsive while it runs. */
const SLICE_MS = 8;

/**
 * Checks the POIs in view whenever the tilted map comes to rest (or new tiles arrive) and
 * hides the ones behind buildings. A query per POI takes about a millisecond, so it runs in
 * slices between frames and starts over when the map moves again; while it moves, the labels
 * keep what the last check found.
 */
export function trackLabelOcclusion(map: MapLibreMap): { invalidate: () => void } {
  let stale = true;
  let running = false;
  let anyHidden = false;
  const later = (run: () => void) => setTimeout(run, 0);

  const set = (f: MapGeoJSONFeature, hidden: boolean) => {
    if (occluded(f) === hidden) return;
    map.setFeatureState(
      { source: BASEMAP_SOURCE, sourceLayer: "pois", id: f.id as string | number },
      { [OCCLUDED_STATE]: hidden },
    );
    if (hidden) anyHidden = true;
  };

  const run = () => {
    if (running) return;
    stale = false;
    const flat =
      !map.getLayer(BUILDINGS_3D_LAYER) ||
      map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility") !== "visible";
    // on 3D terrain the buildings stand on slopes, and the line from the camera here assumes
    // level ground: the labels stay drawn as MapLibre draws them
    if (flat || map.getTerrain() || !map.getLayer("pois")) {
      if (anyHidden) map.removeFeatureState({ source: BASEMAP_SOURCE, sourceLayer: "pois" });
      anyHidden = false;
      return;
    }
    running = true;
    const frame = cameraFrame(map);
    const seen = new Set<string | number>();
    const pois: { f: MapGeoJSONFeature; anchor: Point }[] = [];
    for (const f of map.queryRenderedFeatures({ layers: ["pois"] })) {
      if (f.id === undefined || f.geometry.type !== "Point" || seen.has(f.id)) continue;
      seen.add(f.id);
      pois.push({ f, anchor: f.geometry.coordinates as Point });
    }
    const blocks = (anchor: Point) => (building: Hit, height: number) => {
      const footprints = building.polygons.map((rings) =>
        rings.map((ring) =>
          ring.map((p): Point => {
            const l = frame.toLocal(p);
            return [l.e, l.n];
          }),
        ),
      );
      const spot = frame.toLocal(anchor, height);
      return lineHitsBlock(frame.camera, spot, footprints, building.base, building.height);
    };
    let next = 0;
    const slice = () => {
      // moved meanwhile: the screen points are wrong now, the next rest starts over
      if (map.isMoving()) {
        running = false;
        stale = true;
        return;
      }
      // new tiles or flattened outlines at rest: no idle may follow, so start over now
      if (stale) {
        running = false;
        later(run);
        return;
      }
      const until = performance.now() + SLICE_MS;
      while (next < pois.length && performance.now() < until) {
        const poi = pois[next++];
        if (!poi) break;
        const { f, anchor } = poi;
        const ground = hitsAt(map, map.project(anchor));
        const hidden = isOccluded(
          anchor,
          ground,
          (height) => {
            const at = screenPointAt(map, frame, anchor, height);
            return at && hitsAt(map, at);
          },
          blocks(anchor),
          frame.camera.u - 1,
        );
        set(f, hidden);
      }
      if (next < pois.length) later(slice);
      else running = false;
    };
    slice();
  };

  // a resized map (the phone's layout settling, a turned phone) moves the labels without a move
  for (const event of ["moveend", "resize"] as const)
    map.on(event, () => {
      stale = true;
    });
  map.on("sourcedata", (event) => {
    if (event.sourceId === BASEMAP_SOURCE && event.tile) stale = true;
  });
  // tilting on and off switches the buildings; a new style (light/dark) has new tiles
  map.on("styledata", () => {
    stale = true;
  });
  map.on("idle", () => {
    if (stale) run();
  });
  // the caller's change repaints the map, and the idle after it checks again
  return {
    invalidate: () => {
      stale = true;
    },
  };
}
