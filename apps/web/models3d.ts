/** Loaded by the tile worker on its first detailed, tilted tile. */

import { pier, pitch, stands } from "./maplibre-grounds.ts";
import {
  type Bucket,
  bufferOnly,
  covering,
  type Outline,
  type Point,
  roof,
} from "./maplibre-roofs.ts";
import { type Neighbours, neighbours, type Sites, sourceTileKey, unit } from "./maplibre-sites.ts";
import { lowHall, platform, station, stationContext } from "./maplibre-stations.ts";
import { frame, sourceEdge } from "./maplibre-structures.ts";
import { type Transport, transport } from "./maplibre-transport.ts";
import { canopy, type Paths } from "./maplibre-woods.ts";
import { works } from "./maplibre-works.ts";

export { mark } from "./maplibre-roofs.ts";

type Inputs = Parameters<typeof neighbours>;

interface Context {
  transport?: Transport;
  facilities?: ReturnType<typeof stationContext>;
  zones?: Sites;
  sports?: Sites["sports"];
  paths?: Paths;
  nearby?: Neighbours | undefined;
  heights?: Uint8Array;
}

export function prepare(
  bucket: Bucket,
  features: Inputs[0],
  sources: Paths & { pois?: Inputs[1] },
  index: {
    owmHeights?: Uint8Array;
    owmRings?: Record<number, Point[][]>;
    owmBorderHeights?: Record<number, number>;
    owmChurchIds?: number[];
  },
  tile: Point & { z: number },
  parent: Inputs[2],
  shapes: Inputs[3],
  state?: { owmChurches?: Point[]; owmChurchIds?: Record<string, number[]>; owmTerrain?: boolean },
): Context {
  if (bucket.layerIds[0] === "owm-transport-3d") {
    return {
      transport: {
        roads: sources.roads,
        terrain: state?.owmTerrain,
        passages: parent?.passages,
        viaducts: parent?.supports ? stationContext(parent, tile, index)?.spans : undefined,
      },
    };
  }
  if (bucket.layerIds[0] === "owm-canopy")
    return {
      facilities: stationContext(parent, tile, index),
      sports: parent?.sports,
      paths: { roads: sources.roads, buildings: sources.buildings },
    };
  const facilities = stationContext(parent, tile, index);
  const nearby = neighbours(
    features,
    sources.pois,
    parent,
    shapes,
    tile,
    state?.owmChurches,
    state?.owmChurchIds?.[sourceTileKey(tile.x, tile.y, tile.z)],
  );
  if (nearby?.churchIds) index.owmChurchIds = nearby.churchIds;
  // One byte per feature for queries, even for shapes without a feature id.
  const heights = new Uint8Array(features.length);
  index.owmHeights = heights;
  if (nearby && nearby.typical >= 9) index.owmBorderHeights = nearby.borderHeights;
  // Only ids near parts need an intact footprint for matching. A Point
  // from the vector tile decoder isn't transferable, so copy its coordinates.
  if (parent)
    features.forEach(({ feature: f }, i) => {
      if (f.id == null) return;
      const whole = shapes.get(f.properties);
      if (facilities && facilities.platforms.length >= 2) lowHall(facilities, f, whole);
      if (!whole?.rings) return;
      const pad = Math.max(128, Math.round(f.extent / 32));
      const limit = f.extent + pad;
      if (!whole.ring.some(({ x, y }) => x < -pad || y < -pad || x > limit || y > limit)) return;
      index.owmRings ??= {};
      index.owmRings[i] = whole.rings.map((ring) => ring.map(({ x, y }) => ({ x, y })));
    });
  return {
    nearby,
    heights,
    zones: parent?.works || parent?.water || parent?.pitches ? parent : undefined,
    facilities,
  };
}

