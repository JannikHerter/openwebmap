import { type BurntArea, FIRES_PRECISION, type FiresResponse } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { distanceM, type LngLat } from "../lib/geo.ts";
import type { View } from "../ui/AreaCard.tsx";
import { type Area, areaOf, contains } from "../weather/warningsMap.ts";

/**
 * The wildfire layer's data (docs/data-sources/fires.md). The Android port is
 * core/model/Fires.kt.
 */

const HOUR = 3_600_000;
/** A satellite saw it in its last passes; after that it may be out, or hidden. */
export const NEW_MS = 6 * HOUR;
/** Older heat isn't shown: the satellites have looked again two to eight times by then. */
export const SHOWN_MS = 24 * HOUR;
/**
 * Without a newer image than this we don't know what burns: the satellites leave gaps of up to
 * 12 hours, and EFFIS has their data up to 4 hours later.
 */
export const UNKNOWN_MS = 16 * HOUR;
/** The server asks EFFIS every half hour: after six misses its data may be old. */
const OLD_MS = 3 * HOUR;
const BURNT_OLD_MS = 48 * HOUR;
/** How far from its dot the heat may be: half of the coarsest satellite's squares (m). */
export const SPOT_RADIUS_M = 500;

/** Heat a satellite saw. */
export interface Spot {
  at: number;
  satellite: string;
  lngLat: LngLat;
  /** Heat is seen there all year: a factory, a gas flare, a volcano. */
  usual: boolean;
}
export interface Burnt extends Area {
  area: BurntArea;
}
export interface FiresData {
  bounds: FiresResponse["bounds"];
  /** The newest last: drawn over the others. */
  spots: Spot[];
  burnt: Burnt[];
  /** The newest image (ms). */
  newest: number | undefined;
  checked: number;
  burntChecked: number;
}

export function readFires(answer: FiresResponse): FiresData {
  const spots = answer.passes
    .flatMap(({ at, satellite, spots, usual }) =>
      [spots, usual].flatMap((line, i) =>
        decodePolyline(line, FIRES_PRECISION).map(
          (lngLat): Spot => ({ at: Date.parse(at), satellite, lngLat, usual: i === 1 }),
        ),
      ),
    )
    .sort((a, b) => a.at - b.at);
  return {
    bounds: answer.bounds,
    spots,
    burnt: answer.burnt.map((area) => ({ ...areaOf(area.shape), area })),
    newest: spots.at(-1)?.at,
    checked: Date.parse(answer.checked ?? "") || 0,
    burntChecked: Date.parse(answer.burntChecked ?? "") || 0,
  };
}

const unknown = ({ newest }: FiresData, now: number) =>
  newest === undefined || now - newest > UNKNOWN_MS;

/** The heat to show: none when the newest image is too old to say what burns. */
export const spotsAt = (data: FiresData, now: number): Spot[] =>
  unknown(data, now) ? [] : data.spots.filter((s) => now - s.at <= SHOWN_MS);

export const burntKnown = ({ burntChecked }: FiresData, now: number) =>
  now - burntChecked <= BURNT_OLD_MS;

export const burntAt = (data: FiresData, now: number): Burnt[] =>
  burntKnown(data, now) ? data.burnt : [];

/**
 * What to say about a view. `none`: no satellite saw heat in it (a factory can burn too), which is not the same as no
 * fire. `unknown`: no image is new enough to say anything.
 */
export function lookAt(
  data: FiresData,
  { bounds, center }: Pick<View, "bounds" | "center">,
  now: number,
): "unknown" | "notHere" | "old" | "none" | undefined {
  const inside = ([w, s, e, n]: readonly number[], [x, y]: LngLat) =>
    x >= (w as number) && x <= (e as number) && y >= (s as number) && y <= (n as number);
  if (!inside(data.bounds, center)) return "notHere";
  if (unknown(data, now)) return "unknown";
  if (now - data.checked > OLD_MS) return "old";
  return spotsAt(data, now).some((s) => inside(bounds, s.lngLat)) ? undefined : "none";
}

/** Further in, a tap is about a street or a house, no longer about the square a satellite saw. */
const TAP_BELOW_ZOOM = 14;
/** A finger's radius (px). */
const TAP_PX = 14;

/** What is at a tap: the newest heat (a fire before a factory), and the burnt area. */
export function firesAt(
  data: FiresData,
  at: LngLat,
  zoom: number,
  now: number,
): { spot?: Spot; burnt?: BurntArea } | undefined {
  if (zoom >= TAP_BELOW_ZOOM) return undefined;
  const metresPerPx = (78_271.5 * Math.cos((at[1] * Math.PI) / 180)) / 2 ** zoom;
  const reach = Math.max(SPOT_RADIUS_M, TAP_PX * metresPerPx);
  const near = spotsAt(data, now).filter((s) => distanceM(s.lngLat, at) <= reach);
  const spot = near.findLast((s) => !s.usual) ?? near.at(-1);
  const burnt = burntAt(data, now).findLast((b) => contains(b, at))?.area;
  return spot || burnt ? { ...(spot && { spot }), ...(burnt && { burnt }) } : undefined;
}

/** `kind`: how the map draws it. */
export const spotsGeoJson = (
  spots: Spot[],
  now: number,
): GeoJSON.FeatureCollection<GeoJSON.Point, { kind: "new" | "older" | "usual" }> => ({
  type: "FeatureCollection",
  features: spots.map(({ lngLat, at, usual }) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: lngLat },
    properties: { kind: usual ? "usual" : now - at <= NEW_MS ? "new" : "older" },
  })),
});

export const burntGeoJson = (burnt: Burnt[]): GeoJSON.FeatureCollection<GeoJSON.MultiPolygon> => ({
  type: "FeatureCollection",
  features: burnt.map(({ polygons }) => ({
    type: "Feature",
    geometry: { type: "MultiPolygon", coordinates: polygons },
    properties: {},
  })),
});
