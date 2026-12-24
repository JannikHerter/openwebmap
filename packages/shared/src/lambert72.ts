import type { Position } from "./index.ts";

/**
 * Belgian Lambert 72 (EPSG:31370) → WGS84 longitude/latitude.
 *
 * The Flemish traffic centre and the Flemish sign register publish positions in EPSG:31370. Two steps:
 * 1. inverse Lambert Conformal Conic (2 standard parallels) on the International 1924
 *    (Hayford) ellipsoid → BD72 geographic coordinates,
 * 2. BD72 → WGS84 datum shift with the EPSG 7-parameter Helmert transformation
 *    (PROJ: +towgs84=-106.8686,52.2978,-103.7239,0.3366,-0.457,1.8422,-1.2747,
 *    position-vector convention). Accuracy ≈ 1 m, plenty for map matching.
 * Verified against PROJ's cs2cs in the tests.
 */

const DEG = Math.PI / 180;
const SEC = DEG / 3600;

// International 1924 ellipsoid
const A = 6378388;
const F = 1 / 297;
const E2 = 2 * F - F * F;
const E = Math.sqrt(E2);

// EPSG:31370 projection parameters
const LAT1 = 51.16666723333333 * DEG;
const LAT2 = 49.8333339 * DEG;
const LON0 = 4.367486666666666 * DEG;
const X0 = 150000.013;
const Y0 = 5400088.438;

const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
const tt = (phi: number) =>
  Math.tan(Math.PI / 4 - phi / 2) / ((1 - E * Math.sin(phi)) / (1 + E * Math.sin(phi))) ** (E / 2);

const N = (Math.log(m(LAT1)) - Math.log(m(LAT2))) / (Math.log(tt(LAT1)) - Math.log(tt(LAT2)));
const FF = m(LAT1) / (N * tt(LAT1) ** N);
const RHO0 = 0; // latitude of origin is 90°, so t0 = 0

// BD72 → WGS84 (position vector), rotations in radians, scale in ppm
const TX = -106.8686;
const TY = 52.2978;
const TZ = -103.7239;
const RX = 0.3366 * SEC;
const RY = -0.457 * SEC;
const RZ = 1.8422 * SEC;
const S = -1.2747e-6;

const WGS_A = 6378137;
const WGS_F = 1 / 298.257223563;
const WGS_E2 = 2 * WGS_F - WGS_F * WGS_F;

function inverseLcc(x: number, y: number): [lon: number, lat: number] {
  const dx = x - X0;
  const dy = RHO0 - (y - Y0);
  const rho = Math.sign(N) * Math.hypot(dx, dy);
  const theta = Math.atan2(dx, dy);
  const t = (rho / (A * FF)) ** (1 / N);
  const lon = theta / N + LON0;
  let lat = Math.PI / 2 - 2 * Math.atan(t);
  for (let i = 0; i < 10; i++) {
    const s = E * Math.sin(lat);
    const next = Math.PI / 2 - 2 * Math.atan(t * ((1 - s) / (1 + s)) ** (E / 2));
    if (Math.abs(next - lat) < 1e-12) {
      lat = next;
      break;
    }
    lat = next;
  }
  return [lon, lat];
}

function toEcef(lon: number, lat: number, a: number, e2: number): [number, number, number] {
  const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  return [
    n * Math.cos(lat) * Math.cos(lon),
    n * Math.cos(lat) * Math.sin(lon),
    n * (1 - e2) * Math.sin(lat),
  ];
}

function fromEcef(x: number, y: number, z: number, a: number, e2: number): [number, number] {
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - e2));
  for (let i = 0; i < 10; i++) {
    const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
    lat = Math.atan2(z + e2 * n * Math.sin(lat), p);
  }
  return [lon, lat];
}

/** EPSG:31370 (x, y in metres) → [lon, lat] WGS84 in degrees. */
export function lambert72ToWgs84(x: number, y: number): Position {
  const [lon, lat] = inverseLcc(x, y);
  const [X, Y, Z] = toEcef(lon, lat, A, E2);
  const k = 1 + S;
  const X2 = TX + k * (X - RZ * Y + RY * Z);
  const Y2 = TY + k * (RZ * X + Y - RX * Z);
  const Z2 = TZ + k * (-RY * X + RX * Y + Z);
  const [lon2, lat2] = fromEcef(X2, Y2, Z2, WGS_A, WGS_E2);
  return [lon2 / DEG, lat2 / DEG];
}
