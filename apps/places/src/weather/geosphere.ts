import type { WarningSeverity, WeatherWarning } from "@openwebmap/shared";
import { type Area, areaOf, type Ring } from "./areas.ts";

/**
 * Official weather warnings for Austria from GeoSphere Austria's Warn API
 * (`/getWarnstatus`): one feature per warning with the merged area of its municipalities.
 * Licence CC BY 4.0 (data.hub.geosphere.at, dataset `warnungen-v1`, an EU high-value
 * dataset), attribution "GeoSphere Austria". No key. The geometries are in EPSG:31287
 * (MGI / Austria Lambert) and simplified by ~375 m; texts aren't part of this endpoint, so a
 * warning shows its translated type and times. Warnings cover the settled areas only, not
 * the high Alps.
 */
export const GEOSPHERE_WARNINGS_URL = "https://warnungen.zamg.at/wsapp/api/getWarnstatus";

/** `wtype`, from the warning page's own configuration (wind, regen, schnee, glatteis …). */
const GROUP: Record<number, string> = {
  1: "WIND",
  2: "RAIN",
  3: "SNOWFALL",
  4: "SLIPPERINESS",
  5: "THUNDERSTORM",
  6: "HEAT",
  7: "FROST",
};

/** `wlevel`: 1 yellow, 2 orange, 3 red (0, green, isn't sent). */
const LEVEL: Record<number, WarningSeverity> = { 1: "moderate", 2: "severe", 3: "extreme" };

interface GeosphereFeature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: {
    warnid?: string | number;
    wtype?: number;
    wlevel?: number;
    start?: number | string;
    end?: number | string;
  };
}

const iso = (s: number | string | undefined) => {
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : undefined;
};

export function parseGeosphere(fc: { features?: GeosphereFeature[] }): Area[] {
  const out: Area[] = [];
  if (!Array.isArray(fc.features)) throw new Error("GeoSphere warnings: no list");
  for (const f of fc.features) {
    const p = f.properties ?? {};
    const severity = LEVEL[Number(p.wlevel)];
    if (!severity || p.warnid === undefined) continue;
    const g = f.geometry;
    const projected =
      g?.type === "Polygon"
        ? [g.coordinates as Ring[]]
        : g?.type === "MultiPolygon"
          ? (g.coordinates as Ring[][])
          : [];
    const polygons = projected.map((rings) =>
      rings.map((ring) => ring.map(([x, y]) => austriaLambertToWgs84(x, y))),
    );
    const warning: WeatherWarning = {
      id: `geosphere:${String(p.warnid)}`,
      group: GROUP[Number(p.wtype)] ?? "OTHER",
      severity,
      headline: "",
      source: "geosphere",
      lang: "de",
    };
    const onset = iso(p.start);
    if (onset) warning.onset = onset;
    const expires = iso(p.end);
    if (expires) warning.expires = expires;
    const area = areaOf(warning, polygons);
    if (!area) throw new Error("GeoSphere warnings: one without its area");
    out.push(area);
  }
  return out;
}

/*
 * EPSG:31287 (x, y in metres) → WGS84: inverse Lambert Conformal Conic with two standard
 * parallels on the Bessel 1841 ellipsoid (MGI), then MGI → WGS84 with the 7-parameter
 * Helmert transformation of the warning page's own proj4 definition (position vector):
 * +proj=lcc +lat_1=49 +lat_2=46 +lat_0=47.5 +lon_0=13.33333333333333 +x_0=400000
 * +y_0=400000 +ellps=bessel +towgs84=577.326,90.129,463.919,5.137,1.474,5.297,2.4232
 * Checked against GDAL's gdaltransform in the tests (within a metre).
 */
const DEG = Math.PI / 180;
const SEC = DEG / 3600;
const A = 6377397.155;
const F = 1 / 299.1528128;
const E2 = 2 * F - F * F;
const E = Math.sqrt(E2);
const LAT1 = 49 * DEG;
const LAT2 = 46 * DEG;
const LAT0 = 47.5 * DEG;
const LON0 = (40 / 3) * DEG;
const X0 = 400000;
const Y0 = 400000;

const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
const tt = (phi: number) =>
  Math.tan(Math.PI / 4 - phi / 2) / ((1 - E * Math.sin(phi)) / (1 + E * Math.sin(phi))) ** (E / 2);
const N = (Math.log(m(LAT1)) - Math.log(m(LAT2))) / (Math.log(tt(LAT1)) - Math.log(tt(LAT2)));
const FF = m(LAT1) / (N * tt(LAT1) ** N);
const RHO0 = A * FF * tt(LAT0) ** N;

const TX = 577.326;
const TY = 90.129;
const TZ = 463.919;
const RX = 5.137 * SEC;
const RY = 1.474 * SEC;
const RZ = 5.297 * SEC;
const S = 2.4232e-6;
const WGS_A = 6378137;
const WGS_F = 1 / 298.257223563;
const WGS_E2 = 2 * WGS_F - WGS_F * WGS_F;

export function austriaLambertToWgs84(x: number, y: number): [number, number] {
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
  // geodetic (Bessel) → geocentric → Helmert → geodetic (WGS84)
  const n = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
  const X = n * Math.cos(lat) * Math.cos(lon);
  const Y = n * Math.cos(lat) * Math.sin(lon);
  const Z = n * (1 - E2) * Math.sin(lat);
  const k = 1 + S;
  const X2 = TX + k * (X - RZ * Y + RY * Z);
  const Y2 = TY + k * (RZ * X + Y - RX * Z);
  const Z2 = TZ + k * (-RY * X + RX * Y + Z);
  const lon2 = Math.atan2(Y2, X2);
  const p = Math.hypot(X2, Y2);
  let lat2 = Math.atan2(Z2, p * (1 - WGS_E2));
  for (let i = 0; i < 10; i++) {
    const nn = WGS_A / Math.sqrt(1 - WGS_E2 * Math.sin(lat2) ** 2);
    lat2 = Math.atan2(Z2 + WGS_E2 * nn * Math.sin(lat2), p);
  }
  return [lon2 / DEG, lat2 / DEG];
}
