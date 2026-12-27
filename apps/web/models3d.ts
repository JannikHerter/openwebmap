/** Loaded by the tile worker on its first detailed, tilted tile. */
import { type Bucket, type Outline, type Point, roof } from "./maplibre-roofs.ts";
import { type Neighbours, neighbours } from "./maplibre-sites.ts";
import { canopy, type Paths } from "./maplibre-woods.ts";

export { mark } from "./maplibre-roofs.ts";

type Inputs = Parameters<typeof neighbours>;

interface Context {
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
  extra?: Point[],
): Context {
  if (bucket.layerIds[0] === "owm-canopy")
    return { paths: { roads: sources.roads, buildings: sources.buildings } };
  const nearby = neighbours(features, sources.pois, parent, shapes, tile, extra);
  // One byte per feature for queries, even for shapes without a feature id.
  const heights = new Uint8Array(features.length);
  index.owmHeights = heights;
  // Only ids near parts need an intact footprint for matching. A Point
  // from the vector tile decoder isn't transferable, so copy its coordinates.
  if (parent)
    features.forEach(({ feature: f }, i) => {
      if (f.id == null) return;
      const whole = shapes.get(f.properties);
      if (!whole?.rings) return;
      const pad = Math.max(128, Math.round(f.extent / 32));
      const limit = f.extent + pad;
      if (!whole.ring.some(({ x, y }) => x < -pad || y < -pad || x > limit || y > limit)) return;
      index.owmRings ??= {};
      index.owmRings[i] = whole.rings.map((ring) => ring.map(({ x, y }) => ({ x, y })));
    });
  return { nearby, heights };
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
  if (local.paths) return canopy(bucket, center, tile, feature, polygon, local.paths);
  return roof(bucket, center, tile, feature, polygon, whole, local.nearby, local.heights);
}
