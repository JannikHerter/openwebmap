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

/** A reading older than this is drawn faded (Belgium's come about two hours late). */
export const AIR_OLD_MS = 2 * 3_600_000;

/** The reading is older than AIR_OLD_MS at `now`. */
export function isOldReading(s: AirStation, now: number): boolean {
  return now - Date.parse(s.measuredAt) > AIR_OLD_MS;
}

/**
 * Stations as GeoJSON points for the map layer. MapLibre flattens nested properties, so the
 * station goes in as one JSON string for the popup. Unknown levels are dropped; the worst
 * level comes last, so it is drawn on top where dots overlap. `old`: an old reading at `now`.
 */
export function stationsToGeoJson(
  stations: AirStation[],
  now = Date.now(),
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
        properties: { index: s.index, old: isOldReading(s, now), station: JSON.stringify(s) },
      })),
  };
}

/** The newest reading's time, for the legend's "Measured 14:00". */
export function newestReading(stations: AirStation[]): string | undefined {
  let newest: string | undefined;
  for (const s of stations) if (!newest || s.measuredAt > newest) newest = s.measuredAt;
  return newest;
}
