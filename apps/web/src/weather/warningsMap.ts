import {
  type MapWarning,
  WARNINGS_MAP_PRECISION,
  type WarningGap,
  type WarningShape,
  type WarningsMapResponse,
} from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import type { LngLat } from "../lib/geo.ts";
import type { View } from "../ui/AreaCard.tsx";
import type { LayerState } from "../ui/LayerLegend.tsx";

/** The weather warnings layer's data. The Android port is core/model/WarningsMap.kt. */

/** Drawn from moderate to extreme: the more severe one lies on top. */
export const SEVERITIES = ["moderate", "severe", "extreme"] as const;
export const WARNING_COLORS = ["#f2b705", "#f0700a", "#c8102e"];

type Box = [west: number, south: number, east: number, north: number];

interface Area {
  /** Polygons, rings, points. */
  polygons: LngLat[][][];
  box: Box;
}
export interface DrawnWarning extends Area {
  warning: MapWarning;
  /** When it holds (ms); one without an end stays until its service takes it back. */
  from: number;
  to: number;
}
export interface DrawnGap extends Area {
  gap: WarningGap;
}
/** On land its map is complete: it isn't hatched. */
const isCoast = ({ gap }: DrawnGap) => gap.why === "coast";

export interface WarningsData {
  warnings: DrawnWarning[];
  gaps: DrawnGap[];
  checked: WarningsMapResponse["checked"];
}

function areaOf(shape: WarningShape): Area {
  const polygons = shape.map((rings) =>
    rings.map((ring) => decodePolyline(ring, WARNINGS_MAP_PRECISION)),
  );
  const box: Box = [180, 90, -180, -90];
  for (const [ring = []] of polygons)
    for (const [x, y] of ring) {
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  return { polygons, box };
}

/** A time that is always, for a warning without one ("in force", "until further notice"). */
const FOREVER = 8.64e15;

export function readWarnings(answer: WarningsMapResponse): WarningsData {
  const shapes = answer.shapes.map(areaOf);
  return {
    warnings: answer.warnings.flatMap((warning) => {
      const area = shapes[warning.shape];
      const from = Date.parse(warning.onset ?? "");
      const to = Date.parse(warning.expires ?? "");
      if (!area) return [];
      return [
        {
          ...area,
          warning,
          from: Number.isNaN(from) ? -FOREVER : from,
          to: Number.isNaN(to) ? FOREVER : to,
        },
      ];
    }),
    gaps: answer.gaps.map((gap) => ({ ...areaOf(gap.shape), gap })),
    checked: answer.checked,
  };
}

/** A time to look at: now, the rest of today, or one of the next days (ms, `to` not included). */
export interface Span {
  from: number;
  to: number;
}

/** Now, today and the next two days, on this device's clock. Services rarely warn further ahead. */
export function spansAt(now: number): Span[] {
  const midnight = (days: number) => {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
  };
  return [
    { from: now, to: now + 1 },
    { from: now, to: midnight(1) },
    { from: midnight(1), to: midnight(2) },
    { from: midnight(2), to: midnight(3) },
  ];
}

export const holdsIn = (w: Pick<DrawnWarning, "from" | "to">, span: Span) =>
  w.from < span.to && w.to > span.from;

/** Inside the outer ring and in no hole. */
function contains({ polygons, box }: Area, [x, y]: LngLat): boolean {
  if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return false;
  return polygons.some((rings) => {
    let inside = false;
    for (const ring of rings)
      for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = ring[i - 1] as LngLat;
        const [bx, by] = ring[i] as LngLat;
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      }
    return inside;
  });
}

/** Whether a line from a to b touches the box (Liang–Barsky). */
function crosses([ax, ay]: LngLat, [bx, by]: LngLat, [w, s, e, n]: Box): boolean {
  let from = 0;
  let to = 1;
  for (const [d, room] of [
    [ax - bx, ax - w],
    [bx - ax, e - ax],
    [ay - by, ay - s],
    [by - ay, n - ay],
  ] as const) {
    if (d === 0) {
      if (room < 0) return false;
    } else if (d < 0) from = Math.max(from, room / d);
    else to = Math.min(to, room / d);
  }
  return from <= to;
}