export function model(
  bucket: Bucket,
  center: Parameters<typeof roof>[1],
  tile: Parameters<typeof roof>[2],
  feature: Parameters<typeof roof>[3],
  polygon: Point[][],
  whole: Outline | undefined,
  local: Context | undefined,
) {
  if (!local) return false;
  if (bucket.layerIds[0] === "owm-transport-3d") {
    center.sampleCount = 1;
    transport(bucket, tile, feature.properties, polygon, local.transport);
    return true;
  }
  if (!polygon[0] || bufferOnly(polygon[0])) return true;
  if (local.paths) {
    if (feature.properties.kind === "pitch")
      return pitch(bucket, center, tile, polygon, whole, local.sports);
    if (feature.properties.kind === "pier") return pier(bucket, tile, polygon[0], whole);
    if (feature.properties.kind === "platform")
      return platform(bucket, tile, polygon, whole, local.facilities);
    return canopy(bucket, center, tile, feature, polygon, local.paths);
  }
  const result = building(bucket, center, tile, feature, polygon, whole, local);
  const { kind, height, min_height: base = 0, owmHeight } = feature.properties;
  // A tower above a podium can have a separate outline. Require room
  // for several storeys, leaving narrow shafts and footbridges bare.
  let upper = false;
  if (
    !result &&
    kind === "building_part" &&
    base > 0 &&
    height !== undefined &&
    height - base >= 10
  ) {
    const ring = whole?.ring ?? polygon[0];
    const f = ring.length <= 128 && frame(ring, whole?.factor ?? 1, unit(tile));
    if (f) {
      // Low round drums support domes. A much taller cylinder can be
      // occupied floors. A wide, shallow roof slab is weak evidence too.
      const rise = height - base;
      const drum =
        ring.length >= 9 &&
        f.width > 0.84 * f.length &&
        f.fill >= 0.7 &&
        f.fill <= 0.88 &&
        rise < f.length;
      // At a source boundary only the two heights survive the cut intact.
      upper = sourceEdge(f, tile)
        ? rise >= Math.max(24, base)
        : f.width >= 12 &&
          f.length >= 16 &&
          f.fill >= 0.55 &&
          ((!drum && rise >= 0.4 * f.width) ||
            (f.length <= 110 && !!local.nearby?.stacked(f, base, height, true)));
    }
  }
  // Symbol layout follows extrusion layout. Use the same evidence for
  // raising a number as for drawing the floors above it.
  if (
    tile.z >= 18 &&
    local.nearby &&
    (kind === "building" || kind === "building_part") &&
    (base <= 0 || upper)
  ) {
    const border =
      feature.index === undefined ? undefined : local.nearby.borderHeights[feature.index];
    local.nearby.label(polygon, height ?? owmHeight ?? border ?? 8);
  }
  return upper ? 4352 : result;
}

function building(
  bucket: Bucket,
  center: Parameters<typeof roof>[1],
  tile: Parameters<typeof roof>[2],
  feature: Parameters<typeof roof>[3],
  polygon: Point[][],
  whole: Outline | undefined,
  local: Context,
) {
  if (local.facilities) {
    const result = station(bucket, tile, feature, polygon, whole, local.facilities, local.heights);
    if (result === true) center.sampleCount = 1;
    if (result !== undefined) return result;
  }
  if (local.zones && local.heights) {
    if (local.zones.pitches && (whole?.rings ?? polygon).length === 2) {
      const seating = stands(tile, feature, polygon, whole, local.zones.pitches);
      if (seating) return seating;
    }
    const material = works(tile, feature, polygon, whole, local.zones, local.heights);
    if (material) return material;
  }
  const result = roof(bucket, center, tile, feature, polygon, whole, local.nearby, local.heights);
  if (
    !result &&
    tile.z >= 16 &&
    feature.properties.kind === "building" &&
    !feature.properties.min_height &&
    (feature.properties.height ?? 8) < 36
  )
    return covering(tile, whole?.rings ?? polygon, whole?.factor ?? 1);
  return result;
}
