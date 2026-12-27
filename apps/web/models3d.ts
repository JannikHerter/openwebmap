/** Loaded by the tile worker on its first detailed, tilted tile. */

import { pier, pitch } from "./maplibre-grounds.ts";
import { type Bucket, bufferOnly, type Outline, type Point, roof } from "./maplibre-roofs.ts";
import { type Neighbours, neighbours, type Sites } from "./maplibre-sites.ts";
import { lowHall, platform, station, stationContext } from "./maplibre-stations.ts";
import { transport } from "./maplibre-transport.ts";
import { canopy, type Paths } from "./maplibre-woods.ts";
import { works } from "./maplibre-works.ts";

export { mark } from "./maplibre-roofs.ts";

type Inputs = Parameters<typeof neighbours>;

interface Context {
  terrain?: Paths;
  facilities?: ReturnType<typeof stationContext>;
  zones?: Sites;
  sports?: Sites["sports"];
  passages?: Sites["passages"];
  paths?: Paths;
  nearby?: Neighbours | undefined;
  heights?: Uint8Array;
}

export function prepare(
  bucket: Bucket,
  features: Inputs[0],
  sources: Paths & { pois?: Inputs[1] },
  index: { owmHeights?: Uint8Array; owmRings?: Record<number, Point[][]> },
  tile: Point & { z: number },
  parent: Inputs[2],
  shapes: Inputs[3],
  state?: { owmChurches?: Point[]; owmTerrain?: boolean },
): Context {
  if (bucket.layerIds[0] === "owm-transport-3d") {
    return {
      terrain: state?.owmTerrain ? { roads: sources.roads } : undefined,
      passages: parent?.passages,
      facilities: parent?.supports ? stationContext(parent, tile, index) : undefined,
    };
  }
  if (bucket.layerIds[0] === "owm-canopy")
    return {
      facilities: stationContext(parent, tile, index),
      sports: parent?.sports,
      paths: { roads: sources.roads, buildings: sources.buildings },
    };
  const facilities = stationContext(parent, tile, index);
  const nearby = neighbours(features, sources.pois, parent, shapes, tile, state?.owmChurches);
  // One byte per feature for queries, even for shapes without a feature id.
  const heights = new Uint8Array(features.length);
  index.owmHeights = heights;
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
    zones: parent?.works || parent?.water ? parent : undefined,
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
    transport(
      bucket,
      tile,
      feature.properties,
      polygon,
      local.passages,
      local.facilities?.spans,
      local.terrain,
    );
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
  if (local.facilities) {
    const result = station(bucket, tile, feature, polygon, whole, local.facilities, local.heights);
    if (result === true) center.sampleCount = 1;
    if (result !== undefined) return result;
  }
  if (local.zones && local.heights) {
    const material = works(tile, feature, polygon, whole, local.zones, local.heights);
    if (material) return material;
  }
  return roof(bucket, center, tile, feature, polygon, whole, local.nearby, local.heights);
}
