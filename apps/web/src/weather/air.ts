import type { AirStation } from "@openwebmap/shared";
import type { MessageKey } from "../lib/i18n.ts";

/** The five levels of UBA's air quality index (0 very good … 4 very poor). */
export const AIR_LEVELS: MessageKey[] = [
  "airVeryGood",
  "airGood",
  "airModerate",
  "airPoor",
  "airVeryPoor",
];

/** UBA's index colours (the same as the place card's dot, styles.css .air-0 … .air-4). */
export const AIR_COLORS = ["#50ccaa", "#50f0e6", "#f0e641", "#ff5050", "#960032"];

/**
 * Stations as GeoJSON points for the map layer. MapLibre flattens nested properties, so the
 * station goes in as one JSON string for the popup. Unknown levels are dropped; the worst
 * level comes last, so it is drawn on top where dots overlap.
 */
export function stationsToGeoJson(
  stations: AirStation[],
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: "FeatureCollection",
    features: stations
      .filter(
        (s) =>
          Number.isInteger(s.index) &&
          s.index >= 0 &&
          s.index < AIR_LEVELS.length &&
          Number.isFinite(s.lon) &&
          Number.isFinite(s.lat),
      )
      .sort((a, b) => a.index - b.index)
      .map((s) => ({
        type: "Feature",
        id: s.id,
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { index: s.index, station: JSON.stringify(s) },
      })),
  };
}

/** The newest reading's time, for the legend's "Measured 14:00". */
export function newestReading(stations: AirStation[]): string | undefined {
  let newest: string | undefined;
  for (const s of stations) if (!newest || s.measuredAt > newest) newest = s.measuredAt;
  return newest;
}
