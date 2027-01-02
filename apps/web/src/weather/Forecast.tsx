import type { ForecastResponse, ForecastSky } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatTime, isElsewhere } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { HOUR_MS, type HourAhead, hoursAhead, isWet } from "./hours.ts";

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

const dayFmt = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
const unitFmt = (unit: string, maximumFractionDigits: number) =>
  new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "short",
    maximumFractionDigits,
  });
// "3 mm", in Arabic "3 مم" (a Latin "mm" would read "mm 3" there)
const precipFmt = unitFmt("millimeter", 0);
// an hour's rain is often less than a millimetre
const hourPrecipFmt = unitFmt("millimeter", 1);
const kphFmt = unitFmt("kilometer-per-hour", 0);
const mphFmt = unitFmt("mile-per-hour", 0);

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

/**
 * The next 24 hours in a row that scrolls: every one of them, as a shower may last only one. On
 * the clock of the place, and said so where the device's shows another time.
 */
function ForecastHours({ ahead, timeZone }: { ahead: HourAhead[]; timeZone: string }) {
  const { units, kmPerUnit } = useDistances();
  const windFmt = units === "miles" ? mphFmt : kphFmt;
  // a dry day needs no empty line
  const rainLine = ahead.some(isWet);
  return (
    <>
      {ahead.some((h) => isElsewhere(h.start, timeZone)) ? (
        <p className="muted">
          {t("forecastHours")} · {t("localTimeLabel")}
        </p>
      ) : null}
      <ol className="forecast-hours" aria-label={t("forecastHours")}>
        {ahead.map((h) => (
          <li key={h.start}>
            <span className="muted">{formatTime(h.start, timeZone)}</span>
            <Icon name={`sky-${h.sky}`} size={18} />
            <span className="visually-hidden">{t(SKY[h.sky])}</span>
            <span>{temp(h.tempC)}</span>
            {rainLine ? (
              <span className="forecast-value">
                {isWet(h) ? (
                  <>
                    <span className="visually-hidden">{t("forecastRain")} </span>
                    {hourPrecipFmt.format(h.precipMm ?? 0)}
                  </>
                ) : null}
              </span>
            ) : null}
            {h.windKph === undefined ? null : (
              <span className="forecast-value muted">
                <span className="visually-hidden">{t("forecastWind")} </span>
                {windFmt.format(h.windKph / kmPerUnit)}
              </span>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

/** /v1/forecast has max-age=900. An hour can end while the browser still has the same reply. */
const REFRESH_MS = 15 * 60_000;

function useForecast([lon, lat]: LngLat) {
  const url = `/api/places/v1/forecast?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}${FORECAST_SOURCES}`;
  const [reply, setReply] = useState<{ url: string; forecast: ForecastResponse }>();
  const [at, setAt] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    let next = 0;
    const update = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      setAt(now);
      if (now >= next) {
        next = now + REFRESH_MS;
        controller?.abort();
        controller = new AbortController();
        const signal = withTimeout(controller.signal);
        fetch(url, { signal })
          .then((r) => (r.ok ? (r.json() as Promise<ForecastResponse>) : undefined))
          .then((forecast) => {
            if (!signal.aborted && forecast?.hours.length) setReply({ url, forecast });
          })
          // A failed refresh leaves the hours that are still ahead.
          .catch(() => {});
      }
      timer = setTimeout(update, Math.min(next - now, HOUR_MS - (now % HOUR_MS)));
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      controller?.abort();
    };
  }, [url]);
  return { forecast: reply?.url === url ? reply.forecast : undefined, at };
}

/** Weather of the next hours and days: the nearest DWD station's, or MET Norway's. */
export function Forecast({ lngLat }: { lngLat: LngLat }) {
  const timeZone = useZoneAt()(lngLat);
  const { forecast, at } = useForecast(lngLat);
  if (!forecast) return null;
  const ahead = hoursAhead(forecast.hours, at);
  const now = ahead[0];
  if (!now) return null;
  const today = weekHour(at, timeZone).date;
  const days = forecast.days.filter((d) => d.date >= today);
  return (
    <details className="forecast">
      <summary>
        {now.start <= at ? (
          <>
            <Icon name={`sky-${now.sky}`} size={18} />
            {t("forecast")}: <strong>{temp(now.tempC)}</strong> {t(SKY[now.sky])}
          </>
        ) : (
          t("forecast")
        )}
      </summary>
      <ForecastHours ahead={ahead} timeZone={timeZone} />
      <ol className="forecast-days" aria-label={t("forecastDays")}>
        {days.map((d) => (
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
