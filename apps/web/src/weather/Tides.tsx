import { isTidePlace, type Tides, type TidesResponse } from "@openwebmap/shared/tides";
import { useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatTime, formatTimeAt, sameDay } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";

const heightFmt = (unit: string) =>
  new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: "negative",
  });
const metreFmt = heightFmt("meter");
const footFmt = heightFmt("foot");

/**
 * High and low water at a beach, harbour or ferry pier, where an official publisher predicts
 * them (docs/data-sources/tides.md). Which station, how far away, and that it isn't for navigation
 * is read without opening it.
 */
export function TidesInfo({ place }: { place: Place }) {
  const { units, formatDistance } = useDistances();
  const timeZone = useZoneAt()(place.lngLat);
  const [tides, setTides] = useState<Tides>();
  // a card left open must not go on naming a high water that is over
  const [now, setNow] = useState(Date.now);
  const wanted = isTidePlace(place.category);
  const at = `lat=${place.lngLat[1].toFixed(5)}&lon=${place.lngLat[0].toFixed(5)}`;
  useEffect(() => {
    setTides(undefined);
    if (!wanted) return;
    const controller = new AbortController();
    fetch(`/api/places/v1/tides?${at}`, { signal: withTimeout(controller.signal) })
      .then((r) => (r.ok ? (r.json() as Promise<TidesResponse>) : undefined))
      .then((d) => {
        setNow(Date.now());
        setTides(d?.tides);
      })
      .catch(() => {});
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [wanted, at]);

  const events = (tides?.events ?? [])
    .map((e) => ({ ...e, at: Date.parse(e.time) }))
    .filter((e) => e.at > now);
  if (!tides || events.length < 2) return null;
  const { station, distanceM, datum } = tides;
  const kind = (high: boolean) => t(high ? "tideHigh" : "tideLow");
  return (
    <details className="forecast">
      <summary>
        {events.slice(0, 2).map((e) => (
          <span key={e.time}>
            <Icon name={e.high ? "arrow-up" : "arrow-down"} size={14} /> {kind(e.high)}{" "}
            <strong>{formatTimeAt(e.at, timeZone)}</strong>
          </span>
        ))}
        {/* (below the times and the arrow that opens it) */}
        <span className="muted" style={{ order: 1, flexBasis: "100%" }}>
          {distanceM === undefined
            ? station
            : t("airStation", { station, distance: formatDistance(distanceM) })}
          {tides.adjusted ? ` · ${t("tidesAdjusted")}` : null} · {t("tidesNotForNavigation")}
        </span>
      </summary>
      <ol className="forecast-days" aria-label={t("tides")}>
        {events.map((e, i) => {
          const before = events[i - 1];
          return (
            <li key={e.time}>
              <span className="forecast-day">
                {before && sameDay([before.at, timeZone], [e.at, timeZone])
                  ? null
                  : new Intl.DateTimeFormat(locale, { weekday: "short", timeZone }).format(e.at)}
              </span>
              <Icon name={e.high ? "arrow-up" : "arrow-down"} size={14} />
              <span>
                {kind(e.high)} <strong>{formatTime(e.at, timeZone)}</strong>
              </span>
              <span className="muted">
                {e.heightM === undefined
                  ? null
                  : units === "miles"
                    ? footFmt.format(e.heightM / 0.3048)
                    : metreFmt.format(e.heightM)}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="muted">
        {t("tidesHeights", {
          datum: datum === "CD" ? t("tidesChartDatum") : datum === "LAT" ? t("tidesLowest") : datum,
        })}{" "}
        {tides.adjusted ? null : `${t("tidesOff")} `}
        {t("tidesWarning")}
      </p>
      <p className="muted">
        <LicensedText text={tides.source} />
      </p>
    </details>
  );
}
