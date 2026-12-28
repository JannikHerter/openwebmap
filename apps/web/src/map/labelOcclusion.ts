import type { GeoJSONFeature, MapGeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { MAX_BORDER_HEIGHT } from "../../maplibre-sites.ts";
import { inPolygon } from "../lib/geo.ts";
import { EXTRA_POI_LAYER, OCCLUDED_STATE, POI_LAYERS } from "./basemap/pois.ts";
import { bboxOf, extraChurches, polygonsOf, representativePoint } from "./buildings3d.ts";
import {
  BASEMAP_SOURCE,
  BUILDINGS_3D_LAYER,
  CANOPY_LAYER,
  OVERLAY_SOURCE,
  SKYLINE_METRES,
} from "./style.ts";

/**
 * A café behind a church tower can put its name on the tower. Use feature-state
 * (`OCCLUDED_STATE`, the POI layer's opacity) to hide the whole label and icon
 * together. Street names and house numbers use the depth buffer in the detailed
 * view instead (maplibre-buildings.ts).
 *
 * A POI counts as being on the roof of its own building, not on the ground: tilted far, the
 * buildings in front cover nearly every street, and hiding all ground points would empty the
 * map. So a label goes only when something else stands between the camera and its own
 * building's roof. Parts of the same building (the towers of a church) don't hide its labels.
 *
 * The shadows of loaded buildings and MapLibre's point queries give us candidates. A query
 * can report buildings that the line of sight passes far above (on a tall phone it reported
 * an 8 m house under the camera for every POI). We test the line from the camera ourselves.
 */

type Point = [number, number];

/** A building that might cover a label. */
export interface Hit {
  /** The tiles leave it out where no building part is near (apps/web/scripts/basemap-keep.ts). */
  id: string | number | undefined;
  polygons: Point[][][];
  /** Its drawn height in metres (0 for an outline drawn flat because it has parts). */
  height: number;
  /** Where its block starts, in metres above the ground (`min_height`, a part on a roof). */
  base: number;
  /** Confirm with a rendered query if this is the only evidence of a blocker. */
  verify?: boolean;
}

function contains(building: Hit, p: Point): boolean {
  return building.polygons.some((rings) => inPolygon(p, rings));
}

/** The buildings a POI belongs to: the ones it stands in and the parts inside those. */
function sameBuilding(own: Hit[]): (hit: Hit) => boolean {
  if (!own.length) return () => false;
  return (hit) => {
    if (own.some((o) => (o.id === undefined ? sameShape(o, hit) : o.id === hit.id))) return true;
    const inner = representativePoint({ geometry: geometryOf(hit) });
    return inner !== undefined && own.some((o) => contains(o, inner));
  };
}

/** One building twice, from two questions to the map: only a building in one tile has no id. */
function sameShape(a: Hit, b: Hit): boolean {
  const [p, q] = [a.polygons[0]?.[0], b.polygons[0]?.[0]];
  return (
    b.id === undefined &&
    !!p &&
    p.length === q?.length &&
    p.every(([x, y], i) => x === q[i]?.[0] && y === q[i][1])
  );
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
  const same = sameBuilding(own);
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

function building(f: GeoJSONFeature, hasParts: boolean, borderHeight?: number): Hit {
  return {
    id: f.id,
    polygons: polygonsOf(f),
    height: hasParts
      ? 0
      : Number(f.properties.height ?? f.properties.owmHeight ?? borderHeight ?? 8),
    base: Number(f.properties.min_height ?? 0),
  };
}

function hitsAt(map: MapLibreMap, point: { x: number; y: number }): Hit[] {
  return map
    .queryRenderedFeatures([point.x, point.y], { layers: [BUILDINGS_3D_LAYER] })
    .map((f) =>
      building(
        f,
        f.state?.hasParts,
        f.state?.borderHeight && map.getLayer(CANOPY_LAYER) ? f.state.borderHeight : undefined,
      ),
    );
}

interface Poi {
  f: MapGeoJSONFeature;
  anchor: Point;
  candidates: Hit[];
  queryGround: boolean;
}

function tileBounds(f: GeoJSONFeature) {
  const size = 2 ** f._z;
  const lat = (row: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / size))) * 180) / Math.PI;
  return {
    x: f._x,
    y: f._y,
    z: f._z,
    west: (360 * f._x) / size - 180,
    east: (360 * (f._x + 1)) / size - 180,
    north: lat(f._y),
    south: lat(f._y + 1),
  };
}

/**
 * Sort the few hundred anchors by longitude. A ray can only hit a block
 * if the anchor lies between its footprint and its roof projected onto the ground. In the
 * local frame longitude and latitude are linear, so we can bound that whole shadow before
 * converting any vertices to metres. For a roof above the camera the shadow is unbounded.
 */
