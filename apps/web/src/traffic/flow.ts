import {
  FLOW_LEVELS,
  type FlowShapesResponse,
  type FlowSpeedsResponse,
  type LineStringGeometry,
  type SourceId,
} from "@openwebmap/shared";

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
