import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatDateTime, formatDuration, formatTime, isElsewhere, sameDay } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { reveal } from "../ui/layout.ts";
import { fetchDepartureDuration, type Route, RoutingError } from "./valhalla.ts";
import { staysS } from "./visits.ts";
import "./departureComparison.css";

type Departure = { at: number; seconds?: number | null | "failed" };

type Clock = [at: number, timeZone?: string];

function clock(time: Clock, relativeTo: Clock) {
  const [at, timeZone] = time;
  return sameDay(time, relativeTo)
    ? formatTime(at, timeZone)
    : formatDateTime(at, undefined, timeZone);
}

function duration(seconds: Departure["seconds"]) {
  if (seconds === undefined) return t("loading");
  if (seconds === null) return t("noDepartureEstimate");
  if (seconds === "failed") return t("stateFailed");
  return formatDuration(seconds);
}

/** Reuse the selected drive. Only expanding the comparison asks for the other three. */
export function DepartureComparison({
  route,
  start,
  end,
}: {
  route: Route;
  start: Clock;
  end: Clock;
}) {
  const { waypoints, options } = useAppState();
  const [rows, setRows] = useState<Departure[]>([]);
  const details = useRef<HTMLDetailsElement>(null);
  const controller = useRef<AbortController | null>(null);
  const waitsS = staysS(waypoints.map((w) => w?.visit));
  const stayS = waitsS.reduce((sum, s) => sum + s, 0);
  useEffect(() => () => controller.current?.abort(), []);

  // Later estimates belong to the exact departures we asked for. Once the first is due,
  // close the comparison. Opening it again asks for a fresh set, never the clock itself.
  const expired = rows[1] !== undefined && start[0] >= rows[1].at;
  useLayoutEffect(() => {
    if (!expired) return;
    controller.current?.abort();
    controller.current = null;
    setRows([]);
    if (details.current) details.current.open = false;
  }, [expired]);

  const failed = rows.filter((row) => row.seconds === "failed");
  const canRetry = failed.length > 0 && !rows.some((row, i) => i > 0 && row.seconds === undefined);

  async function compare() {
    if (controller.current || (rows.length && !canRetry)) return;
    controller.current = new AbortController();
    const { signal } = controller.current;
    const points = waypoints.flatMap((w) => (w ? [w.lngLat] : []));
    // Retry at the original times, keeping both answers and confirmed gaps.
    let later = failed;
    if (rows.length) {
      setRows(rows.map((row) => (row.seconds === "failed" ? { at: row.at } : row)));
    } else {
      later = [30, 60, 120].map((minutes) => ({ at: start[0] + minutes * 60_000 }));
      setRows([{ at: start[0] }, ...later]);
    }
    for (const { at } of later) {
      const seconds = await fetchDepartureDuration(
        points,
        options,
        at,
        signal,
        route.nearbyStops,
        waitsS,
      ).catch((err: unknown) =>
        err instanceof RoutingError && (err.noRoute || err.tooFar) ? null : ("failed" as const),
      );
      if (signal.aborted) return;
      setRows((current) => current.map((row) => (row.at === at ? { at, seconds } : row)));
    }
    controller.current = null;
  }

  return (
    <details
      ref={details}
      className="departure-comparison"
      onToggle={(event) => {
        const panel = event.currentTarget;
        if (!panel.open) return;
        void compare();
        requestAnimationFrame(() => reveal(panel));
      }}
    >
      <summary className="fact">
        <Icon name="clock" size={16} />
        {t("compareDepartures")}
      </summary>
      <dl aria-live="polite">
        {rows.map(({ at, seconds: estimate }, index) => {
          // A different alternative can share the same departure and later estimates.
          const seconds = index === 0 ? route.timeS : estimate;
          const departure: Clock = index === 0 ? start : [at, start[1]];
          const shown = [departure];
          if (typeof seconds === "number") {
            shown.push(index === 0 ? end : [at + (seconds + stayS) * 1000, end[1]]);
          }
          const time = shown.map((c, i) => clock(c, i ? departure : [Date.now()])).join(" – ");
          const elsewhere = shown.some(([ms, zone]) => zone && isElsewhere(ms, zone));
          return (
            <div key={at}>
              <dt>{elsewhere ? t("localTime", { time }) : time}</dt>
              <dd>{duration(seconds)}</dd>
            </div>
          );
        })}
      </dl>
      {canRetry ? (
        <button type="button" className="link-button" onClick={compare}>
          {t("tryAgain")}
        </button>
      ) : null}
      <p className="hint">{t("departureEstimatesNote")}</p>
    </details>
  );
}
