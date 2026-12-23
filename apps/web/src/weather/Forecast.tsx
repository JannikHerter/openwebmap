import type { ForecastResponse, ForecastSky } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { HOUR } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";

export const SKY: Record<ForecastSky, MessageKey> = {
  clear: "skyClear",
  partly: "skyPartly",
  cloudy: "skyCloudy",
  fog: "skyFog",
  drizzle: "skyDrizzle",
  rain: "skyRain",
  sleet: "skySleet",
  snow: "skySnow",
  showers: "skyShowers",
  thunder: "skyThunder",
};

// the region shares one time zone: times as they are there, whatever the device's zone
const hourFmt = new Intl.DateTimeFormat(locale, {
  hour: HOUR,
  minute: "2-digit",
  timeZone: "Europe/Berlin",
});
const dayFmt = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
// "3 mm", in Arabic "3 مم" (a Latin "mm" would read "mm 3" there)
const precipFmt = new Intl.NumberFormat(locale, {
  style: "unit",
  unit: "millimeter",
  unitDisplay: "short",
  maximumFractionDigits: 0,
});

export const temp = (c: number) => `${Math.round(c)}°`;

/** DWD writes station names in capitals: "KOELN/BONN" → "Koeln/Bonn". */
export const stationName = (name: string) =>
  name
    .toLowerCase()
    .replace(/(^|[\s/(.-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());

/**
 * The publishers this app credits (`ForecastSource`): the service leaves out the others.
 */
export const FORECAST_SOURCES = "&sources=dwd,metno";

/** Whose forecast it is, and for where: under every forecast (both are CC BY 4.0). */
export function ForecastSource({ forecast }: { forecast: ForecastResponse }) {
  const { formatDistance } = useDistances();
  return (
    <LicensedText
      text={
        forecast.source === "metno"
          ? t("forecastSourceMetno")
          : t("forecastSource", {
              station: stationName(forecast.station.name),
              distance: formatDistance(forecast.station.distanceKm * 1000),
            })
      }
    />
  );
}

/** Weather of the next hours and days: the nearest DWD station's, or MET Norway's. */
export function Forecast({ lngLat }: { lngLat: LngLat }) {
  const [forecast, setForecast] = useState<ForecastResponse>();
  const key = `${lngLat[0].toFixed(2)},${lngLat[1].toFixed(2)}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the position
  useEffect(() => {
    setForecast(undefined);
    const controller = new AbortController();
    fetch(
      `/api/places/v1/forecast?lat=${lngLat[1].toFixed(4)}&lon=${lngLat[0].toFixed(4)}${FORECAST_SOURCES}`,
      { signal: withTimeout(controller.signal) },
    )
      .then((r) => (r.ok ? (r.json() as Promise<ForecastResponse>) : undefined))
      .then((d) => d?.hours.length && setForecast(d))
      .catch(() => {});
    return () => controller.abort();
  }, [key]);

  const now = forecast?.hours[0];
  if (!forecast || !now) return null;
  // every third hour of the next day: enough to see the day's course
  const hours = forecast.hours.filter((_, i) => i % 3 === 0).slice(0, 8);
  return (
    <details className="forecast">
      <summary>
        <Icon name={`sky-${now.sky}`} size={18} />
        {t("forecast")}: <strong>{temp(now.tempC)}</strong> {t(SKY[now.sky])}
      </summary>
      <ol className="forecast-hours" aria-label={t("forecastHours")}>
        {hours.map((h) => (
          <li key={h.time}>
            {/* the temperature at that time (the sky and rain are of the hour before it) */}
            <span className="muted">{hourFmt.format(Date.parse(h.time))}</span>
            <Icon name={`sky-${h.sky}`} size={18} />
            <span>{temp(h.tempC)}</span>
          </li>
        ))}
      </ol>
      <ol className="forecast-days" aria-label={t("forecastDays")}>
        {forecast.days.map((d) => (
          <li key={d.date}>
            <span className="forecast-day">{dayFmt.format(Date.parse(`${d.date}T12:00:00Z`))}</span>
            <Icon name={`sky-${d.sky}`} size={18} />
            <span className="visually-hidden">{t(SKY[d.sky])}</span>
            <span>
              <strong>{temp(d.maxC)}</strong> <span className="muted">{temp(d.minC)}</span>
            </span>
            {d.precipMm >= 0.5 ? (
              <span className="muted">{precipFmt.format(d.precipMm)}</span>
            ) : (
              <span />
            )}
          </li>
        ))}
      </ol>
      <p className="muted">
        <ForecastSource forecast={forecast} />
      </p>
    </details>
  );
}