function* collectCandidates(
  map: MapLibreMap,
  frame: CameraFrame,
  pois: Poi[],
  decoded?: GeoJSONFeature[],
) {
  const sorted = [...pois].sort((a, b) => a.anchor[0] - b.anchor[0]);
  const { camera } = frame;
  const [x, y] = frame.toLngLat(camera.e, camera.n);
  const minZoom = map.getLayer(BUILDINGS_3D_LAYER)?.minzoom ?? 0;
  const detailed = !!map.getLayer(CANOPY_LAYER);
  const features = decoded ?? map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: "buildings" });
  yield;
  let count = 0;
  let tile: ReturnType<typeof tileBounds> | undefined;
  for (const f of features) {
    if (++count % 32 === 0) yield;
    if (f.properties.kind !== "building" && f.properties.kind !== "building_part") continue;
    // At high pitch distant tiles can be below the extrusion layer's minimum zoom.
    if (f._z < minZoom) continue;
    if (
      detailed &&
      f._z < 15 &&
      f.properties.kind === "building" &&
      (f.properties.height ?? 0) < SKYLINE_METRES
    )
      continue;
    const shared =
      detailed &&
      f.id !== undefined &&
      f.properties.height == null &&
      f.properties.owmHeight == null;
    const hit = building(f, false);
    const [w, s, e, n] = bboxOf(hit.polygons);
    if (!tile || tile.x !== f._x || tile.y !== f._y || tile.z !== f._z) tile = tileBounds(f);
    // MapLibre indexes only rings overlapping the tile, not the copies in its buffer.
    if (w >= tile.east || e < tile.west || s > tile.north || n <= tile.south) continue;
    // Bound the shadow first. Query feature-state only when a label
    // could be hidden, including by a taller slice in an adjacent tile.
    const height = shared ? MAX_BORDER_HEIGHT : hit.height;
    const scale = height >= camera.u ? Infinity : camera.u / (camera.u - Math.max(0, height));
    const west = w < x ? x + (w - x) * scale : w;
    const east = e > x ? x + (e - x) * scale : e;
    const south = s < y ? y + (s - y) * scale : s;
    const north = n > y ? y + (n - y) * scale : n;
    let start = 0;
    let end = sorted.length;
    while (start < end) {
      const mid = (start + end) >>> 1;
      if ((sorted[mid]?.anchor[0] ?? Infinity) < west) start = mid + 1;
      else end = mid;
    }
    let checked = false;
    for (let i = start; i < sorted.length; i++) {
      const poi = sorted[i];
      if (!poi || poi.anchor[0] > east) break;
      if (poi.anchor[1] < south || poi.anchor[1] > north) continue;
      if (!checked && f.id !== undefined) {
        checked = true;
        const state = map.getFeatureState({
          source: BASEMAP_SOURCE,
          sourceLayer: "buildings",
          id: f.id,
        });
        if (state.hasParts) hit.height = 0;
        else if (shared && state.borderHeight) hit.height = state.borderHeight;
      }
      // MapLibre selects tiles by the bounds from camera to query point, with padding.
      // A buffered copy may be outside that selection, even when it contains the anchor.
      const [lng, lat] = poi.anchor;
      const buffered =
        Math.max(x, lng) < tile.west ||
        Math.min(x, lng) > tile.east ||
        Math.max(y, lat) < tile.south ||
        Math.min(y, lat) > tile.north;
      // A raised part needn't cover the ground point. And on a wall, projection rounding
      // can put the point on either side. Let MapLibre decide ownership in these cases.
      if (lng >= w && lng <= e && lat >= s && lat <= n && contains(hit, poi.anchor)) {
        const margin = 1e-8; // about a millimetre
        if (
          hit.base > 0 ||
          buffered ||
          !contains(hit, [lng - margin, lat]) ||
          !contains(hit, [lng + margin, lat]) ||
          !contains(hit, [lng, lat - margin]) ||
          !contains(hit, [lng, lat + margin])
        ) {
          poi.queryGround = true;
        }
      }
      // When a tower reaches above the camera, its projected faces can miss a point
      // even though the sight line crosses its footprint.
      if (hit.height >= camera.u) hit.verify = true;
      poi.candidates.push(buffered ? { ...hit, verify: true } : hit);
    }
  }
}

/** Whether the map hides this feature behind a building (for clicks and the keyboard). */
export const occluded = (f: Pick<MapGeoJSONFeature, "state">): boolean =>
  f.state?.[OCCLUDED_STATE] === true;

/** How long one slice of the work may take: the map stays responsive while it runs. */
const SLICE_MS = 8;

/**
 * Checks the POIs in view whenever the tilted map comes to rest (or new tiles arrive) and
 * hides the ones behind buildings. Both the building scan and the visibility checks run in
 * slices between frames and start over when the map moves again; while it moves, the labels
 * keep what the last check found.
 */
