/**
 * WGS84 → the grids of the national rain products, to look up a map pixel's value: Swiss
 * LV95 (MeteoSwiss), Austria Lambert, EPSG:31287 (GeoSphere) and Radar-DPC's transverse
 * Mercator. The grids have 1 km cells, so a few metres of approximation don't show. Also where DWD's
 * composite has its grid.
 */

const DEG = Math.PI / 180;

/**
 * Swiss LV95 (EPSG:2056) by swisstopo's approximate formulas ("Approximate formulas for the
 * transformation between Swiss projection coordinates and WGS84", about a metre).
 */
export function wgs84ToLv95(lon: number, lat: number): [number, number] {
  const p = (lat * 3600 - 169028.66) / 10000;
  const l = (lon * 3600 - 26782.5) / 10000;
  const e = 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3;
  const n =
    1200147.07 +
    308807.95 * p +
    3745.25 * l * l +
    76.63 * p * p -
    194.56 * l * l * p +
    119.79 * p ** 3;
  return [e, n];
}

// Bessel 1841 (MGI) and WGS84
const BESSEL_A = 6377397.155;
const BESSEL_E2 = 0.006674372230614;
const WGS_A = 6378137;
const WGS_E2 = 0.00669437999014;

/** MGI ← WGS84: EPSG:1618's position-vector Helmert (MGI → WGS84), inverted for small angles. */
const HELMERT = {
  tx: 577.326,
  ty: 90.129,
  tz: 463.919,
  rx: (5.137 / 3600) * DEG,
  ry: (1.474 / 3600) * DEG,
  rz: (5.297 / 3600) * DEG,
  s: 2.4232e-6,
};

function toCartesian(lon: number, lat: number, a: number, e2: number): [number, number, number] {
  const phi = lat * DEG;
  const lam = lon * DEG;
  const n = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  return [
    n * Math.cos(phi) * Math.cos(lam),
    n * Math.cos(phi) * Math.sin(lam),
    n * (1 - e2) * Math.sin(phi),
  ];
}

function toGeodetic(x: number, y: number, z: number, a: number, e2: number): [number, number] {
  const p = Math.hypot(x, y);
  let phi = Math.atan2(z, p * (1 - e2));
  for (let i = 0; i < 5; i++) {
    const n = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
    const h = p / Math.cos(phi) - n;
    phi = Math.atan2(z, p * (1 - (e2 * n) / (n + h)));
  }
  return [Math.atan2(y, x) / DEG, phi / DEG];
}

/** A WGS84 point on the MGI datum (Bessel), by the inverse of EPSG:1618. */
export function wgs84ToMgi(lon: number, lat: number): [number, number] {
  const [x, y, z] = toCartesian(lon, lat, WGS_A, WGS_E2);
  const { tx, ty, tz, rx, ry, rz, s } = HELMERT;
  // WGS84 = T + (1 + s) R · MGI with R = [[1, -rz, ry], [rz, 1, -rx], [-ry, rx, 1]]: solved
  // with R's transpose, its inverse to first order
  const [u, v, w] = [(x - tx) / (1 + s), (y - ty) / (1 + s), (z - tz) / (1 + s)];
  return toGeodetic(
    u + rz * v - ry * w,
    -rz * u + v + rx * w,
    ry * u - rx * v + w,
    BESSEL_A,
    BESSEL_E2,
  );
}

// EPSG:31287 "MGI / Austria Lambert": LCC 2SP, standard parallels 49° and 46°, origin 47.5° N
// 13°20' E, false easting and northing 400 km
const E = Math.sqrt(BESSEL_E2);
const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - BESSEL_E2 * Math.sin(phi) ** 2);
const t = (phi: number) =>
  Math.tan(Math.PI / 4 - phi / 2) / ((1 - E * Math.sin(phi)) / (1 + E * Math.sin(phi))) ** (E / 2);
const PHI1 = 49 * DEG;
const PHI2 = 46 * DEG;
const N_LCC = (Math.log(m(PHI1)) - Math.log(m(PHI2))) / (Math.log(t(PHI1)) - Math.log(t(PHI2)));
const F_LCC = m(PHI1) / (N_LCC * t(PHI1) ** N_LCC);
const R0 = BESSEL_A * F_LCC * t(47.5 * DEG) ** N_LCC;
const LON0 = (13 + 20 / 60) * DEG;

