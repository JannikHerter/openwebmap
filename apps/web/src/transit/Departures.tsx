import { useEffect, useRef, useState } from "react";
import { formatTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { namesOnePlace } from "../place/saved.ts";
import { Icon } from "../ui/Icon.tsx";
import { type Departure, fetchDepartures, fetchTripStops } from "./motis.ts";
import { GeneralNotices, NoticeLine, Notices } from "./Notices.tsx";
import { LineChip, LocalTimesNote, TransitAttribution, trackLabel } from "./TransitPanel.tsx";
import "./tripStops.css";

const REFRESH_MS = 60_000;

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; departures: Departure[] };

/** "in 4 min" for the next few minutes, else the clock time. */
function when(d: Departure, now: number, timeZone: string): string {
  const min = Math.round((d.expected - now) / 60_000);
  if (min <= 0) return t("nowLabel");
  if (min < 10) return t("inMinutes", { min });
  return formatTime(d.expected, timeZone);
}

/** Next departures at a stop/station (place card), refreshed every minute. */
export function Departures({ lngLat, cardName = "" }: { lngLat: LngLat; cardName?: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [selected, setSelected] = useState<Departure>();
  const [now, setNow] = useState(Date.now());
  const key = lngLat.join(",");
  const timeZone = useZoneAt()(lngLat);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for lngLat
  useEffect(() => {
    setSelected(undefined);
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
          <LocalTimesNote times={state.departures.map((d) => [d.expected, timeZone])} />
          <GeneralNotices notices={state.departures.flatMap((d) => d.notices)} at={lngLat} />
          <ul className="departure-list">
            {state.departures.map((d) => {
              const late = d.delayMin !== undefined && d.delayMin >= 2;
              return (
                <li key={d.id} className={d.cancelled ? "cancelled" : undefined}>
                  <button type="button" aria-haspopup="dialog" onClick={() => setSelected(d)}>
                    <span
                      className={`departure-time${d.realTime ? (late ? " late" : " on-time") : ""}`}
                    >
                      {when(d, now, timeZone)}
                      {late ? (
                        <span className="scheduled muted">{formatTime(d.scheduled, timeZone)}</span>
                      ) : null}
                    </span>
                    <LineChip leg={d} />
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
                    <Icon name="chevron-right" size={16} />
                    <NoticeLine notices={d.notices} />
                  </button>
                </li>
              );
            })}
          </ul>
          <TransitAttribution />
        </>
      ) : null}
      {selected ? (
        <TripStops departure={selected} at={lngLat} onClose={() => setSelected(undefined)} />
      ) : null}
    </section>
  );
}

type Trip = NonNullable<Awaited<ReturnType<typeof fetchTripStops>>>;

function TripStops({
  departure,
  at,
  onClose,
}: {
  departure: Departure;
  at: LngLat;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [trip, setTrip] = useState<Trip>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const zoneAt = useZoneAt();
  const [earlier, setEarlier] = useState(false);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);

  // Keep the selected run even after it leaves the board. Refresh on return to the tab.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Try again restarts the request immediately.
  useEffect(() => {
    let controller: AbortController | undefined;
    const load = async () => {
      controller?.abort();
      if (document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      const latest = await fetchTripStops(departure, signal).catch(() => null);
      if (signal.aborted) return;
      if (latest) setTrip(latest);
      setFailed(!latest);
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [departure, attempt]);

  return (
    <dialog
      ref={ref}
      className="journey-dialog trip-stops"
      aria-labelledby="trip-title"
      onClose={onClose}
    >
      <header>
        <LineChip leg={departure} />
        <h2 id="trip-title" dir="auto">
          {departure.headsign || departure.line}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("close")}
          onClick={() => ref.current?.close()}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="trip-stops-body">
        <Notices notices={departure.notices} at={at} />
        {failed ? (
          <p role="status" className="delay">
            {trip ? t("tripStopsStale") : t("tripStopsUnavailable")}{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setFailed(false);
                setAttempt(attempt + 1);
              }}
            >
              {t("tryAgain")}
            </button>
          </p>
        ) : null}
        {trip ? (
          <>
            <LocalTimesNote
              times={trip.calls.flatMap((call) =>
                call.time === undefined ? [] : [[call.time, zoneAt(call.lngLat)]],
              )}
            />
            {trip.boarding > 0 ? (
              <button
                type="button"
                className="link-button"
                aria-expanded={earlier}
                onClick={() => setEarlier(!earlier)}
              >
                {t(earlier ? "hidePreviousStops" : "showPreviousStops")}
              </button>
            ) : null}
            <ol>
              {trip.calls.map((call, i) => {
                if (!earlier && i < trip.boarding) return null;
                const boarding = i === trip.boarding;
                const timeZone = zoneAt(call.lngLat);
                return (
                  <li
                    key={`${call.stopId}|${call.departure.scheduled ?? call.arrival.scheduled}`}
                    className={boarding ? "boarding" : undefined}
                  >
                    {boarding ? <div className="small">{t("boardingStop")}</div> : null}
                    <strong>
                      <bdi>{call.name}</bdi>
                    </strong>
                    {call.cancelled ? (
                      <span className="delay"> · {t("cancelled")}</span>
                    ) : call.track ? (
                      <span className={call.trackChanged ? "track changed" : "track"}>
                        {trackLabel(call.track, departure.vehicle)}
                      </span>
                    ) : null}
                    {(["actual", "estimated", "scheduled"] as const).map((kind) => {
                      if (call.cancelled && kind !== "scheduled") return null;
                      const arr = call.arrival[kind];
                      const dep = call.departure[kind];
                      if (arr === undefined && dep === undefined) return null;
                      return (
                        <div key={kind} className="small">
                          {t(kind)}
                          {arr !== undefined ? (
                            <> · {t("tripArrival", { time: formatTime(arr, timeZone) })}</>
                          ) : null}
                          {dep !== undefined ? (
                            <> · {t("tripDeparture", { time: formatTime(dep, timeZone) })}</>
                          ) : null}
                        </div>
                      );
                    })}
                  </li>
                );
              })}
            </ol>
            <TransitAttribution />
          </>
        ) : failed ? null : (
          <p role="status">{t("loading")}</p>
        )}
      </div>
    </dialog>
  );
}
