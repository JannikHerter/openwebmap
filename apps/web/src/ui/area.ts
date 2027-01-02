import type { TrafficSummaryResponse } from "@openwebmap/shared";
import type { LngLat } from "../lib/geo.ts";
import { tn } from "../lib/i18n.ts";
import { bothScripts } from "../lib/latin.ts";
import { snapToGrid } from "../traffic/grid.ts";

/**
 * The start screen's area card (AreaCard.tsx): the place, weather and traffic of what the map
 * shows. Pure helpers here: which requests a view needs, so that nearby views share them.
 */

/** Zoomed out further, "this area" is a country: the card isn't shown. */
export const AREA_MIN_ZOOM = 9;

/** What the card names: a state at zoom 9, the town from 10, its district from 13. */
export type NameLevel = "state" | "city" | "district";

export const nameLevel = (zoom: number): NameLevel =>
  zoom >= 13 ? "district" : zoom >= 10 ? "city" : "state";

const snap = (v: number, cell: number) => Math.round(v / cell) * cell;
const fixed = (v: number) => v.toFixed(4);

/** A point on a grid of `cell` degrees, as the request's coordinates: same cell, same URL. */
export function snapPoint([lon, lat]: LngLat, cell: number): LngLat {
  return [Number(fixed(snap(lon, cell))), Number(fixed(snap(lat, cell)))];
}

/**
 * Where to look up the name, and the key it is kept under: about 500 m apart in a town
 * (districts), 2 km for the town, 10 km for the state. Panning within a cell asks nothing.
 */
export function namePoint(center: LngLat, zoom: number): { point: LngLat; key: string } {
  const level = nameLevel(zoom);
  const cell = level === "district" ? 0.005 : level === "city" ? 0.02 : 0.1;
  const point = snapPoint(center, cell);
  return { point, key: `${level}:${point.join(",")}` };
}

/**
 * MOSMIX stations are 20–40 km apart, but the service picks the one at about the point's own
 * height: in the mountains a point 5 km off the town lies on a slope, 300 m higher, and gets
 * a summit station (Mittenwald → Kranzberg). So ~1 km cells under a town's name, 0.1° (~7 ×
 * 11 km) for a state. The service keeps each station's forecast for an hour: more cells,
 * not more DWD downloads.
 * Warnings are for areas whose edges run anywhere, also through a town: at the centre itself,
 * to ~100 m (a coarser grid can step over the edge and miss one). So nearly every settled move
 * asks again, as often as the traffic summary: a lookup in the places service's memory.
 */
export const forecastPoint = (center: LngLat, zoom: number) =>
  snapPoint(center, nameLevel(zoom) === "state" ? 0.1 : 0.01);
export const warningsPoint = (center: LngLat) => snapPoint(center, 0.001);

/**
 * Whether an answer asked at `asked` (a name, a forecast) may stand in at `point` while the
 * view's own loads: within 0.2° (about 13 × 22 km: nearer than the next MOSMIX station, and
 * most likely the same town). Panning around a town keeps the card as it is; Hamburg's name
 * or weather never stands on a view of Schwerin. 1° while the card names a state, an ordinary
 * pan at that zoom: its forecast is one point of the state anyway.
 * A distance, not a share of the view as for the traffic counts: half a view is 600 m on a
 * phone at zoom 14, and every other pan there would blank the card for a moment.
 */
export function nearby(asked: LngLat, point: LngLat, zoom: number): boolean {
  const reach = nameLevel(zoom) === "state" ? 1 : 0.2;
  return Math.abs(asked[0] - point[0]) <= reach && Math.abs(asked[1] - point[1]) <= reach;
}

/** Widest and tallest view the traffic is counted in, in degrees (the server allows 16 sq°). */
const MAX_SUMMARY_SPAN = 3;

/**
 * The bbox to count traffic in: the view, at most `MAX_SUMMARY_SPAN` around its centre (a
 * tilted view reaches the horizon, a big screen at zoom 9 shows a country), on a grid of half
 * a map tile at this zoom (the traffic layer's grid is four times coarser and padded: it loads
 * ahead, this counts what is in view).
 */
export function summaryBBox(
  view: [number, number, number, number],
  zoom: number,
  center: [number, number] = [(view[0] + view[2]) / 2, (view[1] + view[3]) / 2],
): [number, number, number, number] {
  const h = MAX_SUMMARY_SPAN / 2;
  const clamped: [number, number, number, number] = [
    Math.max(view[0], center[0] - h),
    Math.max(view[1], center[1] - h),
    Math.min(view[2], center[0] + h),
    Math.min(view[3], center[1] + h),
  ];
  // capped at grid zoom 20 (~50 m cells): finer than that, snapToGrid's 4 decimals would round
  // a cell to nothing; coarser, a street view would count reports a kilometre off screen
  return snapToGrid(clamped, Math.min(zoom + 2, 20));
}

