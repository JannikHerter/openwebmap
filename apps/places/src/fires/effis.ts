import type { Position } from "@openwebmap/shared";
import type { Bounds } from "../region.ts";

/**
 * Wildfires from EFFIS, the European Forest Fire Information System of the Copernicus programme:
 * heat its satellites see, and the land mapped as burnt afterwards. Licence CC BY 4.0. What the
 * two can tell and what not: docs/data-sources/fires.md.
 */

const SERVER = "https://maps.effis.emergency.copernicus.eu";
const DAY_MS = 86_400_000;

/** A square with more heat than its surroundings. */
export interface Hotspot {
  /** When the satellite looked (ms). */
  at: number;
  satellite: string;
  lngLat: Position;
}

export interface Burnt {
  id: string;
  /** First and last time it was seen burning, and when it was mapped or changed (ms). */
  from: number;
  to: number;
  mapped: number;
  hectares: number;
  /** Polygons, rings, points. */
  polygons: Position[][][];
}

interface Feature {
  properties?: Record<string, unknown> | null;
  geometry?: { type?: string; coordinates?: unknown } | null;
}
export interface Features {
  features?: Feature[];
}

const corner = (lat: number, lon: number) => `${lat} ${lon}`;
const query = (params: Record<string, string>) =>
  new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "GetFeature",
    outputFormat: "application/json; subtype=geojson",
    ...params,
  });

/** The hotspots of about the last 24 hours, of all satellites. */
export const hotspotsUrl = ({ west, south, east, north }: Bounds) =>
  `${SERVER}/gwis?${query({
    typeNames: "ms:all.hs.today.points",
    bbox: `${south},${west},${north},${east},urn:ogc:def:crs:EPSG::4326`,
  })}`;

const effisTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** The burnt areas whose `field` is a time from `from` to before `to` (ms). */
export function burntUrl(
  { west, south, east, north }: Bounds,
  field: "FINALDATE" | "LASTUPDATE",
  from: number,
  to: number,
): string {
  const than = (op: string, ms: number) =>
    `<fes:${op}><fes:ValueReference>${field}</fes:ValueReference><fes:Literal>${effisTime(ms)}</fes:Literal></fes:${op}>`;
  const box = `<fes:BBOX><fes:ValueReference>msGeometry</fes:ValueReference><gml:Envelope srsName="urn:ogc:def:crs:EPSG::4326"><gml:lowerCorner>${corner(south, west)}</gml:lowerCorner><gml:upperCorner>${corner(north, east)}</gml:upperCorner></gml:Envelope></fes:BBOX>`;
  return `${SERVER}/effis?${query({
    typeNames: "ms:modis.ba.poly",
    filter: `<fes:Filter xmlns:fes="http://www.opengis.net/fes/2.0" xmlns:gml="http://www.opengis.net/gml/3.2"><fes:And>${box}${than("PropertyIsGreaterThanOrEqualTo", from)}${than("PropertyIsLessThan", to)}</fes:And></fes:Filter>`,
  })}`;
}

/** "2026-12-25 13:10:00", in UTC, without saying so. */
function timeOf(value: unknown): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(String(value));
  const ms = m ? Date.parse(`${m[1]}T${m[2]}Z`) : Number.NaN;
  return Number.isNaN(ms) ? undefined : ms;
}

const isPosition = (p: unknown): p is Position =>
  Array.isArray(p) &&
  Number.isFinite(p[0]) &&
  Number.isFinite(p[1]) &&
  Math.abs(p[0]) <= 180 &&
  Math.abs(p[1]) <= 90;

/** The satellite is the last letter of its class: "6HOURS_2", "1DAY_S". */
const SATELLITES: Record<string, string> = {
  "1": "NOAA-20",
  "2": "NOAA-21",
  N: "Suomi NPP",
  S: "Sentinel-3",
  B: "Sentinel-3",
  A: "Aqua",
  T: "Terra",
};

export function parseHotspots({ features }: Features): Hotspot[] {
  // (an answer without the list is another one than we know: not "no fire anywhere")
  if (!Array.isArray(features)) throw new Error("EFFIS: no features");
  return features.flatMap(({ properties, geometry }) => {
    const at = timeOf(properties?.acq_at);
    const satellite = SATELLITES[String(properties?.CLASS).split("_").at(-1) as string];
    const lngLat = geometry?.coordinates;
    if (at === undefined || geometry?.type !== "Point" || !isPosition(lngLat)) return [];
    return [{ at, satellite: satellite ?? "", lngLat: [lngLat[0], lngLat[1]] }];
  });
}

export function parseBurnt({ features }: Features): Burnt[] {
  if (!Array.isArray(features)) throw new Error("EFFIS: no features");
  return features.flatMap(({ properties, geometry }) => {
    const [from, to, mapped] = ["FIREDATE", "FINALDATE", "LASTUPDATE"].map((k) =>
      timeOf(properties?.[k]),
    );
    const hectares = Number(properties?.AREA_HA);
    const id = String(properties?.id ?? "").slice(0, 20);
    if (from === undefined || mapped === undefined || !id || !(hectares > 0)) return [];
    const polygons = (
      geometry?.type === "Polygon"
        ? [geometry.coordinates]
        : geometry?.type === "MultiPolygon"
          ? geometry.coordinates
          : []
    ) as Position[][][];
    if (!polygons.length || !polygons.flat().every((ring) => ring.every(isPosition))) return [];
    return [{ id, from, to: Math.max(from, to ?? from), mapped, hectares, polygons }];
  });
}

/** The square of 0.01° a position is in: how usual-heat.json names them. */
export const cellOf = ([lon, lat]: Position) => `${Math.round(lon * 100)},${Math.round(lat * 100)}`;

/** `days` before `now` up to now, in steps small enough for one answer each (ms). */
export function* spans(now: number, days: number, step: number): Generator<[number, number]> {
  // (from midnight on: some times are only a date)
  const start = Math.floor(now / DAY_MS) * DAY_MS - days * DAY_MS;
  for (let from = start; from < now; from += step * DAY_MS) yield [from, from + step * DAY_MS];
}
