import type { ParkingSite, ParkingTypical } from "@openwebmap/shared";
import { REGION_TIME_ZONE, weekHour } from "@openwebmap/shared/week";
import { useEffect, useState } from "react";
import { locale, t } from "../lib/i18n.ts";
import { fetchTypical, hourRange, nowVsUsual } from "./parking.ts";

const percentFmt = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
const pct = (n: number) => percentFmt.format(n / 100);
// 2026-11-30 was a Monday: day names from Monday on, in the app's language
const dayNames = Array.from({ length: 7 }, (_, d) =>
  new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    Date.UTC(2026, 10, 30 + d),
  ),
);
const hourFmt = new Intl.DateTimeFormat(locale, { hour: "numeric", timeZone: "UTC" });
const hourName = (h: number) => hourFmt.format(Date.UTC(2026, 0, 1, h));
const sinceFmt = new Intl.DateTimeFormat(locale, {
  day: "numeric",
  month: "short",
  timeZone: REGION_TIME_ZONE,
});

/**
 * "Usually X % full" per hour, like popular times, but learnt from the operator's own live
 * counts (no visitor data), with the live count against the usual for this hour.
 */
export function UsualOccupancy({ site }: { site: ParkingSite }) {
  const [typical, setTypical] = useState<ParkingTypical>();
  const today = weekHour(Date.now());
  const [day, setDay] = useState(today.day);
  useEffect(() => {
    setTypical(undefined);
    const controller = new AbortController();
    fetchTypical(site.id, controller.signal)
      .then(setTypical)
      .catch(() => {});
    return () => controller.abort();
  }, [site.id]);

  const range = typical ? hourRange(typical) : undefined;
  if (!typical || !range) return null;
  const compare = nowVsUsual(site, typical);
  const hours = Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i);
  const values = typical.week[day] ?? [];
  const isToday = day === today.day;
  const known = hours.filter((h) => values[h] !== null && values[h] !== undefined);
  const peak = known.reduce<number | undefined>(
    (best, h) => (best === undefined || (values[h] ?? 0) > (values[best] ?? 0) ? h : best),
    undefined,
  );
  const since = sinceFmt.format(Date.parse(`${typical.since}T12:00:00Z`));

  return (
    <div className="usual-occupancy">
      <div className="usual-head">
        <h4>{t("parkingUsual")}</h4>
        <label>
          <span className="visually-hidden">{t("parkingUsualDay")}</span>
          <select value={day} onChange={(e) => setDay(Number(e.target.value))}>
            {dayNames.map((name, d) => (
              <option key={name} value={d}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {compare && isToday ? (
        <p className={`usual-now ${compare.verdict}`}>
          {t(
            compare.verdict === "fuller"
              ? "parkingFullerThanUsual"
              : compare.verdict === "emptier"
                ? "parkingEmptierThanUsual"
                : "parkingAsUsual",
          )}{" "}
          <span className="muted">
            {t("parkingNowUsual", { now: pct(compare.now), usual: pct(compare.usual) })}
          </span>
        </p>
      ) : null}
      {known.length ? (
        <>
          <div
            className="usual-bars"
            role="img"
            aria-label={
              peak !== undefined
                ? t("parkingUsualPeak", {
                    day: dayNames[day] ?? "",
                    hour: hourName(peak),
                    pct: pct(values[peak] ?? 0),
                  })
                : ""
            }
          >
            {hours.map((h) => {
              const v = values[h];
              const current = isToday && h === today.hour;
              return (
                <div
                  key={h}
                  className={`usual-col${current ? " current" : ""}`}
                  title={
                    v === null || v === undefined
                      ? undefined
                      : t("parkingUsualAt", { hour: hourName(h), pct: pct(v) })
                  }
                >
                  {v === null || v === undefined ? null : (
                    <span className="usual-bar" style={{ height: `${Math.max(v, 2)}%` }} />
                  )}
                  {current && compare ? (
                    <span
                      className="usual-live"
                      style={{ height: `${Math.max(compare.now, 2)}%` }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="usual-axis" aria-hidden="true">
            {hours.map((h) => (
              <span key={h}>{h % 6 === 0 ? hourName(h) : ""}</span>
            ))}
          </div>
          {compare && isToday ? (
            <ul className="breakdown-legend" aria-hidden="true">
              <li>
                <span className="swatch usual-swatch" /> {t("parkingUsualLegend")}
              </li>
              <li>
                <span className="swatch series-2" /> {t("parkingNowLegend")}
              </li>
            </ul>
          ) : null}
        </>
      ) : (
        <p className="muted small">{t("parkingUsualNoData")}</p>
      )}
      <p className="muted small">{t("parkingUsualSource", { since })}</p>
    </div>
  );
}
