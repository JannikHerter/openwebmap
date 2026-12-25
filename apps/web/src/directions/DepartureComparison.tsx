import { useEffect, useRef, useState } from "react";
import { formatDateTime, formatDuration, formatTime, isElsewhere, sameDay } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { reveal } from "../ui/layout.ts";
import { fetchDepartureDuration, type Route } from "./valhalla.ts";
import "./departureComparison.css";

type Departure = { at: number; seconds?: number | null };

type Clock = [at: number, timeZone?: string];

function clock(time: Clock, relativeTo: Clock) {
  const [at, timeZone] = time;
  return sameDay(time, relativeTo)
    ? formatTime(at, timeZone)
    : formatDateTime(at, undefined, timeZone);
}

/** Reuse the selected drive. Only expanding the comparison asks for the other three. */
export function DepartureComparison({ route }: { route: Route }) {
  const { waypoints, options } = useAppState();
  const [rows, setRows] = useState<Departure[]>([]);
  const controller = useRef<AbortController | null>(null);
  const zoneAt = useZoneAt();
  const staysS = waypoints.map((w, i) =>
    i > 0 && i < waypoints.length - 1 ? (w?.visit?.stayMin ?? 0) * 60 : 0,
  );
  const stayS = staysS.reduce((sum, s) => sum + s, 0);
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
        staysS,
      ).catch(() => null);
      if (signal.aborted) return;
      setRows((current) => current.map((row) => (row.at === at ? { at, seconds } : row)));
    }
  }

  // each on the clock of its place: the arrival can be in another zone
  const start = waypoints[0]?.lngLat;
  const end = waypoints.at(-1)?.lngLat;
  const startZone = start && zoneAt(start);
  const endZone = end && zoneAt(end);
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
          const departure: Clock = [at, startZone];
          const arrival: Clock = [at + ((seconds ?? 0) + stayS) * 1000, endZone];
          const shown = seconds != null ? [departure, arrival] : [departure];
          const time = shown.map((c, i) => clock(c, i ? departure : [Date.now()])).join(" – ");
          const elsewhere = shown.some(([ms, zone]) => zone && isElsewhere(ms, zone));
          return (
            <div key={at}>
              <dt>{elsewhere ? t("localTime", { time }) : time}</dt>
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
