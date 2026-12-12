import { useEffect, useState } from "react";
import { formatTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { namesOnePlace } from "../place/saved.ts";
import { type Departure, fetchDepartures } from "./motis.ts";
import { LineChip, TransitAttribution, trackLabel } from "./TransitPanel.tsx";

const REFRESH_MS = 60_000;

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; departures: Departure[] };

/** "in 4 min" for the next few minutes, else the clock time. */
function when(d: Departure, now: number): string {
  const min = Math.round((d.expected - now) / 60_000);
  if (min <= 0) return t("nowLabel");
  if (min < 10) return t("inMinutes", { min });
  return formatTime(new Date(d.expected));
}

/** Next departures at a stop/station (place card), refreshed every minute. */
export function Departures({ lngLat, cardName = "" }: { lngLat: LngLat; cardName?: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [now, setNow] = useState(Date.now());
  const key = lngLat.join(",");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for lngLat
  useEffect(() => {
    setState({ status: "loading" });
    let controller = new AbortController();
    const load = () => {
      controller.abort();
      controller = new AbortController();
      fetchDepartures(lngLat, controller.signal)
        .then((r) => {
          setNow(Date.now());
          setState({ status: "ready", departures: r.departures });
        })
        .catch((err: unknown) => {
          if ((err as Error).name !== "AbortError") setState({ status: "error" });
        });
    };
    load();
    const timer = setInterval(() => !document.hidden && load(), REFRESH_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [key]);

  // a board of a station and its tram stop: where each one leaves from; and a board of a stop
  // nearby (all the card's own stop had none): which one that is
  const names =
    state.status === "ready"
      ? [...new Set(state.departures.map((x) => x.stopName).filter((n): n is string => !!n))]
      : [];
  const mixed =
    names.length > 1 || names.some((n) => cardName !== "" && !namesOnePlace(cardName, n));

  return (
    <section className="departures" aria-label={t("departures")}>
      <h3>{t("departures")}</h3>
      {state.status === "loading" ? <p className="status">{t("searching")}</p> : null}
      {state.status === "error" ? <p className="status muted">{t("departuresError")}</p> : null}
      {state.status === "ready" && !state.departures.length ? (
        <p className="status muted">{t("noDepartures")}</p>
      ) : null}
      {state.status === "ready" && state.departures.length ? (
        <>
          <ul className="departure-list">
            {state.departures.map((d) => {
              const late = d.delayMin !== undefined && d.delayMin >= 2;
              return (
                <li key={d.id} className={d.cancelled ? "cancelled" : undefined}>
                  <span
                    className={`departure-time${d.realTime ? (late ? " late" : " on-time") : ""}`}
                  >
                    {when(d, now)}
                    {late ? (
                      <span className="scheduled muted">{formatTime(new Date(d.scheduled))}</span>
                    ) : null}
                  </span>
                  <LineChip
                    leg={{
                      vehicle: d.vehicle,
                      line: d.line,
                      color: d.color,
                      textColor: d.textColor,
                    }}
                  />
                  {/* "S Lichterfelde Süd…" in Arabic too: cut at the name's end, not its start */}
                  <span className="departure-headsign" dir="auto">
                    {d.headsign}
                    {mixed && d.stopName ? <span className="muted"> · {d.stopName}</span> : null}
                    {d.cancelled ? <span className="delay"> · {t("cancelled")}</span> : null}
                  </span>
                  {d.track ? (
                    <span className={`track${d.trackChanged ? " changed" : ""}`}>
                      {trackLabel(d.track, d.vehicle)}
                    </span>
                  ) : (
                    <span />
                  )}
                </li>
              );
            })}
          </ul>
          <TransitAttribution />
        </>
      ) : null}
    </section>
  );
}
