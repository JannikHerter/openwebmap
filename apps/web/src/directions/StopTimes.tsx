import { useEffect, useId, useRef, useState } from "react";
import {
  formatDateTime,
  formatDateTimeAt,
  formatDuration,
  formatTime,
  formatTimeAt,
  isElsewhere,
  sameDay,
} from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { evaluateOpenStates, type OpenState, placeNow } from "../place/openingHours.ts";
import type { Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { fromLocalInput, toLocalInput } from "../transit/time.ts";
import { Icon } from "../ui/Icon.tsx";
import { MAX_STAY_MIN, type StopTime, type Visit } from "./visits.ts";
import "./stopTimes.css";

const STAYS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720, MAX_STAY_MIN];

/** "10:25" on the stop's clock, with the day when it isn't the trip's (`day`: a time on it). */
const clock = (at: number, zone: string, day: number) =>
  sameDay([at, zone], [day, zone]) ? formatTimeAt(at, zone) : formatDateTimeAt(at, zone);

/** Whether the places are open when the trip gets there: only those with published hours. */
function useOpenOnArrival(waypoints: Array<Place | null>, times: StopTime[] | undefined) {
  const visits = (times ?? []).flatMap(({ arrive }, i) => {
    const place = waypoints[i];
    const value = i > 0 && place?.tags?.opening_hours;
    if (!value) return [];
    const { lngLat, country, state } = place;
    const at = Math.floor(arrive / 60_000) * 60_000;
    return [
      { i, at, value, lngLat, region: { ...(country && { country }), ...(state && { state }) } },
    ];
  });
  const key = JSON.stringify(visits);
  const [open, setOpen] = useState<{ key: string; states: Map<number, OpenState> }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the visits
  useEffect(() => {
    if (!visits.length) return;
    let cancelled = false;
    void Promise.all(
      visits.map(async ({ i, at, ...item }) => {
        const states = await evaluateOpenStates([{ id: "", ...item }], new Date(at));
        return [i, states.get("")] as const;
      }),
    ).then(
      (found) => {
        if (cancelled) return;
        setOpen({ key, states: new Map(found.flatMap(([i, s]) => (s ? [[i, s]] : []))) });
      },
      // hours that can't be read say nothing
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [key]);
  return open?.key === key ? open.states : undefined;
}

/**
 * When the trip is at its stops, how long it stays there (a tap changes it), and what goes
 * wrong: too late, or the place is closed. A destination has only the warnings.
 */
export function StopTimes({
  waypoints,
  times,
  day,
}: {
  waypoints: Array<Place | null>;
  times: StopTime[] | undefined;
  /** When the trip goes: times on other days are shown with the day. */
  day: number;
}) {
  const zoneAt = useZoneAt();
  const open = useOpenOnArrival(waypoints, times);
  const [editing, setEditing] = useState<number>();
  const last = waypoints.length - 1;
  const rows = waypoints.flatMap((place, i) => {
    if (!place || i === 0) return [];
    const time = times?.[i];
    const zone = zoneAt(place.lngLat);
    const warnings = time ? problems(place, time, open?.get(i), zone, day) : [];
    return i < last || warnings.length ? [{ place, i, time, zone, warnings }] : [];
  });
  if (!rows.length) return null;
  const edited = editing === undefined ? undefined : rows.find((row) => row.i === editing);
  return (
    <section className="stop-times" aria-label={t("stopTimes")}>
      <ul>
        {rows.map(({ place, i, time, zone, warnings }) => (
          <li key={i}>
            {i < last ? (
              <div className="stop-time">
                <span className="stop-time-name">
                  {i}. {place.name}
                </span>
                {time ? (
                  <span className="stop-time-clock">
                    {time.leave - time.arrive < 60_000
                      ? clock(time.arrive, zone, day)
                      : `${
                          sameDay([time.arrive, zone], [day, zone])
                            ? formatTime(time.arrive, zone)
                            : formatDateTime(time.arrive, undefined, zone)
                        } – ${
                          sameDay([time.arrive, zone], [time.leave, zone])
                            ? formatTimeAt(time.leave, zone)
                            : formatDateTimeAt(time.leave, zone)
                        }`}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="link-button"
                  aria-label={`${t("stopTimesAt", { name: place.name })}: ${summary(place.visit, zone, day)}`}
                  onClick={() => setEditing(i)}
                >
                  <Icon name="clock" size={16} /> {summary(place.visit, zone, day)}
                </button>
              </div>
            ) : null}
            {warnings.map((text) => (
              <p className="fact bad" role="alert" key={text}>
                <Icon name="warning" size={16} />
                <span>{text}</span>
              </p>
            ))}
          </li>
        ))}
      </ul>
      {edited ? (
        <VisitDialog
          key={edited.i}
          place={edited.place}
          index={edited.i}
          zone={edited.zone}
          time={edited.time}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
    </section>
  );
}

/** "45 min stay · be there by 10:30", or the offer to add a stay. */
function summary(visit: Visit | undefined, zone: string, day: number): string {
  if (!visit) return t("addStay");
  return [
    visit.stayMin && t("stayFor", { duration: formatDuration(visit.stayMin * 60) }),
    visit.leaveAfter !== undefined &&
      t("leaveFromTime", { time: clock(visit.leaveAfter, zone, day) }),
    visit.arriveBy !== undefined && t("thereByTime", { time: clock(visit.arriveBy, zone, day) }),
  ]
    .filter(Boolean)
    .join(" · ");
}

function problems(
  { name }: Place,
  { arrive, leave, lateS }: StopTime,
  open: OpenState | undefined,
  zone: string,
  day: number,
): string[] {
  const found: string[] = [];
  if (lateS) found.push(t("stopTooLate", { name, duration: formatDuration(lateS) }));
  // (the hours' next change is a time on the place's clock)
  const next = open?.nextChange;
  const shown = (at: Date) =>
    sameDay([+at], [+placeNow(arrive, zone)]) ? formatTime(at) : formatDateTime(+at);
  if (open?.state === "closed")
    found.push(
      [
        t("closedOnArrival", { name, time: clock(arrive, zone, day) }),
        next && t("opensAt", { time: shown(next) }),
      ]
        .filter(Boolean)
        .join(" · "),
    );
  else if (open?.state === "open" && next && next < placeNow(leave, zone))
    found.push(t("closesDuringStay", { name, time: shown(next) }));
  return found;
}

/** Rounded up to the next five minutes. */
const rounded = (at: number) => Math.ceil(at / 300_000) * 300_000;

function VisitDialog({
  place,
  index,
  zone,
  time,
  onClose,
}: {
  place: Place;
  index: number;
  zone: string;
  time: StopTime | undefined;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const dispatch = useDispatch();
  const visit = place.visit ?? {};
  const [stayMin, setStayMin] = useState(visit.stayMin ?? 0);
  const field = (at: number | undefined) => (at === undefined ? "" : toLocalInput(at, zone));
  const [leaveAfter, setLeaveAfter] = useState(field(visit.leaveAfter));
  const [arriveBy, setArriveBy] = useState(field(visit.arriveBy));
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const apply = (next: Visit) => {
    dispatch({ type: "setVisit", index, visit: Object.keys(next).length ? next : undefined });
    onClose();
  };
  const arrive = time?.arrive ?? Date.now();
  const [after, by] = [leaveAfter, arriveBy].map((text) => fromLocalInput(text, zone));
  const stays =
    STAYS.includes(stayMin) || !stayMin ? STAYS : [...STAYS, stayMin].sort((a, b) => a - b);
  return (
    <dialog
      ref={ref}
      className="report-dialog"
      aria-label={t("stopTimesAt", { name: place.name })}
      onClose={onClose}
    >
      <h2>{t("stopTimesAt", { name: place.name })}</h2>
      {isElsewhere(arrive, zone) ? <p className="dialog-note">{t("localTimes")}</p> : null}
      <label className="select-row">
        {t("stay")}
        <select value={stayMin} onChange={(e) => setStayMin(Number(e.target.value))}>
          <option value={0}>{t("noStay")}</option>
          {stays.map((min) => (
            <option key={min} value={min}>
              {formatDuration(min * 60)}
            </option>
          ))}
        </select>
      </label>
      <TimeField
        label={t("beThereBy")}
        value={arriveBy}
        initial={() => field(rounded(arrive))}
        onChange={setArriveBy}
      />
      <TimeField
        label={t("leaveNotBefore")}
        value={leaveAfter}
        initial={() => field(rounded(arrive + stayMin * 60_000))}
        onChange={setLeaveAfter}
      />
      <div className="report-actions">
        {place.visit ? (
          <button type="button" className="link-button" onClick={() => apply({})}>
            {t("removeStopTimes")}
          </button>
        ) : null}
        <button type="button" className="link-button" onClick={() => ref.current?.close()}>
          {t("cancel")}
        </button>
        <button
          type="button"
          className="action primary"
          disabled={(!!leaveAfter && after === undefined) || (!!arriveBy && by === undefined)}
          onClick={() =>
            apply({
              ...(stayMin && { stayMin }),
              ...(after !== undefined && { leaveAfter: after }),
              ...(by !== undefined && { arriveBy: by }),
            })
          }
        >
          {t("done")}
        </button>
      </div>
    </dialog>
  );
}

/** A time that may be set: a tick, and then the field for it. */
function TimeField({
  label,
  value,
  initial,
  onChange,
}: {
  label: string;
  value: string;
  initial: () => string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [on, setOn] = useState(!!value);
  return (
    <div className="stop-time-field">
      <label className="check-row">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            onChange(e.target.checked ? initial() : "");
          }}
        />
        <span id={id}>{label}</span>
      </label>
      {on ? (
        <input
          type="datetime-local"
          aria-labelledby={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : null}
    </div>
  );
}
