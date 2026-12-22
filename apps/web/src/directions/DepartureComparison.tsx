import { useEffect, useRef, useState } from "react";
import { formatDateTime, formatDuration, formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { reveal } from "../ui/layout.ts";
import { fetchDepartureDuration, type Route } from "./valhalla.ts";
import "./departureComparison.css";

type Departure = { at: number; seconds?: number | null };

function clock(date: Date, relativeTo: Date) {
  return date.toDateString() === relativeTo.toDateString()
    ? formatTime(date)
    : formatDateTime(date.toISOString());
}

/** Reuse the selected drive. Only expanding the comparison asks for the other three. */
export function DepartureComparison({ route }: { route: Route }) {
  const { waypoints, options } = useAppState();
  const [rows, setRows] = useState<Departure[]>([]);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function compare() {
    if (controller.current) return;
    controller.current = new AbortController();
    const { signal } = controller.current;
    const points = waypoints.flatMap((w) => (w ? [w.lngLat] : []));
    const start = route.departAt ?? Date.now();
    const later = [30, 60, 120].map((minutes) => ({ at: start + minutes * 60_000 }));
    setRows([{ at: start }, ...later]);
    for (const { at } of later) {
      const seconds = await fetchDepartureDuration(
        points,
        options,
        at,
        signal,
        route.nearbyStops,
      ).catch(() => null);
      if (signal.aborted) return;
      setRows((current) => current.map((row) => (row.at === at ? { at, seconds } : row)));
    }
  }

  return (
    <details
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
          const departure = new Date(at);
          return (
            <div key={at}>
              <dt>
                {clock(departure, new Date())}
                {seconds != null ? <> – {clock(new Date(at + seconds * 1000), departure)}</> : null}
              </dt>
              <dd>
                {seconds === undefined
                  ? t("loading")
                  : seconds === null
                    ? t("noDepartureEstimate")
                    : formatDuration(seconds)}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="hint">{t("departureEstimatesNote")}</p>
    </details>
  );
}
