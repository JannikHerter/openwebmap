import type { FlowShapesResponse, Position, SourceId } from "./index.ts";

/**
 * Google-style encoded polylines ([lon, lat] in, lat/lon order on the wire), used to send
 * road shapes in a fraction of GeoJSON's size: Amsterdam's flow shapes at zoom 12 are 1.6 MB
 * of GeoJSON (260 kB gzipped) and 210 kB as polylines (80 kB gzipped).
 */
export function encodePolyline(coords: Position[], precision: number): string {
  const factor = 10 ** precision;
  let out = "";
  let prevLat = 0;
  let prevLon = 0;
  const put = (delta: number) => {
    let v = delta < 0 ? ~(delta << 1) : delta << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const [lon, lat] of coords) {
    const iLat = Math.round(lat * factor);
    const iLon = Math.round(lon * factor);
    put(iLat - prevLat);
    put(iLon - prevLon);
    prevLat = iLat;
    prevLon = iLon;
  }
  return out;
}

export function decodePolyline(encoded: string, precision: number): Position[] {
  const factor = 10 ** precision;
  const coords: Position[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lon += next();
    coords.push([lon / factor, lat / factor]);
  }
  return coords;
}

/**
 * `/v1/flow/shapes?format=polyline`: the same shapes as `FlowShapesResponse`, each as
 * `[segment id, index into sources, encoded line]`.
 */
export interface PackedFlowShapes {
  epoch: string;
  /** Decimal places of the encoded coordinates. */
  precision: number;
  sources: SourceId[];
  features: Array<[id: number, source: number, line: string]>;
}

export function packFlowShapes(shapes: FlowShapesResponse, precision: number): PackedFlowShapes {
  const sources: SourceId[] = [];
  const index = new Map<SourceId, number>();
  const features: PackedFlowShapes["features"] = [];
  for (const f of shapes.features) {
    if (typeof f.id !== "number") continue;
    const source = f.properties.source;
    let i = index.get(source);
    if (i === undefined) {
      i = sources.push(source) - 1;
      index.set(source, i);
    }
    features.push([f.id, i, encodePolyline(f.geometry.coordinates, precision)]);
  }
  return { epoch: shapes.epoch, precision, sources, features };
}

export function unpackFlowShapes(packed: PackedFlowShapes): FlowShapesResponse {
  const features: FlowShapesResponse["features"] = [];
  for (const [id, i, line] of packed.features) {
    const source = packed.sources[i];
    if (!source) continue;
    features.push({
      type: "Feature",
      id,
      geometry: { type: "LineString", coordinates: decodePolyline(line, packed.precision) },
      properties: { source },
    });
  }
  return { type: "FeatureCollection", epoch: packed.epoch, features };
}
