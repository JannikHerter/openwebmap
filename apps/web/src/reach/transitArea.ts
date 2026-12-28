import type { Feature, FeatureCollection, Position } from "geojson";
import type { RouteOptions } from "../directions/travelOptions.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { TransitTime } from "../state.tsx";
import { allowedModes, getJson } from "../transit/motis.ts";

/**
 * Where public transport gets one in time, leaving some time within an hour: one area per time
 * step, the largest first, each with a point for its label (apps/transit/src/reach.ts). Kotlin port: core/api/TransitArea.kt.
 */
export interface TransitArea extends FeatureCollection {
  /** Why there is no area. */
  none: "no-modes" | "no-stops" | "no-departures" | "outside-timetable" | undefined;
  /** With "outside-timetable": the days there are timetables of, epoch ms. */
  timetable?: { from: number; until: number };
}

/** The steps shown for a time: its thirds. */
export const reachSteps = (minutes: number): number[] =>
  [1, 2, 3].map((third) => (minutes * third) / 3);

/**
 * From when one may leave, for an hour: the time chosen for trips, else now in steps of five
 * minutes, so that asking again gets the same answer. A time to arrive by says nothing here.
 */
export function leavingFrom({ time, arriveBy }: TransitTime, now: number): number {
  const step = 5 * 60_000;
  return time !== undefined && !arriveBy ? time : Math.ceil(now / step) * step;
}

export async function fetchTransitArea(
  [lon, lat]: LngLat,
  minutes: number,
  time: number,
  options: Pick<RouteOptions, "regionalOnly" | "excludedModes">,
  signal?: AbortSignal,
): Promise<TransitArea> {
  const modes = allowedModes(options);
  if (modes === "") return { type: "FeatureCollection", features: [], none: "no-modes" };
  const query = new URLSearchParams({
    lat: lat.toFixed(6),
    lon: lon.toFixed(6),
    time: String(time),
    contours: reachSteps(minutes).join(),
    ...(modes ? { transitModes: modes } : {}),
  });
  // (it may wait 15 s for its turn)
  const area = await getJson<TransitArea>(`/api/transit/v1/reach?${query}`, signal, 30_000);
  return {
    ...area,
    none: area.none,
    features: area.features.flatMap((f): Feature[] => {
      const { contour: n, label } = f.properties as { contour: number; label: Position };
      return [
        { ...f, properties: { step: n < minutes ? "inner" : "outer" } },
        {
          type: "Feature",
          properties: { label: t("minutesShort", { n }) },
          geometry: { type: "Point", coordinates: label },
        },
      ];
    }),
  };
}