/** Whether any of the area is in the box: an edge of it, or all of the box lies inside. */
function inView(area: Area, view: Box): boolean {
  const [w, s, e, n] = area.box;
  if (w > view[2] || e < view[0] || s > view[3] || n < view[1]) return false;
  const edge = area.polygons.some((rings) =>
    rings.some((ring) => ring.some((b, i) => i > 0 && crosses(ring[i - 1] as LngLat, b, view))),
  );
  return edge || contains(area, [(view[0] + view[2]) / 2, (view[1] + view[3]) / 2]);
}

/**
 * What a view shows at a time. `gaps`: the countries in it whose warnings aren't all there;
 * `coast`: those where only some for the coast or the sea are missing. With one of them in view, "nothing here" would be a claim we can't make, nor where the centre is
 * not in a country we know (`known`).
 */
export function lookAt(
  { warnings, gaps }: WarningsData,
  { bounds, center }: Pick<View, "bounds" | "center">,
  span: Span,
  known: boolean,
): { state: LayerState | undefined; gaps: WarningGap[]; coast: WarningGap[] } {
  const missing = gaps.filter((g) => inView(g, bounds));
  const some = warnings.some((w) => holdsIn(w, span) && inView(w, bounds));
  const state = some
    ? undefined
    : missing.some((g) => !isCoast(g) && contains(g, center))
      ? "notHere"
      : missing.length
        ? undefined
        : known
          ? "empty"
          : "notHere";
  const named = (list: DrawnGap[]) => list.map((g) => g.gap);
  return {
    state,
    gaps: named(missing.filter((g) => !isCoast(g))),
    coast: named(missing.filter(isCoast)),
  };
}

/** MeteoAlarm's terms: at most ten minutes from its feeds to the user. */
const OLD_MS = 10 * 60_000;

/** Since when the data is too old: our copy (`at`), or what the server had of MeteoAlarm by then. */
export function oldSince(checked: WarningsData["checked"], at: number, now: number) {
  const since = Math.min(at, Date.parse(checked.meteoalarm ?? "") || at);
  return now - since > OLD_MS ? since : undefined;
}

/** The warnings at a point in that time, the most severe first, and the gap it is in. */
export function warningsAt({ warnings, gaps }: WarningsData, at: LngLat, span: Span) {
  return {
    warnings: warnings
      .filter((w) => holdsIn(w, span) && contains(w, at))
      .map((w) => w.warning)
      .reverse(),
    gap: gaps.find((g) => contains(g, at))?.gap,
  };
}

const collection = <P extends GeoJSON.GeoJsonProperties>(
  areas: Array<{ polygons: LngLat[][][]; properties: P }>,
): GeoJSON.FeatureCollection<GeoJSON.MultiPolygon, P> => ({
  type: "FeatureCollection",
  features: areas.map(({ polygons, properties }) => ({
    type: "Feature",
    geometry: { type: "MultiPolygon", coordinates: polygons },
    properties,
  })),
});

/** In the order they are drawn (the server's: the most severe last). */
export const warningsGeoJson = (data: WarningsData | undefined) =>
  collection(
    (data?.warnings ?? []).map(({ warning, polygons, from, to }) => ({
      polygons,
      properties: { level: SEVERITIES.indexOf(warning.severity), from, to },
    })),
  );

/** The countries to hatch. */
export const gapsGeoJson = (data: WarningsData | undefined) =>
  collection(
    (data?.gaps ?? [])
      .filter((g) => !isCoast(g))
      .map(({ gap, polygons }) => ({ polygons, properties: { country: gap.country } })),
  );

/** The hatching of the countries that aren't available: grey diagonals, RGBA. */
export function hatch(size = 16): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      data.set([107, 114, 128, (x + y) % size < size / 5 ? 190 : 30], 4 * (y * size + x));
  return { width: size, height: size, data };
}
