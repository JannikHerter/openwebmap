import { useEffect, useRef, useState } from "react";
import { formatDate, formatTime, sameDay } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useCountryAt } from "../lib/region.ts";
import { useZoneAt } from "../lib/zone.ts";
import { namesOnePlace } from "../place/saved.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import {
  type BoardAnswer,
  type BoardFilter,
  type BoardLine,
  boardRows,
  FIRST_ROWS,
  fetchBoard,
  fetchTripStops,
  isLine,
  kindsOf,
  nextLimit,
  rowsToAsk,
  withLines,
} from "./board.ts";
import type { Departure } from "./motis.ts";
import { GeneralNotices, NoticeLine, Notices } from "./Notices.tsx";
import { TransitAttribution } from "./TransitAttribution.tsx";
import { LineChip, LocalTimesNote, trackLabel } from "./TransitLabels.tsx";
import { fromLocalInput, roundedNow, toLocalInput } from "./time.ts";
import "./tripStops.css";

const REFRESH_MS = 60_000;

/** "in 4 min" for the next few minutes, else the clock time. */
function when(d: Departure, now: number, timeZone: string): string {
  const min = Math.round((d.expected - now) / 60_000);
  if (min < -1 || min >= 10) return formatTime(d.expected, timeZone);
  return min <= 0 ? t("nowLabel") : t("inMinutes", { min });
}

const KIND_LABEL = {
  train: "ptRail",
  subway: "ptSubway",
  tram: "ptTram",
  bus: "ptBus",
  ferry: "ptFerry",
  cable: "ptCable",
  plane: "ptPlane",
} as const;

/**
 * What leaves or arrives next at a stop/station (place card), refreshed every minute. Give it the
 * stop as key.
 */
