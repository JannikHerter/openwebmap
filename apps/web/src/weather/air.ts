import type { AirSensor, AirStation } from "@openwebmap/shared";
import { distanceM } from "../lib/geo.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import type { View } from "../ui/AreaCard.tsx";
import type { LayerState } from "../ui/LayerLegend.tsx";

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

export type AirPoint = AirStation | AirSensor;
export const SENSOR_COLOR = "#805ad5";

/** A reading older than this is drawn faded (Belgium's come about two hours late). */
export const AIR_OLD_MS = 2 * 3_600_000;

/** The reading is older than AIR_OLD_MS at `now`. */
export function isOldReading(s: AirPoint, now: number): boolean {
  return now - Date.parse(s.measuredAt) > AIR_OLD_MS;
}

/**
 * Stations as GeoJSON points for the map layer. MapLibre flattens nested properties, so the
 * station goes in as one JSON string for the popup. Unknown levels are dropped; the worst
 * level comes last, so it is drawn on top where dots overlap. `old`: an old reading at `now`.
 */
export function stationsToGeoJson(
  stations: AirPoint[],
  now = Date.now(),
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: "FeatureCollection",
    features: stations
      .filter(
        (s) =>
          ("monitorId" in s
            ? Number.isSafeInteger(s.monitorId) && s.monitorId > 0
            : Number.isInteger(s.index) && s.index >= 0 && s.index < AIR_LEVELS.length) &&
          Number.isFinite(s.lon) &&
          Number.isFinite(s.lat),
      )
      .sort((a, b) => ("index" in a ? a.index : -1) - ("index" in b ? b.index : -1))
      .map((s) => ({
        type: "Feature",
        id: s.id,
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: {
          ...("index" in s
            ? { index: s.index, color: AIR_COLORS[s.index] }
            : { color: SENSOR_COLOR }),
          old: isOldReading(s, now),
          station: JSON.stringify(s),
        },
      })),
  };
}

/** The newest reading's time, for the legend's "Measured 14:00". */
export function newestReading(stations: AirPoint[]): string | undefined {
  let newest: string | undefined;
  for (const s of stations) if (!newest || s.measuredAt > newest) newest = s.measuredAt;
  return newest;
}

/** Farther than this from every station, there is no network of stations we know. */
const NO_STATIONS_KM = 100;

/**
 * The layer's state for a view (west, south, east, north), from the stations we have.
 * Between two stations of a network there is "nothing here"; where no network is near, no data.
 */
export function airState(
  stations: AirPoint[],
  { bounds: [w, s, e, n], center }: Pick<View, "bounds" | "center">,
  now: number,
): LayerState | undefined {
  if (!stations.some((a) => a.lon >= w && a.lon <= e && a.lat >= s && a.lat <= n)) {
    const near = stations.some((a) => distanceM(center, [a.lon, a.lat]) < NO_STATIONS_KM * 1000);
    return near ? "empty" : "notHere";
  }
  const newest = newestReading(stations);
  return newest && now - Date.parse(newest) > AIR_OLD_MS ? { old: newest } : undefined;
}

/** Keep an unfamiliar publisher's name instead of attributing its values to another network. */
export function airCredit(source: string): string {
  switch (source) {
    case "Umweltbundesamt":
      return t("airAttribution");
    case "IRCEL-CELINE":
      return t("airAttributionBe");
    case "EEA":
      return t("airAttributionEea");
    default:
      return `${source} · ${t("airProcessed")}`;
  }
}
