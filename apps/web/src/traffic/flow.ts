import {
  FLOW_LEVELS,
  type FlowShapesResponse,
  type FlowSpeedsResponse,
  type LineStringGeometry,
  type SourceId,
} from "@openwebmap/shared";
import type { GeoJSONSourceDiff } from "maplibre-gl";

export interface FlowProperties {
  source: SourceId;
  speedKph: number;
  freeFlowKph?: number;
  level: (typeof FLOW_LEVELS)[number];
  measuredAt?: string;
}

export interface FlowData {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    id: number;
    geometry: LineStringGeometry;
    properties: FlowProperties;
  }>;
}

/**
 * Puts the current speeds on the road shapes the client already has. Shapes without a speed
 * are left out (no usable measurement right now).
 */
export function joinFlow(shapes: FlowShapesResponse, speeds: FlowSpeedsResponse): FlowData {
  const features: FlowData["features"] = [];
  if (shapes.epoch !== speeds.epoch) return { type: "FeatureCollection", features };
  const byId = new Map(speeds.speeds.map((s) => [s[0], s]));
  for (const f of shapes.features) {
    const s = typeof f.id === "number" ? byId.get(f.id) : undefined;
    const level = s && FLOW_LEVELS[s[3]];
    if (!s || !level) continue;
    const measuredAt = speeds.measuredAt[f.properties.source];
    features.push({
      type: "Feature",
      id: s[0],
      geometry: f.geometry,
      properties: {
        source: f.properties.source,
        speedKph: s[1],
        ...(s[2] > 0 ? { freeFlowKph: s[2] } : {}),
        level,
        ...(measuredAt ? { measuredAt } : {}),
      },
    });
  }
  return { type: "FeatureCollection", features };
}

/**
 * Whether the shapes are out of date for these speeds: the service restarted (ids mean
 * something else now), or sources added measuring sites the shapes don't have.
 */
export function needsNewShapes(shapes: FlowShapesResponse, speeds: FlowSpeedsResponse): boolean {
  if (shapes.epoch !== speeds.epoch) return true;
  const known = new Set(shapes.features.map((f) => f.id));
  const missing = speeds.speeds.filter((s) => !known.has(s[0])).length;
  return missing > Math.max(20, speeds.speeds.length * 0.02);
}

/**
 * A speed refresh can reuse thousands of road shapes (several MB). Keep the common
 * prefix of the two lists and replace any different tail. MapLibre's tile index appends
 * updated features, so update *all* of them in draw order, including unchanged speeds.
 * At crossings even the order of two roads with the same level matters for clicks.
 */
export function flowChange(
  before: FlowData,
  after: FlowData,
): "same" | "replace" | GeoJSONSourceDiff {
  const a = before.features;
  const b = after.features;
  const count = Math.max(a.length, b.length);
  let prefix = 0;
  let points = 0;
  let changed = false;
  for (const f of b) {
    const old = a[prefix];
    if (!old || old.id !== f.id || old.geometry !== f.geometry) break;
    const p = f.properties;
    const q = old.properties;
    // A speed or its timestamp vanished: a partial property update would leave it behind.
    if (
      (p.freeFlowKph === undefined) !== (q.freeFlowKph === undefined) ||
      (p.measuredAt === undefined) !== (q.measuredAt === undefined)
    )
      return "replace";
    changed ||=
      p.speedKph !== q.speedKph ||
      p.freeFlowKph !== q.freeFlowKph ||
      p.level !== q.level ||
      p.source !== q.source ||
      p.measuredAt !== q.measuredAt;
    points += f.geometry.coordinates.length;
    prefix++;
  }
  if (!changed && prefix === count) return "same";
  // With many short lines or a new view, a fresh tile index is faster. MapLibre
  // requires unique ids both before and after an update.
  if (prefix < 0.9 * count || count > 4000 || points < 20 * count) return "replace";
  for (const list of [a, b]) {
    if (new Set(list.map((f) => f.id)).size !== list.length) return "replace";
  }
  return {
    remove: a.slice(prefix).map((f) => f.id),
    add: b.slice(prefix),
    update: b.map(({ id, properties }, i) => {
      const previous = i < prefix ? a[i]?.properties : properties;
      const addOrUpdateProperties = Object.entries(properties)
        .filter(([key, value]) => value !== previous?.[key as keyof FlowProperties])
        .map(([key, value]) => ({ key, value }));
      if (!addOrUpdateProperties.length)
        addOrUpdateProperties.push({ key: "level", value: properties.level });
      return { id, addOrUpdateProperties };
    }),
  };
}
