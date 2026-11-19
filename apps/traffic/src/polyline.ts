import type { Position } from "@openwebmap/shared";

/** Decodes a Google-style encoded polyline (Valhalla uses precision 6). Returns [lon, lat]. */
export function decodePolyline(encoded: string, precision = 6): Position[] {
  const factor = 10 ** precision;
  const coords: Position[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  const next = (): number => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };

  while (index < encoded.length) {
    lat += next();
    lon += next();
    coords.push([lon / factor, lat / factor]);
  }
  return coords;
}

const EARTH_RADIUS_M = 6_371_008.8;

export function haversineM(a: Position, b: Position): number {
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function lineLengthM(coords: Position[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    if (a && b) total += haversineM(a, b);
  }
  return total;
}

/** Douglas-Peucker-free cheap simplification: drops points closer than `minM` to the previous. */
export function thinLine(coords: Position[], minM: number): Position[] {
  if (coords.length <= 2) return coords;
  const out: Position[] = [coords[0] as Position];
  for (let i = 1; i < coords.length - 1; i++) {
    const p = coords[i] as Position;
    if (haversineM(out[out.length - 1] as Position, p) >= minM) out.push(p);
  }
  out.push(coords[coords.length - 1] as Position);
  return out;
}