export function Departures({ place }: { place: Place }) {
  const { lngLat, name: cardName } = place;
  const [arrivals, setArrivals] = useState(false);
  const [{ time, kind, line }, setFilter] = useState<BoardFilter>({});
  const [limit, setLimit] = useState(FIRST_ROWS);
  /** By what was asked for: while an answer is on its way (or fails), an earlier one is there. */
  const [answers, setAnswers] = useState<Record<string, BoardAnswer>>({});
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [lines, setLines] = useState<BoardLine[]>([]);
  const [selected, setSelected] = useState<Departure>();
  const [now, setNow] = useState(Date.now());
  const timeZone = useZoneAt()(lngLat);

  const asked = rowsToAsk(limit, { line });
  const askedKind = line?.vehicle ?? kind;
  const board = `${arrivals}|${time}|`;
  const key = `${board}${askedKind ?? ""}`;
  const wider = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for what is asked for, `attempt` asks again
  useEffect(() => {
    let controller: AbortController | undefined;
    const load = async () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const query = { arrivals, time, kind: askedKind, n: asked, wider: wider.current };
      setLoading(true);
      const answer = await fetchBoard(place, query, signal).catch(() => null);
      if (signal.aborted) return;
      setNow(Date.now());
      setLoading(false);
      setFailed(answer ? undefined : key);
      if (answer) {
        wider.current ||= answer.wider;
        setAnswers((all) => ({ ...all, [key]: answer }));
        setLines((known) => withLines(known, answer.rows));
      }
    };
    // Drop past departures on return, even while the answer is on its way.
    // A short switch between tabs keeps the next refresh at the same time.
    let due = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const at = Date.now();
      setNow(at);
      if (at >= due) {
        due = at + REFRESH_MS;
        void load();
      }
      timer = setTimeout(refresh, due - at);
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearTimeout(timer);
      controller?.abort();
    };
  }, [key, asked, attempt]);

  const answer = answers[key];
  // of all kinds, until the one with more of this kind is there
  const loaded = (answer ?? answers[board])?.rows ?? [];
  const rows = boardRows(loaded, { time, kind, line }, now);
  // Only wait for replacements if the old board had trains matching this filter.
  const expired =
    loading && !rows.length && boardRows(loaded, { kind, line }, -Infinity).length > 0;
  const shown = rows.slice(0, limit);
  const more = answer && nextLimit(limit, rows.length, answer.rows.length, answer.asked);

  const choose = (filter: BoardFilter) => {
    setFilter(filter);
    setLimit(FIRST_ROWS);
  };

  // a board of a station and its tram stop: where each one leaves from; and a board of a stop
  // nearby (all the card's own stop had none): which one that is
  const names = [...new Set(loaded.map((x) => x.stopName).filter((n) => n !== ""))];
  const mixed =
    names.length > 1 || names.some((n) => cardName !== "" && !namesOnePlace(cardName, n));

  const kinds = kindsOf(lines);
  const choices = lines.filter((l) => !kind || l.vehicle === kind);
  const counts = new Map<string, number>();
  for (const { service } of choices) counts.set(service, (counts.get(service) ?? 0) + 1);
  const title = t(arrivals ? "arrivals" : "departures");
  const retry = (
    <button
      type="button"
      className="link-button"
      onClick={() => {
        setFailed(undefined);
        setAttempt(attempt + 1);
      }}
    >
      {t("tryAgain")}
    </button>
  );

  const ended = answer?.noTimetable;
  const noTimetable = ended ? (
    <p className="fact info" role="status">
      <Icon name="info" size={16} />
      <span>
        {t(ended.partly ? "noTimetableSome" : "noTimetableStop", {
          date: formatDate(Date.parse(ended.from), "UTC"),
        })}
      </span>
    </p>
  ) : null;

  return (
    <section className="departures" aria-label={title}>
      <h3 className="visually-hidden">{title}</h3>
      <div className="route-toolbar">
        {[false, true].map((isArrivals) => (
          <button
            type="button"
            key={String(isArrivals)}
            className={chip(arrivals === isArrivals)}
            aria-pressed={arrivals === isArrivals}
            onClick={() => {
              setArrivals(isArrivals);
              setLimit(FIRST_ROWS);
            }}
          >
            {t(isArrivals ? "arrivals" : "departures")}
          </button>
        ))}
        <button
          type="button"
          className={chip(time !== undefined)}
          aria-pressed={time !== undefined}
          onClick={() =>
            choose({ kind, line, time: time === undefined ? roundedNow() : undefined })
          }
        >
          <Icon name="clock" size={16} />
          {t("chooseTime")}
        </button>
        {time !== undefined ? (
          <input
            type="datetime-local"
            aria-label={t("transitDateTime")}
            value={toLocalInput(time, timeZone)}
            onChange={(e) => {
              const chosen = fromLocalInput(e.target.value, timeZone);
              if (chosen !== undefined) choose({ kind, line, time: chosen });
            }}
          />
        ) : null}
        {kinds.length > 1
          ? kinds.map((k) => (
              <button
                type="button"
                key={k}
                className={chip(kind === k)}
                aria-pressed={kind === k}
                onClick={() => choose({ time, kind: kind === k ? undefined : k })}
              >
                <Icon name={k} size={16} />
                {t(KIND_LABEL[k])}
              </button>
            ))
          : null}
        {choices.length > 1 ? (
          <select
            aria-label={t("boardLine")}
            value={line ? choices.findIndex((l) => isLine(l, line)) : ""}
            onChange={(e) => choose({ time, kind, line: choices[Number(e.target.value || -1)] })}
          >
            <option value="">{t("allLines")}</option>
            {choices.map((l, i) => (
              <option key={`${l.vehicle}|${l.service}`} value={i}>
                {counts.get(l.service) === 1
                  ? l.service
                  : `${t(KIND_LABEL[l.vehicle])} ${l.service}`}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      {shown.length ? (
        <>
          {noTimetable}
          {failed === key ? (
            <p role="status" className="delay">
              {t("boardStale")} {retry}
            </p>
          ) : null}
          <LocalTimesNote times={shown.map((d) => [d.expected, timeZone])} />
          <GeneralNotices notices={shown.flatMap((d) => d.notices)} at={lngLat} />
          <ul className="departure-list">
            {shown.map((d, i) => {
              const late = d.delayMin !== undefined && d.delayMin >= 2;
              const place = d.arrival ? t("fromPlace", { place: d.origin }) : d.headsign;
              const day = sameDay([shown[i - 1]?.expected ?? now, timeZone], [d.expected, timeZone])
                ? null
                : formatDate(d.expected, timeZone);
              return (
                <li key={d.id} className={d.cancelled ? "cancelled" : undefined}>
                  {day ? <h4>{day}</h4> : null}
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
                      {place}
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
          {more ? (
            <button type="button" className="link-button" onClick={() => setLimit(more)}>
              {t("showMore")}
            </button>
          ) : null}
          <TransitAttribution />
        </>
      ) : failed === key ? (
        <p role="status" className="status muted">
          {t(arrivals ? "arrivalsError" : "departuresError")} {retry}
        </p>
      ) : noTimetable && !expired ? (
        noTimetable
      ) : (
        <p role="status" className="status muted">
          {t(
            !answer || answer.asked < asked || expired
              ? "searching"
              : arrivals
                ? "noArrivals"
                : "noDepartures",
          )}
        </p>
      )}
      {selected ? (
        <TripStops departure={selected} at={lngLat} onClose={() => setSelected(undefined)} />
      ) : null}
    </section>
  );
}

const chip = (active: boolean) => (active ? "chip-button active" : "chip-button");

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
  // A timetable can stop at the first station across the border. The headsign
  // alone can't tell us whether this particular list is complete.
  const train = departure.vehicle === "train";
  const countryAt = useCountryAt(train);
  const internationalTrain =
    train &&
    trip &&
    countryAt &&
    new Set(trip.calls.map((call) => countryAt(call.lngLat)).filter(Boolean)).size > 1;
  // of an arrival the stops before this one are what is left of the trip
  const [earlier, setEarlier] = useState(departure.arrival);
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
          {departure.arrival
            ? t("fromPlace", { place: departure.origin })
            : departure.headsign || departure.line}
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
                    {boarding ? (
                      <div className="small">
                        {t(departure.arrival ? "arrivalStop" : "boardingStop")}
                      </div>
                    ) : null}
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
            {internationalTrain ? <p className="small">{t("internationalTrainStops")}</p> : null}
            <TransitAttribution />
          </>
        ) : failed ? null : (
          <p role="status">{t("loading")}</p>
        )}
      </div>
    </dialog>
  );
}
