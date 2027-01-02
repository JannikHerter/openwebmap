/**
 * Longitude and latitude (radians) ↔ metres from the earth's centre, on the ellipsoid with the
 * semi-major axis `a` and the squared eccentricity `e2`: what a shift between datums works on.
 */
export function toEcef(lon: number, lat: number, a: number, e2: number): [number, number, number] {
  const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  return [
    n * Math.cos(lat) * Math.cos(lon),
    n * Math.cos(lat) * Math.sin(lon),
    n * (1 - e2) * Math.sin(lat),
  ];
}

export function fromEcef(x: number, y: number, z: number, a: number, e2: number): [number, number] {
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - e2));
  for (let i = 0; i < 10; i++) {
    const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
    lat = Math.atan2(z + e2 * n * Math.sin(lat), p);
  }
  return [lon, lat];
}
