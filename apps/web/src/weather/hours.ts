import type { ForecastHour, ForecastSky } from "@openwebmap/shared";

export const HOUR_MS = 3_600_000;

/** An hour as people read "15:00": the weather from three to four. */
export interface HourAhead {
  /** When the hour begins (epoch ms). */
  start: number;
  tempC: number;
  windKph?: number;
  /** Of the hour that begins then. */
  sky: ForecastSky;
  precipMm?: number;
}

/** Less is "0 mm" when rounded. */
const MIN_HOUR_MM = 0.05;

/** Enough rain or snow to name the amount. */
export const isWet = (h: HourAhead) => (h.precipMm ?? 0) >= MIN_HOUR_MM;

/**
 * The forecast by the hour that begins. A `ForecastHour` has the temperature and the wind at its
 * time, but the rain and the sky of the hour before it: read as they are, a shower from three to
 * four would stand at four. So an hour takes its rain from the value at its end, and its
 * temperature from the one at its beginning. The hour that has begun already has no such value
 * any more: it takes both from its end, as the forecast's headline does.
 */
export function hoursAhead(hours: ForecastHour[], now: number): HourAhead[] {
  // Drop elapsed hours before pairing so the first hour agrees with the headline.
  const ahead = hours.filter((hour) => Date.parse(hour.time) > now);
  return ahead.map((end, i) => {
    const start = Date.parse(end.time) - HOUR_MS;
    const before = ahead[i - 1];
    const { tempC, windKph } = before && Date.parse(before.time) === start ? before : end;
    return {
      start,
      tempC,
      sky: end.sky,
      ...(windKph !== undefined && { windKph }),
      ...(end.precipMm !== undefined && { precipMm: end.precipMm }),
    };
  });
}
