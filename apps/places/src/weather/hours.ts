import type { ForecastHour, ForecastSky } from "@openwebmap/shared";

/** A forecast as its parser reads it, whoever publishes it. */
export interface ParsedForecast {
  /** When the publisher issued it (ISO); "" when it doesn't say. */
  issued: string;
  hours: ForecastHour[];
}

/**
 * The same in about 2.5 kB for ten days: numbers only. As objects ten days take some 30 kB, and
 * a string cut out of the publisher's file keeps the whole file in memory (400 MOSMIX stations
 * held 155 MB that way).
 */
export interface PackedForecast {
  issuedMs: number;
  firstMs: number;
  /** Five numbers per hour: hours since the first, °C × 10, mm × 100, sky, km/h (−1: unknown). */
  values: Int16Array;
}

const HOUR_MS = 3_600_000;
const FIELDS = 5;
const SKIES: ForecastSky[] = [
  "clear",
  "partly",
  "cloudy",
  "fog",
  "drizzle",
  "rain",
  "sleet",
  "snow",
  "showers",
  "thunder",
];

export function packForecast({ issued, hours }: ParsedForecast): PackedForecast {
  const firstMs = Date.parse(hours[0]?.time ?? "");
  const values = new Int16Array(hours.length * FIELDS);
  for (const [i, h] of hours.entries())
    values.set(
      [
        Math.round((Date.parse(h.time) - firstMs) / HOUR_MS),
        Math.round(h.tempC * 10),
        h.precipMm === undefined ? -1 : Math.round(h.precipMm * 100),
        SKIES.indexOf(h.sky),
        h.windKph === undefined ? -1 : Math.round(h.windKph),
      ],
      i * FIELDS,
    );
  return { issuedMs: Date.parse(issued), firstMs, values };
}

export function unpackForecast({ issuedMs, firstMs, values }: PackedForecast): ParsedForecast {
  const hours: ForecastHour[] = [];
  for (let i = 0; i < values.length; i += FIELDS) {
    const [since = 0, temp = 0, precip = -1, sky = 0, wind = -1] = values.subarray(i, i + FIELDS);
    const hour: ForecastHour = {
      time: new Date(firstMs + since * HOUR_MS).toISOString(),
      tempC: temp / 10,
      sky: SKIES[sky] ?? "cloudy",
    };
    if (precip >= 0) hour.precipMm = precip / 100;
    if (wind >= 0) hour.windKph = wind;
    hours.push(hour);
  }
  return { issued: Number.isNaN(issuedMs) ? "" : new Date(issuedMs).toISOString(), hours };
}