export function trackLabelOcclusion(
  map: MapLibreMap,
): (changed: boolean, features?: GeoJSONFeature[]) => void {
  let stale = true;
  let pending: GeoJSONFeature[] | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let anyHidden = false;
  const invalidate = () => {
    pending = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    stale = true;
  };

  const set = (f: MapGeoJSONFeature, hidden: boolean) => {
    if (occluded(f) === hidden) return;
    map.setFeatureState(
      { source: f.source, sourceLayer: f.sourceLayer, id: f.id as string | number },
      { [OCCLUDED_STATE]: hidden },
    );
    if (hidden) anyHidden = true;
  };

  const run = (features?: GeoJSONFeature[]) => {
    stale = false;
    const flat =
      !map.getLayer(BUILDINGS_3D_LAYER) ||
      map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility") !== "visible";
    // on 3D terrain the buildings stand on slopes, and the line from the camera here assumes
    // level ground: the labels stay drawn as MapLibre draws them
    const terrain = !flat && map.getTerrain();
    const layers = (terrain ? [EXTRA_POI_LAYER] : POI_LAYERS).filter((l) => map.getLayer(l));
    // Reuse the label pass to find named churches in the regional overlay.
    const labels = !flat && layers.length ? map.queryRenderedFeatures({ layers }) : [];
    if (labels.length) extraChurches(map, labels);
    if (flat || terrain || !layers.length) {
      if (anyHidden)
        for (const source of [BASEMAP_SOURCE, OVERLAY_SOURCE])
          if (map.getSource(source)) map.removeFeatureState({ source, sourceLayer: "pois" });
      anyHidden = false;
      return;
    }
    const frame = cameraFrame(map);
    // ids are unique per source: the basemap's and our extra POIs' can be the same number
    const seen = new Set<string>();
    const pois: Poi[] = [];
    for (const f of labels) {
      const key = `${f.source}:${f.id}`;
      if (f.id === undefined || f.geometry.type !== "Point" || seen.has(key)) continue;
      seen.add(key);
      pois.push({ f, anchor: f.geometry.coordinates as Point, candidates: [], queryGround: false });
    }
    // For a handful of labels, point queries cost less than scanning all loaded tiles.
    const scan = pois.length >= 16 ? collectCandidates(map, frame, pois, features) : undefined;
    const local = new Map<Hit, Point[][][]>();
    const blocks = (anchor: Point) => (building: Hit, height: number) => {
      if (building.height <= height) return false;
      const footprints =
        local.get(building) ??
        building.polygons.map((rings) =>
          rings.map((ring) =>
            ring.map((p): Point => {
              const l = frame.toLocal(p);
              return [l.e, l.n];
            }),
          ),
        );
      local.set(building, footprints);
      const spot = frame.toLocal(anchor, height);
      return lineHitsBlock(frame.camera, spot, footprints, building.base, building.height);
    };
    function* checkLabels() {
      if (scan) yield* scan;
      for (const { f, anchor, candidates, queryGround } of pois) {
        const ground = scan && !queryGround ? candidates : hitsAt(map, map.project(anchor));
        const check = blocks(anchor);
        const ceiling = frame.camera.u - 1;
        const rendered = (height: number) => {
          const at = screenPointAt(map, frame, anchor, height);
          return at && hitsAt(map, at);
        };
        // A roof clamped just below the camera projects far beyond the buildings in view.
        let verifyAt: number | undefined;
        const hidden = isOccluded(
          anchor,
          ground,
          (height) => (scan && height < ceiling ? candidates : rendered(height)),
          (b, h) => {
            if (!check(b, h)) return false;
            if (!b.verify) return true;
            verifyAt = h;
            return false;
          },
          ceiling,
        );
        if (!hidden && verifyAt !== undefined) {
          // Only repeat the query at the disputed height. Ownership is already known.
          const hits = verifyAt === 0 ? hitsAt(map, map.project(anchor)) : ground;
          set(f, isOccluded(anchor, hits, rendered, check, ceiling));
        } else set(f, hidden);
        yield;
      }
    }
    const job = checkLabels();
    const slice = () => {
      timer = undefined;
      if (map.isMoving()) return invalidate();
      const until = performance.now() + SLICE_MS;
      do {
        if (job.next().done) return;
      } while (performance.now() < until);
      timer = setTimeout(slice, 0);
    };
    slice();
  };

  // Cancel the current pass before waiting for the next settled view. A resize
  // can shift labels without a move, and a style change can switch buildings off.
  for (const event of ["movestart", "resize", "styledata", "remove"] as const)
    map.on(event, invalidate);
  map.on("sourcedata", (event) => {
    if ((event.sourceId === BASEMAP_SOURCE || event.sourceId === OVERLAY_SOURCE) && event.tile)
      invalidate();
  });
  // Check only after the outlines are known. If they changed, first let MapLibre
  // repaint the flattened buildings so a point query sees the new heights.
  return (changed, features) => {
    if (changed) {
      invalidate();
      pending = features;
    } else if (stale) {
      run(features ?? pending);
      pending = undefined;
    }
  };
}