/** Austria Lambert (EPSG:31287) of a WGS84 point: [x, y] in metres. */
export function wgs84ToAustriaLambert(lon: number, lat: number): [number, number] {
  const [mlon, mlat] = wgs84ToMgi(lon, lat);
  const r = BESSEL_A * F_LCC * t(mlat * DEG) ** N_LCC;
  const theta = N_LCC * (mlon * DEG - LON0);
  return [400_000 + r * Math.sin(theta), 400_000 + R0 - r * Math.cos(theta)];
}

// DWD's composite: polar stereographic on WGS84, true to scale at 60° N, 10° E downwards; 1100 ×
// 1200 cells of 1 km (DE1200, "Projection info" of DWD's radar products). The edges are those of
// the images of 2026-12-23: their top row of cells is empty
const WGS_E = Math.sqrt(WGS_E2);
const tWgs = (phi: number) =>
  Math.tan(Math.PI / 4 - phi / 2) /
  ((1 - WGS_E * Math.sin(phi)) / (1 + WGS_E * Math.sin(phi))) ** (WGS_E / 2);
const PHI_TS = 60 * DEG;
const RHO_T =
  (WGS_A * Math.cos(PHI_TS)) / Math.sqrt(1 - WGS_E2 * Math.sin(PHI_TS) ** 2) / tWgs(PHI_TS);
const DWD_FALSE_EAST = 543_196.835;
const DWD_FALSE_NORTH = 3_622_588.862;

/**
 * Calls `mark` with every crossing of `lats` and `lons` (counted row by row) where DWD's
 * composite has no cell, measured or not.
 */
export function beyondDwdGrid(lons: number[], lats: number[], mark: (i: number) => void): void {
  const sin = Float64Array.from(lons, (lon) => Math.sin((lon - 10) * DEG));
  const cos = Float64Array.from(lons, (lon) => Math.cos((lon - 10) * DEG));
  let i = 0;
  for (const lat of lats) {
    const rho = RHO_T * tWgs(lat * DEG);
    for (let c = 0; c < sin.length; c++, i++) {
      const x = DWD_FALSE_EAST + rho * (sin[c] as number);
      const y = DWD_FALSE_NORTH - rho * (cos[c] as number);
      if (!(x >= -500 && x < 1_099_500 && y >= -1_199_500 && y < -500)) mark(i);
    }
  }
}

// Radar-DPC: transverse Mercator on WGS84, 42° N 12.5° E, unit scale, no false offsets.
// Snyder, Map Projections – A Working Manual, equations 3-21, 8-9 and 8-10.
function meridian(phi: number): number {
  const e = WGS_E2;
  return (
    WGS_A *
    ((1 - e / 4 - (3 * e ** 2) / 64 - (5 * e ** 3) / 256) * phi -
      ((3 * e) / 8 + (3 * e ** 2) / 32 + (45 * e ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * e ** 2) / 256 + (45 * e ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * e ** 3) / 3072) * Math.sin(6 * phi))
  );
}

const DPC_ORIGIN = meridian(42 * DEG);

/** Radar-DPC grid coordinates, in 1 km cells from the upper left corner. */
export function wgs84ToDpc(lon: number, lat: number): [number, number] {
  const phi = lat * DEG;
  const n = WGS_A / Math.sqrt(1 - WGS_E2 * Math.sin(phi) ** 2);
  const a = (lon - 12.5) * DEG * Math.cos(phi);
  const tan = Math.tan(phi);
  const t = tan * tan;
  const ep = WGS_E2 / (1 - WGS_E2);
  const c = ep * Math.cos(phi) ** 2;
  const x =
    n * (a + ((1 - t + c) * a ** 3) / 6 + ((5 - 18 * t + t * t + 72 * c - 58 * ep) * a ** 5) / 120);
  const y =
    meridian(phi) -
    DPC_ORIGIN +
    n *
      tan *
      ((a * a) / 2 +
        ((5 - t + 9 * c + 4 * c * c) * a ** 4) / 24 +
        ((61 - 58 * t + t * t + 600 * c - 330 * ep) * a ** 6) / 720);
  return [600 + x / 1000, 650 - y / 1000];
}
