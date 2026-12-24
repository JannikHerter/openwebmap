import type { AskPlace } from "@openwebmap/shared/ask";
import { useEffect, useState } from "react";
import { formatDuration, formatTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useAppState } from "../state.tsx";
import { LegChips } from "../transit/TransitPanel.tsx";
import { toLocalInput } from "../transit/time.ts";
import { type DayPlan, openBetween, planDay } from "./dayOut.ts";

/** The way there and the last one back for the places taken, with the time in between. */
export function DayOut({
  from,
  stops,
  leave,
  back,
}: {
  from: LngLat;
  stops: AskPlace[];
  leave: number;
  back?: string | undefined;
}) {
  const { options } = useAppState();
  const zoneAt = useZoneAt();
  const [plan, setPlan] = useState<DayPlan | "none" | "failed">();
  const [first, last] = [stops[0], stops.at(-1)];
  const key = JSON.stringify([from, first?.id, last?.id, leave, back]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the places and times; a changed route option asks nothing again
  useEffect(() => {
    if (!first || !last) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPlan(undefined);
    planDay(
      { from, to: [first.lon, first.lat], last: [last.lon, last.lat] },
      { leave, back, timeZone: zoneAt(from) },
      options,
      signal,
    )
      .then((plan) => !signal.aborted && setPlan(plan ?? "none"))
      .catch(() => !signal.aborted && setPlan("failed"));
    return () => controller.abort();
  }, [key]);
  if (!first || !last) return null;
  const at =
    ({ lon, lat }: AskPlace) =>
    (ms: number) =>
      formatTimeAt(ms, zoneAt([lon, lat]));
  const atHome = (ms: number) => formatTimeAt(ms, zoneAt(from));
  return (
    <section className="ask-day" aria-label={t("askDayOut")}>
      <h3>{t("askDayOut")}</h3>
      {typeof plan === "object" ? (
        <Day
          plan={plan}
          first={first}
          at={at}
          atHome={atHome}
          last={last}
          zone={zoneAt([first.lon, first.lat])}
        />
      ) : (
        <p className="muted" role="status">
          {t(plan === "none" ? "askDayNoWay" : plan === "failed" ? "askError" : "askLooking")}
        </p>
      )}
    </section>
  );
}

function Day({
  plan: { there, home },
  first,
  last,
  at,
  atHome,
  zone,
}: {
  plan: DayPlan;
  first: AskPlace;
  last: AskPlace;
  at: (place: AskPlace) => (ms: number) => string;
  atHome: (ms: number) => string;
  zone: string;
}) {
  const hours = first.checks.find((c) => c.wish.type === "open")?.detail?.hours;
  const clock = (ms: number) => toLocalInput(ms, zone).slice(11);
  const open = openBetween(hours, clock(there.end), home ? clock(home.start) : "24:00");
  return (
    <ul className="ask-day-parts">
      <li>
        <strong>{t("outingApproach")}</strong> {atHome(there.start)}–{at(first)(there.end)}{" "}
        <LegChips itinerary={there} />
      </li>
      <li>
        {home ? t("askDayStay", { time: formatDuration((home.start - there.end) / 1000) }) : null}
        {hours ? (
          <span className={open === false ? "status error" : "muted"}>
            {" "}
            {t(open === false ? "askDayClosed" : "askDayOpen", { hours })}
          </span>
        ) : null}
      </li>
      <li>
        <strong>{t("outingReturn")}</strong>{" "}
        {home ? (
          <>
            {at(last)(home.start)}–{atHome(home.end)} <LegChips itinerary={home} />
          </>
        ) : (
          t("outingNoReturn")
        )}
      </li>
    </ul>
  );
}
