import type { ParkingSite, ParkingTypical, WeeklyOccupancy } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { useEffect, useState } from "react";
import { locale, t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { fetchTypical, hourRange, nowVsUsual } from "./parking.ts";

const percentFmt = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
const pct = (n: number) => percentFmt.format(n / 100);
const count = new Intl.NumberFormat(locale).format;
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
  timeZone: "UTC",
});

/**
 * "Usually X % full" per hour, like popular times, but learnt from the operator's own live
 * counts (no visitor data), with the live count against the usual for this hour.
 */
export function UsualOccupancy({ site }: { site: ParkingSite }) {
  const [typical, setTypical] = useState<ParkingTypical>();
  const timeZone = useZoneAt()(site.lngLat);
  useEffect(() => {
    setTypical(undefined);
    const controller = new AbortController();
    fetchTypical(site.id, controller.signal)
      .then(setTypical)
      .catch(() => {});
    return () => controller.abort();
  }, [site.id]);

  if (typical?.id !== site.id) return null;
  const compare = nowVsUsual(site, typical, timeZone);
  return (
    <OccupancyChart
      typical={typical}
      live={compare?.now}
      verdict={compare?.verdict}
      percent
      timeZone={timeZone}
    />
  );
}

/**
 * A bar per hour, with the live value on the current one. `percent`: of all spaces taken.
 * Otherwise counts without a maximum, on one scale across all days.
 */
export function OccupancyChart({
  typical,
  live,
  verdict,
  percent = false,
  timeZone,
}: {
  typical: WeeklyOccupancy;
  live?: number;
  verdict?: "fuller" | "emptier" | "usual";
  percent?: boolean;
  /** The place's: the hours of `typical` are its local ones. */
  timeZone: string;
}) {
  const today = weekHour(Date.now(), timeZone);
  const [day, setDay] = useState(today.day);
  const range = hourRange(typical);
  if (!range) return null;
  const usual = typical.week[today.day]?.[today.hour];
  const compare = live !== undefined && usual != null ? { now: live, usual, verdict } : undefined;
  const format = percent ? pct : count;
  const scale = percent ? 100 : Math.max(1, live ?? 0, ...typical.week.flat().map((n) => n ?? 0));
  const height = (v: number) => `${Math.max((100 * v) / scale, 2)}%`;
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
        <h4>{t(percent ? "parkingUsual" : "venueUsual")}</h4>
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
        <p className={`usual-now ${compare.verdict ?? ""}`}>
          {compare.verdict &&
            t(
              compare.verdict === "fuller"
                ? "parkingFullerThanUsual"
                : compare.verdict === "emptier"
                  ? "parkingEmptierThanUsual"
                  : "parkingAsUsual",
            )}{" "}
          <span className="muted">
            {t("parkingNowUsual", { now: format(compare.now), usual: format(compare.usual) })}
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
                    pct: format(values[peak] ?? 0),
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
                      : percent
                        ? t("parkingUsualAt", { hour: hourName(h), pct: pct(v) })
                        : t("venueUsualAt", { hour: hourName(h), count: count(v) })
                  }
                >
                  {v === null || v === undefined ? null : (
                    <span className="usual-bar" style={{ height: height(v) }} />
                  )}
                  {current && compare ? (
                    <span className="usual-live" style={{ height: height(compare.now) }} />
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
