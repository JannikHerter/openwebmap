import type { AskPlace } from "@openwebmap/shared/ask";
import { useEffect, useState } from "react";
import { formatDuration, formatTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useAppState } from "../state.tsx";
import type { TransitItinerary } from "../transit/motis.ts";
import { LegChips } from "../transit/TransitPanel.tsx";
import { toLocalInput } from "../transit/time.ts";
import { type DayPlan, openBetween, planDay } from "./dayOut.ts";

/** The way there and the last one back for the places taken, with the time in between. */
export function DayOut({
  from,
  stops,
  leave,
  back,
  withinMin,
}: {
  from: LngLat;
  stops: AskPlace[];
  leave: number;
  back?: string | undefined;
  withinMin?: number | undefined;
}) {
  const { options } = useAppState();
  const zoneAt = useZoneAt();
  const [plan, setPlan] = useState<DayPlan | "none" | "failed">();
  const [first, last] = [stops[0], stops.at(-1)];
  const key = JSON.stringify([
    from,
    first?.id,
    last?.id,
    leave,
    back,
    withinMin,
    first && hoursOf(first),
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the places and times; a changed route option asks nothing again
  useEffect(() => {
    if (!first || !last) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPlan(undefined);
    planDay(
      { from, to: [first.lon, first.lat], last: [last.lon, last.lat] },
      {
        ...{ leave, back, withinMin, timeZone: zoneAt(from) },
        open: { hours: hoursOf(first), timeZone: zoneAt([first.lon, first.lat]) },
      },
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

/** A walk of a minute has no signs of its own. */
const Way = ({ itinerary }: { itinerary: TransitItinerary }) =>
  itinerary.legs.every((l) => l.kind === "walk") ? (
    <span className="muted">{t("walk")}</span>
  ) : (
    <LegChips itinerary={itinerary} />
  );

/** (Hours our sources don't agree on are nobody's plan.) */
const hoursOf = (place: AskPlace) =>
  place.checks.find((c) => c.wish.type === "open" && c.verdict !== "unknown")?.detail?.hours;

function Day({
  plan: { there, home, tooLong },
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
  const hours = hoursOf(first);
  const clock = (ms: number) => toLocalInput(ms, zone).slice(11);
  const open = openBetween(hours, clock(there.end), home ? clock(home.start) : "24:00");
  return (
    <ul className="ask-day-parts">
      <li>
        <strong>{t("outingApproach")}</strong> {atHome(there.start)}–{at(first)(there.end)}{" "}
        <Way itinerary={there} />
        {tooLong ? (
          <div className="status error">
            {t("askDayTooLong", { time: formatDuration((there.end - there.start) / 1000) })}
          </div>
        ) : null}
      </li>
      <li>
        {hours ? (
          <span className={open === false ? "status error" : "muted"}>
            {t(open === false ? "askDayClosed" : "askDayOpen", { hours })}
          </span>
        ) : home ? (
          t("askDayStay", { time: formatDuration((home.start - there.end) / 1000) })
        ) : null}
      </li>
      <li>
        <strong>{t(home ? "askDayHome" : "outingReturn")}</strong>{" "}
        {home ? (
          <>
            {at(last)(home.start)}–{atHome(home.end)} <Way itinerary={home} />
          </>
        ) : (
          <span className="status error">{t("outingNoReturn")}</span>
        )}
      </li>
    </ul>
  );
}