/**
 * The view's centre for the same request (the map's centre isn't the bbox's middle when a
 * panel covers part of the map or the view is tilted), on half the bbox's grid: at most an
 * eighth of a tile off, and a small pan still stays on the same request.
 */
export const summaryCenter = (center: LngLat, zoom: number): LngLat =>
  snapPoint(center, 720 / 2 ** Math.min(Math.floor(zoom) + 3, 21));

/**
 * Whether counts made for the box `counted.bbox` at `counted.zoom` speak for a view (its
 * `summaryBBox`, centre and zoom): they are its own (the same box, also zoomed far in on a
 * street, where the boxes no longer shrink), or its centre (the place the card names) lies in
 * what was counted, at about the same scale (a zoom level: four times the area). So while the
 * next answer loads, a pan within a town keeps the town's counts and the card doesn't jump;
 * another town doesn't get the last one's, nor a town the whole state's.
 */
export function summaryCovers(
  counted: { bbox: [number, number, number, number]; zoom: number },
  bbox: [number, number, number, number],
  center: LngLat,
  zoom: number,
): boolean {
  if (counted.bbox.join() === bbox.join()) return true;
  const [w, s, e, n] = counted.bbox;
  const [lon, lat] = center;
  return lon >= w && lon <= e && lat >= s && lat <= n && Math.abs(zoom - counted.zoom) <= 1;
}

/** Address parts of a reverse geocoding result (Photon's properties). */
export interface AreaAddress {
  name?: string;
  type?: string;
  city?: string;
  district?: string;
  locality?: string;
  county?: string;
  state?: string;
  /** ISO code ("DE", "NL") of the place named. */
  countrycode?: string;
}

/** The name the card shows for a view at this level. */
export function areaName(a: AreaAddress, level: NameLevel): string | undefined {
  // a place node itself (a village far from any street) carries its own name
  const own = a.type === "city" || a.type === "locality" ? a.name : undefined;
  const city = a.city ?? own ?? a.locality ?? a.county;
  const parts =
    level === "state"
      ? [a.state ?? a.county ?? city]
      : [level === "district" && city && a.district !== city && a.district, city ?? a.state];
  const country = a.countrycode?.toLowerCase();
  const name = parts.flatMap((n) => (n ? [bothScripts(n, country)] : [])).join(", ");
  return name || undefined;
}

export type TrafficLevel = "light" | "moderate" | "heavy";

type Flow = TrafficSummaryResponse["flow"];
const UNMEASURED: Flow = { segments: 0, moderate: 0, slow: 0, jam: 0, closed: 0 };

/**
 * The measured flow that speaks for the place at the centre: what the feeds of its own country
 * measure at the centre of the view (`flowAtCenter`). Aachen or Kleve with Dutch motorways in
 * view would otherwise read "Traffic flowing · From live speed measurements" though none of
 * their own roads is measured, and Liège would be as busy as Antwerp at the edge of the view
 * (only the Netherlands, Flanders, Luxembourg's motorways and Hamburg publish live speeds).
 * The country is that of the name shown (`countrycode` of the reverse geocode).
 */
export const flowAt = (
  summary: Pick<TrafficSummaryResponse, "flowAtCenter">,
  countrycode?: string,
): Flow =>
  // (a traffic service older than `flowAtCenter` sends none)
  summary.flowAtCenter?.[countrycode?.toLowerCase() ?? ""] ?? UNMEASURED;

/**
 * How the traffic is, going by measured road segments (`flowAt`): the share of them slow or
 * jammed (below 55 % of free flow). Undefined without enough measurements to say.
 */
export function trafficLevel(flow: TrafficSummaryResponse["flow"]): TrafficLevel | undefined {
  if (flow.segments < 5) return undefined;
  // one slow road near a junction isn't heavy traffic for the whole area
  // "moderate" roads (55–80 % of free flow) still flow: only slower ones make it busy.
  // a measured closed road counts as congested, not as flowing
  const congested = flow.slow + flow.jam + flow.closed;
  if (congested < 2) return "light";
  const share = congested / flow.segments;
  return share < 0.04 ? "light" : share < 0.12 ? "moderate" : "heavy";
}

/** "2 jams · 1 closure", or "" when nothing is reported. */
export function reportCounts(s: Pick<TrafficSummaryResponse, "jams" | "accidents" | "closures">) {
  return [
    s.jams ? tn("areaJam", s.jams) : "",
    s.accidents ? tn("areaAccident", s.accidents) : "",
    s.closures ? tn("areaClosure", s.closures) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
