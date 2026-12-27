import type { Position } from "@openwebmap/shared";

/**
 * Map projections → longitude/latitude, for feeds that give metres on a national grid. Only the
 * two families the grids of Europe use, on the GRS80 ellipsoid. The datums built on it (ETRS89,
 * LKS-94, ISN93, RGF93) are WGS84 to within a metre: nothing for map matching. An older datum
 * (Belgium's BD72, `lambert72.ts`) needs a datum shift on top.
 * Verified against PROJ's cs2cs in the tests.
 */

/** Metres on a grid → `[lon, lat]` in degrees. */
export type Unproject = (x: number, y: number) => Position;

const DEG = Math.PI / 180;
// GRS80
const A = 6_378_137;
const F = 1 / 298.257222101;
const E2 = 2 * F - F * F;
const E = Math.sqrt(E2);

/** Isometric colatitude (Snyder 15-9), and back by iteration (7-9). */
const isometric = (phi: number) =>
  Math.tan(Math.PI / 4 - phi / 2) / ((1 - E * Math.sin(phi)) / (1 + E * Math.sin(phi))) ** (E / 2);

function latitude(t: number): number {
  let phi = Math.PI / 2 - 2 * Math.atan(t);
  for (let i = 0; i < 10; i++) {
    const s = E * Math.sin(phi);
    const next = Math.PI / 2 - 2 * Math.atan(t * ((1 - s) / (1 + s)) ** (E / 2));
    const done = Math.abs(next - phi) < 1e-12;
    phi = next;
    if (done) break;
  }
  return phi;
}

export interface ConicGrid {
  /** Standard parallels, latitude and longitude of origin (degrees). */
  lat1: number;
  lat2: number;
  lat0: number;
  lon0: number;
  /** False easting and northing (m). */
  x0: number;
  y0: number;
}

/** Inverse Lambert conformal conic with two standard parallels (Snyder 15). */
export function lambertConic({ lat1, lat2, lat0, lon0, x0, y0 }: ConicGrid): Unproject {
  const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
  const [p1, p2] = [lat1 * DEG, lat2 * DEG];
  const n = Math.log(m(p1) / m(p2)) / Math.log(isometric(p1) / isometric(p2));
  const af = (A * m(p1)) / (n * isometric(p1) ** n);
  const rho0 = af * isometric(lat0 * DEG) ** n;
  return (x, y) => {
    const dx = x - x0;
    const dy = rho0 - (y - y0);
    const t = (Math.hypot(dx, dy) / af) ** (1 / n);
    return [lon0 + Math.atan2(dx, dy) / n / DEG, latitude(t) / DEG];
  };
}

export interface TransverseGrid {
  /** Central meridian (degrees); the grid's northings count from the equator. */
  lon0: number;
  /** Scale on the central meridian. */
  k0: number;
  x0: number;
  y0: number;
}

/** Inverse transverse Mercator (Krüger's series, third order: well under a millimetre). */
export function transverseMercator({ lon0, k0, x0, y0 }: TransverseGrid): Unproject {
  const n = F / (2 - F);
  const a = (A / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const beta = [
    n / 2 - (2 / 3) * n ** 2 + (37 / 96) * n ** 3,
    n ** 2 / 48 + n ** 3 / 15,
    (17 / 480) * n ** 3,
  ];
  return (x, y) => {
    const xi = (y - y0) / (k0 * a);
    const eta = (x - x0) / (k0 * a);
    let xi1 = xi;
    let eta1 = eta;
    beta.forEach((b, i) => {
      const j = 2 * (i + 1);
      xi1 -= b * Math.sin(j * xi) * Math.cosh(j * eta);
      eta1 -= b * Math.cos(j * xi) * Math.sinh(j * eta);
    });
    // conformal latitude → its isometric colatitude → latitude
    const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1));
    const lon = Math.atan2(Math.sinh(eta1), Math.cos(xi1));
    return [lon0 + lon / DEG, latitude(Math.tan(Math.PI / 4 - chi / 2)) / DEG];
  };
}

/** Lithuania, LKS-94 (EPSG:3346): x = easting, y = northing. */
export const lks94ToWgs84 = transverseMercator({ lon0: 24, k0: 0.9998, x0: 500_000, y0: 0 });

/** Iceland, ISN93 / Lambert 1993 (EPSG:3057). */
export const isn93ToWgs84 = lambertConic({
  lat1: 64.25,
  lat2: 65.75,
  lat0: 65,
  lon0: -19,
  x0: 500_000,
  y0: 500_000,
});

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

const greekGrid = transverseMercator({ lon0: 24, k0: 0.9996, x0: 500_000, y0: 0 });

/** Greek Grid (EPSG:2100) with the GGRS87 → WGS84 geocentric translation (EPSG:1272). */
export function greekGridToWgs84(x: number, y: number): Position {
  const [lon, lat] = greekGrid(x, y);
  const [X, Y, Z] = toEcef(lon * DEG, lat * DEG, A, E2);
  const [lambda, phi] = fromEcef(X - 199.87, Y + 74.79, Z + 246.62, A, E2);
  return [lambda / DEG, phi / DEG];
}
