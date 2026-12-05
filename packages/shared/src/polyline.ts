import type { FlowShapesResponse, Position, SourceId } from "./index.ts";

/**
 * Google-style encoded polylines, used to send road shapes in a fraction of GeoJSON's size:
 * Amsterdam's flow shapes at zoom 12 are 1.6 MB of GeoJSON (260 kB gzipped) and 210 kB as
 * polylines (80 kB gzipped). Valhalla's shapes have precision 6, MOTIS' 6 or 7.
 *
 * Coordinate order: the functions take and return `[lon, lat]` (GeoJSON's order, `Position`),
 * while the encoded string has latitude first. A caller that keeps `[lat, lon]` pairs has to
 * swap them itself.
 *
 * The arithmetic is plain multiplication and division, not JavaScript's bit operators: those
 * work on 32-bit integers, and at precision 7 a longitude beyond ±107.37° (2^31 / 2 / 10^7)
 * no longer fits once it is doubled for the sign bit.
 */
export function encodePolyline(coords: Position[], precision: number): string {
  const factor = 10 ** precision;
  let out = "";
  let prevLat = 0;
  let prevLon = 0;
  const put = (delta: number) => {
    // the sign in the lowest bit: 0, -1, 1, -2, 2 … → 0, 1, 2, 3, 4 …
    let v = delta < 0 ? -2 * delta - 1 : 2 * delta;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v % 0x20)) + 63);
      v = Math.floor(v / 0x20);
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

/** The inverse of `encodePolyline`: `[lon, lat]` pairs (see there for the order). */
export function decodePolyline(encoded: string, precision: number): Position[] {
  const factor = 10 ** precision;
  const coords: Position[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let scale = 1;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result += (byte & 0x1f) * scale;
      scale *= 0x20;
    } while (byte >= 0x20 && index < encoded.length);
    return result % 2 ? -(result + 1) / 2 : result / 2;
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

/**
 * Douglas–Peucker: the fewest points that keep the line within `toleranceM` of the original
 * (a 600 km motorway route of ~10,000 points becomes a few hundred). Iterative, so long
 * routes don't overflow the stack.
 */
export function simplifyLine(coords: Position[], toleranceM: number): Position[] {
  if (coords.length <= 2) return coords;
  const lat0 = ((coords[0]?.[1] ?? 0) * Math.PI) / 180;
  const kx = 111_320 * Math.cos(lat0);
  const ky = 110_540;
  const keep = new Uint8Array(coords.length);
  keep[0] = 1;
  keep[coords.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop() as [number, number];
    const A = coords[a] as Position;
    const B = coords[b] as Position;
    const dx = (B[0] - A[0]) * kx;
    const dy = (B[1] - A[1]) * ky;
    const len = dx * dx + dy * dy;
    let worst = -1;
    let worstD = toleranceM;
    for (let i = a + 1; i < b; i++) {
      const P = coords[i] as Position;
      const px = (P[0] - A[0]) * kx;
      const py = (P[1] - A[1]) * ky;
      const t = len > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}
