import type { Credit } from "@openwebmap/shared/transit-attribution";
import { REGION_TIME_ZONE } from "@openwebmap/shared/week";
import {
  Fragment,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { useRefreshRoute } from "../directions/RefreshRoute.tsx";
import { useDistances } from "../lib/DistanceSettings.tsx";
import {
  formatCount,
  formatDate,
  formatDateTime,
  formatDuration,
  formatPrice,
  formatSpan,
  formatTime,
  isElsewhere,
  sameDay,
} from "../lib/format.ts";
import { TooManyRequests } from "../lib/http.ts";
import { language, t, tn } from "../lib/i18n.ts";
import { writeStored } from "../lib/storage.ts";
import { useZoneAt } from "../lib/zone.ts";
import {
  isWalkAsQuick,
  knownChances,
  SURE,
  type TransitPage,
  type TransitTime,
  transitOrder,
  useAppState,
  useDispatch,
} from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { reveal, SheetExpanded } from "../ui/layout.ts";
import { loadChances } from "./chances.ts";
import { FollowTrip } from "./FollowTrip.tsx";
import { deutschlandticketCovers, type Fare, useFares } from "./fares.ts";
import { frequencies } from "./frequency.ts";
import { type Connection, departureGroups } from "./journeyDepartures.ts";
import { asFound, FailureText, LiveStatus, useLiveTrips } from "./LiveTrip.tsx";
import { type Failure, failureOf, isOtherTime } from "./live.ts";
import {
  directRentals,
  TransitError,
  type TransitItinerary,
  type TransitLeg,
  type TransitStop,
  type VehicleKind,
} from "./motis.ts";
import { GeneralNotices, NoticeLine, Notices } from "./Notices.tsx";
import { askPage, cursorsOf, pagedTrip, sharedPage } from "./pages.ts";
import { MODE_KEY, MODES, usesPreferredMode, usesSharing } from "./preferences.ts";
import { sharingCredits, transitCredits } from "./sources.ts";
import { fromLocalInput, minutesBetween, toLocalInput } from "./time.ts";
import "./paging.css";
import "./sharing.css";

export const VEHICLE_ICON: Record<VehicleKind, string> = {
  train: "train",
  subway: "subway",
  tram: "tram",
  bus: "bus",
  ferry: "ferry",
  plane: "plane",
  cable: "cable",
};

/** "Pl. 4" for trains and metros, "Stop 3" for bus and tram bays (a bare "3" reads as a count). */
export function trackLabel(track: string, vehicle: VehicleKind | undefined): string {
  return t(vehicle === "train" || vehicle === "subway" ? "platform" : "stopPosition", { track });
}

type When = "now" | "depart" | "arrive";

export function TransitModes() {
  const { preferredModes } = useAppState();
  const dispatch = useDispatch();
  return (
    <>
      <p>{t("transitModesNote")}</p>
      <div className="transit-modes">
        {MODES.map(([mode, label]) => {
          const active = preferredModes.includes(mode);
          return (
            <button
              type="button"
              key={mode}
              className={active ? "chip-button active" : "chip-button"}
              aria-pressed={active}
              onClick={() => {
                const modes = active
                  ? preferredModes.filter((m) => m !== mode)
                  : [...preferredModes, mode];
                writeStored(MODE_KEY, modes);
                dispatch({ type: "setPreferredModes", modes });
              }}
            >
              <Icon name={VEHICLE_ICON[mode]} size={16} />
              {t(label)}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** "Leave now / Depart at / Arrive by" + date and time. */
function useTransitTime() {
  const { transitTime } = useAppState();
  const dispatch = useDispatch();
  const set = (time: TransitTime) => dispatch({ type: "setTransitTime", time });
  return { transitTime, set };
}

/** Leave now, depart at, arrive by. */
export function TransitWhen() {
  const { transitTime, set } = useTransitTime();
  const when: When =
    transitTime.time === undefined ? "now" : transitTime.arriveBy ? "arrive" : "depart";
  return (
    <select
      aria-label={t("transitWhen")}
      value={when}
      onChange={(e) => {
        const w = e.target.value as When;
        if (w === "now") set({ arriveBy: false });
        // keep a chosen time when switching between "depart at" and "arrive by"
        else set({ arriveBy: w === "arrive", time: transitTime.time ?? roundedNow() });
      }}
    >
      <option value="now">{t("leaveNow")}</option>
      <option value="depart">{t("departAt")}</option>
      <option value="arrive">{t("arriveBy")}</option>
    </select>
  );
}

/** The place whose clock the chosen time is on: the start for a departure, else the destination. */
function useTimedPlace() {
  const { transitTime, waypoints } = useAppState();
  return transitTime.arriveBy ? waypoints.at(-1) : waypoints[0];
}

/** The date and time for "depart at" / "arrive by" (nothing for "leave now"). */
export function TransitDateTime() {
  const { transitTime, set } = useTransitTime();
  const hasRoute = useAppState().routes.length > 0;
  const ref = useRef<HTMLInputElement>(null);
  const again = useRef(false);
  const shown = transitTime.time !== undefined;
  const zoneAt = useZoneAt();
  const place = useTimedPlace();
  const timeZone = place ? zoneAt(place.lngLat) : undefined;
  /** Shown from the start (a shared link with a time): nothing to bring into view. */
  const fromStart = useRef(shown);
  // chosen "Depart at"/"Arrive by": the new field comes into view (on a phone it can open
  // behind the route's Start bar). The time changes the route: the Start bar is gone while
  // it loads and comes back over the field, so once more when the new route is there,
  // unless the user has moved on (scrolled, tapped or focused something else) by then
  useEffect(() => {
    if (!shown) {
      fromStart.current = false;
      return;
    }
    if (fromStart.current) return;
    reveal(ref.current);
    again.current = true;
    const cancel = () => {
      again.current = false;
    };
    const timer = setTimeout(cancel, 8000);
    const panel = ref.current?.closest(".panel-body");
    const events = ["wheel", "touchstart", "pointerdown"] as const;
    for (const type of events) panel?.addEventListener(type, cancel, { passive: true });
    document.addEventListener("focusin", cancel);
    return () => {
      clearTimeout(timer);
      for (const type of events) panel?.removeEventListener(type, cancel);
      document.removeEventListener("focusin", cancel);
    };
  }, [shown]);
  useEffect(() => {
    if (!hasRoute || !again.current) return;
    again.current = false;
    // after the frame in which the bar is drawn and measured (--summary-h)
    const frame = requestAnimationFrame(() => reveal(ref.current));
    return () => cancelAnimationFrame(frame);
  }, [hasRoute]);
  if (transitTime.time === undefined) return null;
  return (
    <>
      <input
        ref={ref}
        type="datetime-local"
        aria-label={t("transitDateTime")}
        value={toLocalInput(transitTime.time, timeZone)}
        onChange={(e) => {
          const time = fromLocalInput(e.target.value, timeZone);
          if (time !== undefined) set({ arriveBy: transitTime.arriveBy, time });
        }}
      />
      {timeZone && isElsewhere(transitTime.time, timeZone) ? (
        <span className="muted small">{t("localTimeLabel")}</span>
      ) : null}
    </>
  );
}

/** Now, rounded up to the next 5 minutes (a nicer default in the time field). */
export function roundedNow(): number {
  const step = 5 * 60_000;
  return Math.ceil(Date.now() / step) * step;
}

/** Departure/arrival time, coloured when realtime data says on time / late. */
export function RtTime({
  ms,
  timeZone,
  delayMin,
  realTime,
  was = ms,
}: {
  ms: number;
  /** The stop's. */
  timeZone: string;
  delayMin?: number | undefined;
  realTime: boolean;
  /** As the search found it: another time now is marked. */
  was?: number | undefined;
}) {
  const late = delayMin !== undefined && delayMin >= 2;
  const cls = realTime ? (late ? "rt-time late" : "rt-time on-time") : "rt-time";
  // late: the timetable time struck through, then the expected one
  return (
    <span className={cls}>
      {late && delayMin !== undefined ? (
        <>
          <s className="scheduled">{formatTime(ms - delayMin * 60_000, timeZone)}</s>{" "}
        </>
      ) : null}
      {isOtherTime(ms, was) ? <mark>{formatTime(ms, timeZone)}</mark> : formatTime(ms, timeZone)}
      {late ? <span className="delay"> +{delayMin}</span> : null}
    </span>
  );
}

export function LineChip({
  leg,
}: {
  leg: Pick<TransitLeg, "vehicle" | "line" | "color" | "textColor">;
}) {
  const label = leg.line ?? "";
  return (
    <span
      className="line-chip"
      style={{ background: leg.color, color: leg.textColor, borderColor: leg.color }}
    >
      <Icon name={VEHICLE_ICON[leg.vehicle ?? "train"]} size={14} />
      {label ? <span>{label}</span> : null}
    </span>
  );
}

/** Compact leg summary for the list: 🚶 4 › RE 1 › S 6 › 🚶 7. */
export function LegChips({ itinerary }: { itinerary: TransitItinerary }) {
  const directRental = !firstTransit(itinerary) && itinerary.legs.some((l) => l.rental);
  const onFoot = itinerary.legs.length === 1;
  // short walks left out; a train that changes its number on the way (interlined, "S 41 ›
  // S 41") shown once: it is one ride for the passenger
  const legs = itinerary.legs
    .filter((l) => directRental || onFoot || l.kind !== "walk" || l.durationS >= 120)
    .filter(
      (l, i, all) =>
        !(
          l.kind === "transit" &&
          all[i - 1]?.kind === "transit" &&
          all[i - 1]?.line === l.line &&
          all[i - 1]?.end === l.start
        ),
    );
  // read out as words ("walk 4 min, line RE 1, line S 6"), not as the chips' bare numbers
  const spoken = legs
    .map((l) => {
      const min = Math.round(l.durationS / 60);
      if (l.kind === "transit") return l.line ? t("legLine", { line: l.line }) : "";
      return t(
        l.kind === "rental" ? "legRentalMin" : l.kind === "car" ? "legCarMin" : "legWalkMin",
        { min },
      );
    })
    .filter(Boolean)
    .join(", ");
  return (
    <>
      <span className="visually-hidden">{spoken}</span>
      <span className="leg-chips" aria-hidden>
        {legs.map((l, i) => (
          <Fragment key={`${l.start}-${l.kind}-${l.line ?? ""}`}>
            {i > 0 ? (
              <span className="leg-sep" aria-hidden>
                ›
              </span>
            ) : null}
            {l.kind === "transit" ? (
              <LineChip leg={l} />
            ) : (
              <span
                className={`walk-chip${l.kind === "rental" ? " rental-chip" : ""}`}
                title={
                  l.kind === "rental"
                    ? (l.rental?.system ?? "")
                    : l.kind === "car"
                      ? t("car")
                      : t("walk")
                }
              >
                <Icon
                  name={l.kind === "rental" ? rentalIcon(l) : l.kind === "car" ? "car" : "walk"}
                  size={14}
                />
                <span>{Math.round(l.durationS / 60)}</span>
              </span>
            )}
          </Fragment>
        ))}
      </span>
    </>
  );
}

/** "≈ €11.60", "€4.00 (Berlin AB)", "Free", "Deutschlandticket" (fares.rs says how far each goes). */
function fareLabel(fare: Fare): string {
  if (fare.kind === "free") return t("fareFree");
  if (fare.kind === "deutschlandticket") return t("fareDeutschlandticket");
  if (fare.kind === "single")
    return t("fareSingle", { price: formatPrice(fare.cents), ticket: fare.ticket });
  return t("fareEstimate", { price: formatPrice(fare.cents) });
}

function fareNote(fare: Fare): string {
  if (fare.kind === "free") return t("fareFreeNote");
  if (fare.kind === "deutschlandticket") return t("fareDeutschlandticketNote");
  if (fare.kind === "single") return t("fareSingleNote", { ticket: fare.ticket });
  return t("fareEstimateNote");
}

function firstTransit(it: TransitItinerary): TransitLeg | undefined {
  return it.legs.find((l) => l.kind === "transit");
}

/** That a bus only comes for who has booked it. */
export function BookingNote({ legs }: { legs: TransitLeg[] }) {
  const booking = legs.some((l) => l.mode === "ODM" || l.mode === "FLEX")
    ? t("onCallBooking")
    : legs.some((l) => l.possibleOnCall)
      ? t("checkBooking")
      : null;
  return booking ? (
    <span className="leg-alert">
      <Icon name="warning" size={14} />
      {booking}
    </span>
  ) : null;
}

/** The service checks the first and last walks, even ones too short for LegChips. */
export function WalkWarnings({ itinerary }: { itinerary: TransitItinerary }) {
  const [steps, unchecked] = ["walkHasSteps", "walkStepsUnchecked"] as const;
  const onFoot = itinerary.legs.length === 1;
  return itinerary.legs.map((leg, i) => {
    if (!leg.steps && !leg.stepsUnchecked) return null;
    return (
      <span className="leg-alert" key={leg.start}>
        <Icon name="warning" size={14} />
        {leg.steps
          ? t(onFoot ? steps : i === 0 ? "stepsToFirstStop" : "stepsFromLastStop")
          : t(onFoot ? unchecked : i === 0 ? "uncheckedToFirstStop" : "uncheckedFromLastStop")}
      </span>
    );
  });
}

/** Minutes a trip arrives later when it goes on by `leg.ifMissed` (none: the next day or never). */
function laterMin(itinerary: TransitItinerary, leg: TransitLeg): number {
  const trip = leg.ifMissed?.trip;
  return trip ? (trip.end - itinerary.end) / 60_000 : Number.POSITIVE_INFINITY;
}

/** The change that costs most when it fails, if that is likely enough to say so in the list. */
function RiskyChange({ itinerary }: { itinerary: TransitItinerary }) {
  const failure = failureOf(itinerary);
  // (that a ride is cancelled is said below the chips)
  if (failure && failure.why !== "cancelled")
    return (
      <span className="leg-alert">
        <Icon name="warning" size={14} />
        <span>
          <FailureText failure={failure} />
        </span>
      </span>
    );
  const rides = itinerary.legs.filter((l) => l.kind === "transit");
  const risky = rides.filter((l) => l.ifMissed?.risky);
  const [worst] = risky.sort((a, b) => laterMin(itinerary, b) - laterMin(itinerary, a));
  const before = worst && rides[rides.indexOf(worst) - 1];
  if (!worst || !before) return null;
  const change = { stop: worst.from.name, min: minutesBetween(before.end, worst.start) };
  const later = laterMin(itinerary, worst);
  return (
    <span className="leg-alert">
      <Icon name="warning" size={14} />
      <span>
        {Number.isFinite(later)
          ? t("riskyChange", { ...change, later: formatDuration(later * 60) })
          : t("riskyLastChange", change)}
      </span>
    </span>
  );
}

/** How sure the arrival is, in one line of the list: the time to rely on, or the chance to be in time. */
function Arrival({ itinerary }: { itinerary: TransitItinerary }) {
  const zoneAt = useZoneAt();
  const { chances } = itinerary;
  if (!chances) return null;
  if ("asked" in chances) return <span className="itinerary-meta muted">{t("chancesAsked")}</span>;
  const { sure, inTime, guessed } = chances;
  if (inTime !== undefined) {
    // (a percentage only from delays that were measured)
    const text = guessed
      ? t(inTime >= SURE ? "chancesGuessInTime" : "chancesGuessLate")
      : t("chancesInTime", { percent: percentOf(inTime) });
    return inTime >= SURE ? (
      <span className="itinerary-meta">{text}</span>
    ) : (
      <span className="leg-alert">
        <Icon name="warning" size={14} />
        <span>{text}</span>
      </span>
    );
  }
  const [, end] = endsOf(itinerary, zoneAt);
  const time = (at: number) => journeyTime([at, end[1]], end);
  return (
    <span className="itinerary-meta">
      {sure
        ? t(guessed ? "chancesGuess" : "chancesSure", { time: time(sure) })
        : guessed
          ? t("chancesGuessOpen")
          : t("chancesUnsure", { time: time(chances.likely) })}
    </span>
  );
}

/** Nothing is ever 100 % sure. */
const percentOf = (chance: number) => Math.min(99, Math.round(chance * 100));

/** The same in the opened trip, in full. */
function ArrivalNote({ itinerary }: { itinerary: TransitItinerary }) {
  const zoneAt = useZoneAt();
  const chances = knownChances(itinerary);
  if (!chances) return null;
  const [, end] = endsOf(itinerary, zoneAt);
  const time = (at: number) => journeyTime([at, end[1]], end);
  const { likely, sure, guessed } = chances;
  return (
    <p className="fare-note muted small">
      {guessed
        ? t("chancesGuessNote")
        : sure
          ? t("chancesNote", { likely: time(likely), sure: time(sure) })
          : t("chancesUnsure", { time: time(likely) })}
    </p>
  );
}

/** A trip's rides, a line each. `day`: a time of the day that goes without saying. */
export function TripRides({ trip, day }: { trip: TransitItinerary; day: number }) {
  const zoneAt = useZoneAt();
  const clock = (at: number, stop: TransitLeg["from"]): Clock => [at, zoneAt(stop.lngLat)];
  return (
    <ol>
      {trip.legs.map((l) =>
        l.kind === "transit" ? (
          <li key={`${l.start}-${l.line ?? ""}`}>
            <span className="leg-stop-time">
              {journeyTime(clock(l.start, l.from), clock(day, l.from))}
            </span>
            <span>
              <LineChip leg={l} /> <bdi>{l.from.name}</bdi>
              {l.from.track ? (
                <span className="track">{trackLabel(l.from.track, l.vehicle)}</span>
              ) : null}{" "}
              → <bdi>{l.to.name}</bdi> {journeyTime(clock(l.end, l.to), clock(l.start, l.from))}
            </span>
          </li>
        ) : null,
      )}
    </ol>
  );
}

/** Before a ride one changes to: how to go on if it is missed, its trains a tap away. */
function IfMissed({
  itinerary,
  leg,
  fare,
  failure,
}: {
  itinerary: TransitItinerary;
  leg: TransitLeg;
  /** Of the whole trip. */
  fare: Fare | undefined;
  /** This ride can't be taken any more. */
  failure: Failure | undefined;
}) {
  const zoneAt = useZoneAt();
  const { options } = useAppState();
  if (!leg.ifMissed) return null;
  const line = leg.line ?? leg.headsign ?? leg.to.name;
  const { trip, stranded } = leg.ifMissed;
  const risky = leg.ifMissed.risky || failure !== undefined;
  // the way on can't be reached any more either
  if (failure && trip && !failure.wayOn) return null;
  // (what a ticket allows then is said once a trip)
  const first = itinerary.legs.find((l) => l.ifMissed?.stranded) === leg;
  const hints = (
    <>
      {trip && stranded === "midnight" ? <p>{t("ifMissedMidnight")}</p> : null}
      {first && options.regionalOnly && deutschlandticketCovers(fare) ? (
        <p>{t("ifMissedLongDistance")}</p>
      ) : null}
    </>
  );
  if (!trip) {
    return (
      <li className="leg walk-leg if-missed">
        <Icon name="warning" size={18} />
        <div>
          <span className={risky ? "leg-alert" : undefined}>{t("ifMissedNone", { line })}</span>
          {hints}
        </div>
      </li>
    );
  }
  const later = laterMin(itinerary, leg);
  const time = journeyTime(endsOf(trip, zoneAt)[1], endsOf(itinerary, zoneAt)[1]);
  return (
    <li className="leg walk-leg if-missed">
      <Icon name={risky ? "warning" : "clock"} size={18} />
      <div>
        <details className="leg-stops" open={failure !== undefined}>
          <summary className={risky ? "leg-alert" : undefined}>
            {later >= 1
              ? t("ifMissedLater", { line, time, later: formatDuration(later * 60) })
              : t("ifMissedOnTime", { line, time })}
          </summary>
          <TripRides trip={trip} day={itinerary.end} />
        </details>
        {hints}
      </div>
    </li>
  );
}

function ItineraryOption({
  itinerary,
  fare,
  recommended,
  everyMin,
  selected,
  onSelect,
}: {
  itinerary: TransitItinerary;
  fare: Fare | undefined;
  recommended: boolean;
  /** How often this connection runs (frequency.ts). */
  everyMin: number | undefined;
  selected: boolean;
  onSelect: (e: MouseEvent<HTMLElement>) => void;
}) {
  const { formatDistance } = useDistances();
  const zoneAt = useZoneAt();
  const first = firstTransit(itinerary);
  const ride = !first && itinerary.legs.find((l) => l.rental);
  return (
    <button
      type="button"
      className={`route-option itinerary-option${selected ? " selected" : ""}`}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="itinerary-times">
        {formatSpan(...endsOf(itinerary, zoneAt))}
        {recommended ? <span className="recommended">{t("recommendedConnection")}</span> : null}
      </span>
      <span className="route-time">{formatDuration(itinerary.durationS)}</span>
      <LegChips itinerary={itinerary} />
      <BookingNote legs={itinerary.legs} />
      <WalkWarnings itinerary={itinerary} />
      <Arrival itinerary={itinerary} />
      <RiskyChange itinerary={itinerary} />
      {/* (a ride's own are with it: here only what may keep one from boarding or getting off) */}
      <NoticeLine
        notices={itinerary.legs.flatMap((l) => [
          ...(l.from.notices ?? []),
          ...(l.to.notices ?? []),
        ])}
      />
      {ride ? (
        <span className="itinerary-meta muted">
          {rentalLabel(ride)}
          {ride.distanceM ? ` · ${formatDistance(ride.distanceM)}` : ""}
          {ride.rental?.station ? ` · ${ride.rental.station}` : ""}
        </span>
      ) : null}
      {first ? (
        <span className="itinerary-meta muted">
          {t("transitFromStop", {
            time: formatTime(first.start, zoneAt(first.from.lngLat)),
            stop: first.from.name,
          })}
          {first.from.track ? ` · ${trackLabel(first.from.track, first.vehicle)}` : ""}
          {" · "}
          {itinerary.transfers === 0 ? t("noTransfers") : tn("transfers", itinerary.transfers)}
          {first.departureDelayMin !== undefined && first.departureDelayMin >= 2 ? (
            <span className="delay"> · {t("delayMin", { min: first.departureDelayMin })}</span>
          ) : null}
          {itinerary.cancelled ? <span className="delay"> · {t("cancelled")}</span> : null}
          {fare || everyMin ? (
            <span className="itinerary-fare">
              {fare ? (
                <>
                  {" · "}
                  <span title={fareNote(fare)}>{fareLabel(fare)}</span>
                </>
              ) : null}
              {everyMin ? ` · ${tn("everyMin", everyMin)}` : null}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}

type ZoneAt = ReturnType<typeof useZoneAt>;
/** A moment on the clock of its place. */
export type Clock = [at: number, timeZone: string];

/** When a trip starts and ends, each on the clock there. */
export function endsOf({ start, end, legs }: TransitItinerary, zoneAt: ZoneAt): [Clock, Clock] {
  const from = legs[0]?.from.lngLat;
  const to = legs.at(-1)?.to.lngLat;
  return [
    [start, from ? zoneAt(from) : REGION_TIME_ZONE],
    [end, to ? zoneAt(to) : REGION_TIME_ZONE],
  ];
}

/** Says so under times that aren't the device's (a timetable has each stop's own). */
export function LocalTimesNote({ times }: { times: Clock[] }) {
  return times.some(([at, zone]) => isElsewhere(at, zone)) ? (
    <p className="muted small">{t("localTimes")}</p>
  ) : null;
}

/** Keep overnight departures and later pages distinguishable from the selected day. */
export function journeyTime(time: Clock, anchor: Clock) {
  const [at, timeZone] = time;
  return sameDay(time, anchor) ? formatTime(at, timeZone) : formatDateTime(at, undefined, timeZone);
}

function DeparturePreview({ group }: { group: Connection }) {
  const { transitTime } = useAppState();
  const zoneAt = useZoneAt();
  const { departures, index, trip } = group;
  const pos = departures.findIndex((d) => d.index === index);
  const deadline = transitTime.arriveBy ? transitTime.time : undefined;
  const backwards = deadline !== undefined && trip.end <= deadline;
  const options = backwards
    ? departures.slice(0, pos + 1).filter((d) => d.trip.end <= deadline)
    : departures.slice(pos);
  const preview = backwards ? options.slice(-3) : options.slice(0, 3);
  const otherLines = new Map(options.map((d) => [d.ride.line, d.ride]));
  for (const d of preview) otherLines.delete(d.ride.line);
  return (
    <span className="leg-chips">
      {preview.map((d) => (
        <span className="journey-time" key={d.index}>
          <LineChip leg={d.ride} />{" "}
          {journeyTime([d.ride.start, zoneAt(d.ride.from.lngLat)], endsOf(trip, zoneAt)[0])}
        </span>
      ))}
      {Array.from(otherLines, ([line, leg]) => (
        <LineChip key={line} leg={leg} />
      ))}
    </span>
  );
}

function JourneyDepartures({ group, compact }: { group: Connection; compact?: boolean }) {
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) {
      dialog.current?.showModal();
      current.current?.focus();
    }
  }, [open]);
  const zoneAt = useZoneAt();
  const { departures, index, trip } = group;
  const ride = departures.find((d) => d.index === index)?.ride;
  const past = useSuggestionPast(departures.find((d) => d.trip.recommended)?.trip);
  if (!ride || departures.length < 2) return null;
  return (
    <>
      <button
        type="button"
        className="journey-departures"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <strong>
          {t("departures")} ({formatCount(departures.length)}){" "}
          <Icon name="chevron-right" size={16} />
        </strong>
        {compact ? null : <DeparturePreview group={group} />}
      </button>
      {open ? (
        <dialog
          ref={dialog}
          className="journey-dialog"
          aria-label={t("departures")}
          onClose={() => setOpen(false)}
        >
          <header>
            <h2 dir="ltr">
              <bdi>{ride.from.name}</bdi> → <bdi>{ride.to.name}</bdi>
            </h2>
            <button
              type="button"
              className="icon-button"
              aria-label={t("close")}
              onClick={() => dialog.current?.close()}
            >
              <Icon name="close" />
            </button>
          </header>
          <div className="journey-choices">
            {departures.map(({ ride: leg, trip: choice, index: i }) => (
              <button
                type="button"
                key={choice.id}
                ref={i === index ? current : null}
                aria-pressed={i === index}
                onClick={() => {
                  dialog.current?.close();
                  dispatch({ type: "selectRoute", index: i });
                }}
              >
                <span className="leg-chips">
                  <LineChip leg={leg} />
                  <RtTime
                    ms={leg.start}
                    timeZone={zoneAt(leg.from.lngLat)}
                    realTime={leg.realTime}
                    {...(leg.departureDelayMin !== undefined
                      ? { delayMin: leg.departureDelayMin }
                      : {})}
                  />
                  {leg.from.track ? (
                    <span className={leg.from.trackChanged ? "track changed" : "track"}>
                      {trackLabel(leg.from.track, leg.vehicle)}
                    </span>
                  ) : null}
                </span>
                {leg.headsign ? <bdi>{leg.headsign}</bdi> : null}
                <span className="muted small">
                  {t("journeyTimes", {
                    times: endsOf(choice, zoneAt)
                      .map((time) => journeyTime(time, endsOf(trip, zoneAt)[0]))
                      .join(" – "),
                  })}
                  {choice.recommended && !past ? (
                    <>
                      {" "}
                      <span className="recommended">{t("recommendedConnection")}</span>
                    </>
                  ) : null}
                </span>
                <Arrival itinerary={choice} />
              </button>
            ))}
          </div>
        </dialog>
      ) : null}
    </>
  );
}

function StopRow({
  stop,
  ms,
  delayMin,
  realTime,
  color,
  vehicle,
  timeZone,
  found,
}: {
  timeZone: string;
  stop: TransitStop;
  /** Time and platform as the search found them. */
  found: { ms: number; track: string | undefined };
  ms: number;
  delayMin?: number | undefined;
  realTime: boolean;
  color?: string | undefined;
  vehicle?: VehicleKind | undefined;
}) {
  return (
    <div className="leg-stop">
      <span className="leg-stop-time">
        <RtTime
          ms={ms}
          timeZone={timeZone}
          realTime={realTime}
          delayMin={delayMin}
          was={found.ms}
        />
      </span>
      <span className="leg-stop-dot" style={color ? { borderColor: color } : undefined} />
      <span className="leg-stop-name">
        {stop.name}
        {/* read as "Düsseldorf Hbf, platform 17", not "Düsseldorf HbfGl. 17" */}
        {stop.track ? <span className="visually-hidden">, </span> : null}
        {stop.track ? (
          <span className={`track${stop.trackChanged ? " changed" : ""}`}>
            {stop.track === found.track ? (
              trackLabel(stop.track, vehicle)
            ) : (
              <mark>{trackLabel(stop.track, vehicle)}</mark>
            )}
          </span>
        ) : null}
        {stop.cancelled ? <span className="delay"> · {t("cancelled")}</span> : null}
      </span>
    </div>
  );
}

/** `found`: the leg as the search found it. */
function TransitLegView({ leg, found }: { leg: TransitLeg; found: TransitLeg }) {
  const n = leg.intermediateStops.length;
  const zoneAt = useZoneAt();
  return (
    <li className="leg transit-leg" style={{ ["--line" as string]: leg.color }}>
      <StopRow
        stop={leg.from}
        found={{ ms: found.start, track: found.from.track }}
        timeZone={zoneAt(leg.from.lngLat)}
        ms={leg.start}
        delayMin={leg.departureDelayMin}
        realTime={leg.realTime}
        color={leg.color}
        vehicle={leg.vehicle}
      />
      <div className="leg-body">
        <Notices notices={leg.from.notices?.filter((x) => !x.general)} at={leg.from.lngLat} />
        <div className="leg-line">
          <LineChip leg={leg} />
          {leg.headsign ? <span className="headsign">{leg.headsign}</span> : null}
        </div>
        {leg.agency ? <div className="muted small">{leg.agency}</div> : null}
        {leg.secondClassDepartureForecast ? (
          <div className="small">{t(leg.secondClassDepartureForecast)}</div>
        ) : null}
        {leg.stayOn ? <div className="hint">{t("stayOnBoard")}</div> : null}
        <Notices notices={leg.notices.filter((x) => !x.general)} at={leg.from.lngLat} />
        <details className="leg-stops">
          <summary>
            {n === 0 ? t("noIntermediateStops") : tn("stops", n)}
            {" · "}
            {formatDuration(leg.durationS)}
          </summary>
          {n ? (
            <ol>
              {leg.intermediateStops.map((s) => (
                <li key={`${s.name}-${s.time ?? ""}`}>
                  <span className="leg-stop-time muted">
                    {s.time !== undefined ? formatTime(s.time, zoneAt(s.lngLat)) : ""}
                  </span>
                  <span className={s.cancelled ? "cancelled" : undefined}>{s.name}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </details>
      </div>
      <StopRow
        stop={leg.to}
        found={{ ms: found.end, track: found.to.track }}
        timeZone={zoneAt(leg.to.lngLat)}
        ms={leg.end}
        delayMin={leg.arrivalDelayMin}
        realTime={leg.realTime}
        color={leg.color}
        vehicle={leg.vehicle}
      />
      <div className="stop-notices">
        <Notices notices={leg.to.notices?.filter((x) => !x.general)} at={leg.to.lngLat} />
      </div>
    </li>
  );
}

function rentalIcon(leg: TransitLeg) {
  const type = leg.rental?.formFactor;
  if (type === "CAR") return "car";
  return type?.startsWith("SCOOTER") || type === "MOPED" ? "scooter" : "bike";
}

function rentalLabel(leg: TransitLeg) {
  const system = leg.rental?.system ?? "";
  const kind = rentalIcon(leg);
  if (kind === "car") return t("rentCar", { system });
  if (kind === "scooter") return t("rentScooter", { system });
  return t(leg.rental?.electric ? "rentElectricBike" : "rentBike", { system });
}

/** Pickup, return and operator details supplied by the sharing feed. */
function RentalLegView({ leg }: { leg: TransitLeg }) {
  const { formatDistance } = useDistances();
  const r = leg.rental;
  return (
    <li className="leg walk-leg rental-leg">
      <Icon name={rentalIcon(leg)} size={18} />
      <span>
        {rentalLabel(leg)}
        {r?.station ? <span className="muted"> · {r.station}</span> : null}
        {r?.returnStation ? (
          <span className="muted"> · {t("rentalReturn", { station: r.returnStation })}</span>
        ) : null}
        <span className="muted">
          {" · "}
          {formatDuration(leg.durationS)}
          {leg.distanceM ? ` · ${formatDistance(leg.distanceM)}` : ""}
        </span>
        {r?.url ? (
          <>
            {" · "}
            <a href={r.url} target="_blank" rel="noopener noreferrer">
              {t("rentOpen")}
            </a>
          </>
        ) : null}
      </span>
    </li>
  );
}

/**
 * Shared bikes and scooters in the connections (GBFS through the transit service),
 * step-free walks for wheelchair users (no shared vehicles then), and local and regional
 * transport only (tickets such as the Deutschlandticket).
 */
export function TransitOptions() {
  const { options, fewerTransfers } = useAppState();
  const dispatch = useDispatch();
  return (
    <>
      <label className="check-row">
        <input
          type="checkbox"
          checked={fewerTransfers}
          onChange={(e) => {
            writeStored("fewer-transfers", e.target.checked);
            dispatch({ type: "setFewerTransfers", on: e.target.checked });
          }}
        />
        {t("fewerTransfers")}
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          checked={options.wheelchair}
          onChange={(e) =>
            dispatch({ type: "setOptions", options: { wheelchair: e.target.checked } })
          }
        />
        {t("transitWheelchair")}
      </label>
      {options.wheelchair ? <p className="dialog-note">{t("transitWheelchairNote")}</p> : null}
      <label className="check-row">
        <input
          type="checkbox"
          checked={options.bikeOnBoard}
          onChange={(e) =>
            dispatch({ type: "setOptions", options: { bikeOnBoard: e.target.checked } })
          }
        />
        {t("transitBike")}
      </label>
      {options.bikeOnBoard ? <p className="dialog-note">{t("transitBikeNote")}</p> : null}
      {options.wheelchair ? null : (
        <label className="check-row">
          <input
            type="checkbox"
            checked={options.parkRide}
            onChange={(e) =>
              dispatch({ type: "setOptions", options: { parkRide: e.target.checked } })
            }
          />
          {t("transitParkRide")}
        </label>
      )}
      {options.parkRide && !options.wheelchair ? (
        <p className="dialog-note">{t("transitParkRideNote")}</p>
      ) : null}
      {options.wheelchair || options.bikeOnBoard ? null : (
        <label className="check-row">
          <input
            type="checkbox"
            checked={options.sharing}
            onChange={(e) =>
              dispatch({ type: "setOptions", options: { sharing: e.target.checked } })
            }
          />
          {t("useSharing")}
        </label>
      )}
      <label className="check-row">
        <input
          type="checkbox"
          checked={options.regionalOnly}
          onChange={(e) =>
            dispatch({ type: "setOptions", options: { regionalOnly: e.target.checked } })
          }
        />
        {t("transitRegional")}
      </label>
      {options.regionalOnly ? <p className="dialog-note">{t("transitRegionalNote")}</p> : null}
      <label className="check-row">
        <input
          type="checkbox"
          checked={options.chances}
          onChange={(e) => dispatch({ type: "setOptions", options: { chances: e.target.checked } })}
        />
        {t("transitChances")}
      </label>
      {options.chances ? <p className="dialog-note">{t("transitChancesNote")}</p> : null}
    </>
  );
}

/** `last`: a trip to an airport ends at one of its terminals, which the service names. */
function WalkLegView({ leg, last }: { leg: TransitLeg; last: boolean }) {
  const { formatDistance } = useDistances();
  // (MOTIS' names of a trip's ends are "START" and "END")
  const terminal =
    last && !leg.to.stopId && !["", "START", "END"].includes(leg.to.name) ? leg.to.name : undefined;
  return (
    <li className="leg walk-leg">
      <Icon name={leg.kind === "bike" ? "bike" : leg.kind === "car" ? "car" : "walk"} size={18} />
      <span>
        {leg.kind === "car"
          ? t("driveTo", { duration: formatDuration(leg.durationS), place: leg.to.name })
          : t("walkFor", { duration: formatDuration(leg.durationS) })}
        {leg.distanceM ? <span className="muted"> · {formatDistance(leg.distanceM)}</span> : null}
        {leg.nearbyExit ? (
          <span className="station-exit">
            {t("nearbyStationExit")} · <bdi>{leg.nearbyExit}</bdi>
          </span>
        ) : null}
        {terminal ? (
          <span className="station-exit">
            <bdi>{terminal}</bdi>
          </span>
        ) : null}
        {leg.steps ? <span className="leg-alert">{t("walkHasSteps")}</span> : null}
        {leg.stepsUnchecked ? <span className="leg-alert">{t("walkStepsUnchecked")}</span> : null}
      </span>
    </li>
  );
}

/** `found`: the connection as the search found it, to mark what is different now. */
export function ItineraryDetails({
  itinerary,
  fare,
  found,
}: {
  itinerary: TransitItinerary;
  fare: Fare | undefined;
  found: TransitItinerary;
}) {
  const zoneAt = useZoneAt();
  const failure = failureOf(itinerary);
  return (
    <>
      <LocalTimesNote
        times={itinerary.legs.flatMap((l): Clock[] =>
          l.kind === "transit"
            ? [
                [l.start, zoneAt(l.from.lngLat)],
                [l.end, zoneAt(l.to.lngLat)],
              ]
            : [],
        )}
      />
      <ol className="legs">
        {itinerary.legs.map((leg, i) => {
          const prev = itinerary.legs[i - 1];
          const was = found.legs[i] ?? leg;
          const fails = failure?.index === i ? failure : undefined;
          // waiting/changing time between two vehicles (no walk leg in between)
          const transfer =
            prev && prev.kind === "transit" && leg.kind === "transit" && !leg.stayOn && !fails
              ? minutesBetween(prev.end, leg.start)
              : undefined;
          return (
            // (as it was found: a delay must not close what the user opened)
            <Fragment key={`${was.start}-${leg.kind}-${leg.line ?? ""}`}>
              {fails?.why === "missed" ? (
                <li className="leg walk-leg">
                  <Icon name="warning" size={18} />
                  <span className="leg-alert">{t("tripNoTimeToChange")}</span>
                </li>
              ) : null}
              {transfer !== undefined ? (
                <li className="leg walk-leg">
                  <Icon name="clock" size={18} />
                  <span>{t("transferMin", { min: transfer })}</span>
                </li>
              ) : null}
              <IfMissed itinerary={itinerary} leg={leg} fare={fare} failure={fails} />
              {leg.kind === "transit" ? (
                <TransitLegView leg={leg} found={was} />
              ) : leg.kind === "rental" ? (
                <RentalLegView leg={leg} />
              ) : (
                <WalkLegView leg={leg} last={i === itinerary.legs.length - 1} />
              )}
            </Fragment>
          );
        })}
      </ol>
      {itinerary.legs[0] ? (
        <GeneralNotices
          notices={itinerary.legs.flatMap((l) => [
            ...l.notices,
            ...(l.from.notices ?? []),
            ...(l.to.notices ?? []),
          ])}
          at={itinerary.legs[0].from.lngLat}
        />
      ) : null}
    </>
  );
}

function Credits({ credits }: { credits: Credit[] }) {
  return credits.map((c, i) => (
    <Fragment key={`${c.name} ${c.licence}`}>
      {i > 0 ? " · " : ""}
      {c.url ? (
        <a href={c.url} target="_blank" rel="noopener noreferrer">
          {c.name}
        </a>
      ) : (
        c.name
      )}
      {c.licence ? (
        <>
          {" "}
          (<LicensedText text={c.licence} />)
        </>
      ) : null}
    </Fragment>
  ));
}

const MOTIS = {
  name: "MOTIS",
  licence: "MIT",
  url: "https://github.com/motis-project/motis",
};

/** Whose timetables and shared vehicles these are, as the server says (CC BY requires it). */
export function TransitAttribution({
  sharing = [],
  timetable = true,
}: {
  sharing?: Credit[];
  timetable?: boolean;
}) {
  const credits = transitCredits();
  return (
    <p className="transit-attribution muted">
      {timetable ? (
        <>
          {t("timetableData")} <Credits credits={credits.timetables} />
          {credits.timetables.length ? " · " : null}
          {credits.page ? (
            <>
              <a href={`${credits.page}?lang=${language}`} target="_blank" rel="noopener">
                {t("timetablePublishers")}
              </a>
              {" · "}
            </>
          ) : null}
          <Credits credits={[MOTIS]} />
          {credits.realtime.length ? (
            <>
              <br />
              {t("realtimeData")} <Credits credits={credits.realtime} />
            </>
          ) : null}
        </>
      ) : null}
      {sharing.length ? (
        <>
          {timetable ? <br /> : null}
          {t("sharingData")} <Credits credits={sharing} />
        </>
      ) : null}
    </p>
  );
}

function pageFailure(err: unknown) {
  if (err instanceof TransitError && err.noRoute) return "transitPageEmpty";
  if (err instanceof TransitError && err.busy) return "transitBusy";
  if (err instanceof TooManyRequests) return "tooManyRequests";
  return navigator.onLine ? "transitPageError" : "routeOffline";
}

/** Earlier / later connections (MOTIS paging cursors) of one list. `theirs`: with shared vehicles. */
function usePaging(theirs: boolean) {
  const state = useAppState();
  const cursors = cursorsOf(state, theirs);
  const dispatch = useDispatch();
  const [paging, setPaging] = useState<{
    page: TransitPage;
    message?: ReturnType<typeof pageFailure>;
  }>();
  const trip = pagedTrip(state);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    void trip;
    return () => {
      request.current?.abort();
      setPaging(undefined);
    };
  }, [trip]);
  const load = async (page: TransitPage) => {
    if (!cursors?.[page]) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPaging({ page });
    try {
      const found = await askPage(state, page, theirs, controller.signal);
      if (controller.signal.aborted) return;
      if (found) {
        dispatch(found.loaded);
        // (not with this request's signal: another page may be loaded meanwhile)
        void loadChances(found, dispatch);
      }
      // An empty or overlapping page may still advance its cursor.
      const known = new Set(state.itineraries.map((it) => it.id));
      const empty = found?.loaded.itineraries.every((it) => known.has(it.id));
      setPaging(empty ? { page, message: "transitPageEmpty" } : undefined);
    } catch (err) {
      if (!controller.signal.aborted) setPaging({ page, message: pageFailure(err) });
    }
  };
  return { paging, load, cursors };
}

/** On demand only. The original plan and its selected route stay intact underneath. */
export function RentalResults() {
  const { rentals, waypoints } = useAppState();
  const dispatch = useDispatch();
  const from = waypoints[0]?.lngLat;
  const to = waypoints[1]?.lngLat;
  useEffect(() => {
    if (rentals?.status !== "loading" || !from || !to) return;
    const controller = new AbortController();
    directRentals(from, to, controller.signal).then(
      (itineraries) => {
        if (!controller.signal.aborted) dispatch({ type: "rentalsLoaded", itineraries });
      },
      (err) => {
        if (controller.signal.aborted) return;
        dispatch({
          type: "rentalsLoaded",
          ...(err instanceof TransitError && err.noRoute ? { itineraries: [] } : {}),
        });
      },
    );
    return () => controller.abort();
  }, [rentals, from, to, dispatch]);
  if (!rentals || rentals.status === "loading") return <p role="status">{t("routing")}</p>;
  if (rentals.status === "error") {
    return (
      <p className="status error" role="alert">
        {t(navigator.onLine ? "routeError" : "routeOffline")}{" "}
        <button
          type="button"
          className="link-button"
          onClick={() => dispatch({ type: "openRentals" })}
        >
          {t("tryAgain")}
        </button>
      </p>
    );
  }
  if (!rentals.itineraries.length) return <p role="status">{t("noDirectRentals")}</p>;
  return (
    <>
      <p className="hint">{t("rentalAvailability")}</p>
      <TransitResults />
    </>
  );
}

/** Keep the whole minute shown for the start of the walk, including any live delay.
 * The passenger may already be travelling. Only retire the recommendation. */
function usePastStart(start: number | undefined) {
  const until = start === undefined ? undefined : start - (start % 60_000) + 60_000;
  const watch = useCallback(
    (update: () => void) => {
      if (until === undefined) return () => {};
      let timer: ReturnType<typeof setTimeout>;
      const check = () => {
        clearTimeout(timer);
        if (document.hidden) return;
        const left = until - Date.now();
        if (left > 0) timer = setTimeout(check, Math.min(left, 86_400_000));
        update();
      };
      check();
      document.addEventListener("visibilitychange", check);
      window.addEventListener("pageshow", check);
      return () => {
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", check);
        window.removeEventListener("pageshow", check);
      };
    },
    [until],
  );
  return useSyncExternalStore(watch, () => until !== undefined && Date.now() >= until);
}

/** Whether the suggested trip has started without them, for who wants to leave now. */
function useSuggestionPast(suggested: TransitItinerary | undefined) {
  const { rentals, transitTime } = useAppState();
  return usePastStart(rentals || transitTime.time !== undefined ? undefined : suggested?.start);
}

/** One list of connections, with those before and after them a tap away. */
function Connections({
  groups,
  current,
  fareOf,
  every,
  isOtherDay,
  hold,
  theirs = false,
}: {
  groups: Connection[];
  current: Connection | undefined;
  fareOf: ReturnType<typeof useFares>;
  every: ReturnType<typeof frequencies>;
  /** Whether a connection leaves on another day than the search's. */
  isOtherDay: (group: Connection) => boolean;
  /** Keeps a card where it is when it gets selected. */
  hold: (card: Element) => void;
  /** The list with shared vehicles, below the others. */
  theirs?: boolean;
}) {
  const { rentals, routeStatus } = useAppState();
  const dispatch = useDispatch();
  const zoneAt = useZoneAt();
  const { paging, load, cursors: pages } = usePaging(theirs);
  const { refresh, locating } = useRefreshRoute();
  const suggested = groups.find(({ trip }) => trip.recommended);
  const past = useSuggestionPast(suggested?.trip) ? suggested : undefined;
  const cursors = rentals ? undefined : pages;
  // Then every day's connections get its date. (Not for what the other list has: these stay put.)
  const showDates = groups.some(isOtherDay);
  // A day is the one at the place where a connection leaves.
  const departures = groups.map(({ trip }) => endsOf(trip, zoneAt)[0]);
  const more = (page: TransitPage) => {
    const message = paging?.page === page ? paging.message : undefined;
    if (!cursors?.[page] && !message) return null;
    const busy = paging && !paging.message;
    const empty = message === "transitPageEmpty";
    return (
      <div className="transit-page" ref={message ? revealPageNotice : undefined}>
        {cursors?.[page] ? (
          <button type="button" className="link-button" disabled={busy} onClick={() => load(page)}>
            {t(
              busy && paging.page === page
                ? "routing"
                : page === "earlier"
                  ? "earlierConnections"
                  : "laterConnections",
            )}
          </button>
        ) : null}
        {message ? (
          <span className={empty ? "muted" : "status error"} role={empty ? "status" : "alert"}>
            {t(message)}
          </span>
        ) : null}
      </div>
    );
  };
  return (
    <>
      {more("earlier")}
      <ul className="route-list">
        {groups.map((group, i) => {
          const at = departures[i] as Clock;
          const before = departures[i - 1];
          return (
            <li key={group.departures[0]?.trip.id ?? group.trip.id}>
              {showDates && !(before && sameDay(at, before)) ? (
                <h3 className="route-date">{formatDate(...at)}</h3>
              ) : null}
              <ItineraryOption
                itinerary={group.trip}
                fare={fareOf(group.trip)}
                recommended={!!group.trip.recommended && group !== past}
                everyMin={group.departures.length > 1 ? undefined : every.get(group.trip.id)}
                selected={group === current}
                onSelect={(e) => {
                  hold(e.currentTarget);
                  dispatch({ type: rentals ? "selectRental" : "selectRoute", index: group.index });
                }}
              />
              <JourneyDepartures group={group} />
              {group === past ? (
                <div role="status">
                  {t("tripStartPast")}{" "}
                  <button
                    type="button"
                    className="link-button"
                    disabled={locating || routeStatus === "loading"}
                    onClick={refresh}
                  >
                    {t("tripSearchAgain")}
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {more("later")}
    </>
  );
}

/**
 * Above the connections: what there is with shared vehicles, whose list comes later and below
 * them. As high while they are looked for as after it, and it stays when there are none: nothing
 * under it moves while someone reads or taps. Both lists with the delays known by now.
 */
function SharingLine({
  trips,
  others,
  onOpen,
  button,
}: {
  trips: TransitItinerary[];
  others: TransitItinerary[];
  onOpen: () => void;
  button: RefObject<HTMLButtonElement | null>;
}) {
  const { sharing, transitTime, transitRequestedAt } = useAppState();
  const minute = (ms: number) => Math.floor(ms / 60_000);
  const usable = (list: TransitItinerary[]) => list.filter((it) => !failureOf(it));
  /** When one is there with these at the earliest ("Earlier" also has some that left before). */
  const soonest = (list: TransitItinerary[]) =>
    Math.min(
      ...usable(list)
        .filter((it) => it.start >= minute(transitTime.time ?? transitRequestedAt) * 60_000)
        .map((it) => minute(it.end)),
    );
  const sooner = transitTime.arriveBy ? 0 : soonest(others) - soonest(trips);
  const shortest = (list: TransitItinerary[]) => Math.min(...list.map((it) => it.durationS));
  const works = usable(trips);
  const result = (n: number, durationS: number, soonerMin: number) =>
    [
      tn("sharingTrips", n, { duration: formatDuration(durationS) }),
      ...(Number.isFinite(soonerMin) && soonerMin > 0
        ? [t("sharingSooner", { duration: formatDuration(soonerMin * 60) })]
        : []),
    ].join(" · ");
  // On a narrow phone the text can take two lines. The room for the longest ones is there from the
  // start (as many digits as minutes can have, and the hours with them). A trip that is there
  // sooner takes no longer than from the time asked for until the first one of the others is there.
  const [longest] = useState(() => {
    const roomy = (min: number) => min - (min % 60) + 58;
    const wait = roomy(soonest(others) - minute(transitTime.time ?? transitRequestedAt));
    return [
      result(20, roomy(Math.floor(shortest(others) / 60) + 60) * 60, 0),
      ...(Number.isFinite(wait) && !transitTime.arriveBy ? [result(20, wait * 60, wait)] : []),
    ];
  });
  const texts = {
    gone: t("sharingGone"),
    loading: t("sharingSearching"),
    error: t("sharingUnknown"),
    ready: t("sharingNone"),
  };
  const body = (text: string) => (
    <>
      <Icon name="bike" />
      <span>
        <strong>{t("useSharing")}</strong>
        <span className="sharing-text">
          <span>{text}</span>
          {[...longest, ...Object.values(texts)].map((room) => (
            <span key={room} data-room={room} />
          ))}
        </span>
      </span>
    </>
  );
  return (
    <div className="sharing-line" role="status">
      {trips.length ? (
        <button type="button" ref={button} onClick={onOpen}>
          {body(works.length ? result(works.length, shortest(works), sooner) : texts.gone)}
          <Icon name="arrow-down" />
        </button>
      ) : (
        <p>{body(sharedPage(sharing) ? texts.loading : texts[sharing?.status ?? "ready"])}</p>
      )}
    </div>
  );
}

const panelOf = (el: Element) => el.closest(".panel-body");

/** A notice can wrap below the button at the bottom of a phone's sheet. Leave readers who moved on alone. */
function revealPageNotice(row: HTMLDivElement | null) {
  const panel = row && panelOf(row);
  if (!panel) return;
  const { top, bottom } = row.getBoundingClientRect();
  const view = panel.getBoundingClientRect();
  if (top >= view.top && top < view.bottom && bottom > view.bottom)
    panel.scrollTop += bottom - view.bottom;
}

/** How far under the top of the panel something is now. */
const belowTop = (el: Element) =>
  el.getBoundingClientRect().top - (panelOf(el)?.getBoundingClientRect().top ?? 0);

/**
 * Focuses it and scrolls the panel until it is so far under the top, or in the middle if the panel
 * got too low for that (scrollIntoView moves the page behind it too).
 */
function bringTo(el: HTMLElement | null, px: number) {
  const panel = el && panelOf(el);
  if (!panel) return;
  el.focus({ preventScroll: true });
  const room = Math.max(
    0,
    panel.getBoundingClientRect().height - el.getBoundingClientRect().height,
  );
  panel.scrollTop += belowTop(el) - (px > room ? room / 2 : px);
}

/**
 * The details of the trip selected before may go from above a card that gets selected: the panel
 * is scrolled so that the card stays under the finger. (Not every browser does that by itself.)
 */
function useHeld() {
  const held = useRef<{ card: Element; top: number }>(undefined);
  useLayoutEffect(() => {
    const { card, top = 0 } = held.current ?? {};
    held.current = undefined;
    const panel = card && panelOf(card);
    if (panel) panel.scrollTop += belowTop(card) - top;
  });
  return useCallback((card: Element) => {
    held.current = { card, top: belowTop(card) };
  }, []);
}

/** From the line above the connections to the list below them, and with Back to where one was. */
function useSharingJump() {
  const { atSharing } = useAppState();
  const dispatch = useDispatch();
  const button = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const expand = useContext(SheetExpanded);
  const bring = useCallback(
    (to: RefObject<HTMLElement | null>, px: number) => {
      if (!to.current?.closest(".collapsed")) return bringTo(to.current, px);
      // (nothing scrolls in a phone's folded sheet: open it first)
      requestAnimationFrame(() => {
        flushSync(() => expand(true));
        bringTo(to.current, px);
      });
    },
    [expand],
  );
  const jump = useCallback(() => bring(heading, 8), [bring]);
  useEffect(() => {
    if (atSharing === undefined) return;
    jump();
    // (no button: gone with the trip, or under another page)
    return () => bring(button, atSharing);
  }, [atSharing, bring, jump]);
  return {
    button,
    heading,
    open: () => {
      if (atSharing !== undefined) jump();
      else dispatch({ type: "showSharing", from: button.current ? belowTop(button.current) : 0 });
    },
  };
}

/**
 * `actions`: shown after the connections, before those with shared vehicles (which come later and
 * would push them away) and the timetable credits (the last line).
 */
export function TransitResults({ actions }: { actions?: ReactNode }) {
  const state = useAppState();
  const { rentals, transitTime, transitRequestedAt, preferredModes } = state;
  const { itineraries, selectedRoute } = rentals ?? state;
  const zoneAt = useZoneAt();
  const found = itineraries[selectedRoute];
  const { known, retry } = useLiveTrips(found, transitRequestedAt);
  const live = found && (known.get(found) ?? asFound(found, transitRequestedAt));
  const selected = live?.trip;
  const fareOf = useFares(itineraries);
  const jump = useSharingJump();
  // (in the order of the search: a delay doesn't move them)
  const order = rentals ? [...itineraries.entries()] : transitOrder(state);
  const rows = order.map(([i, it]): (typeof order)[number] => [i, known.get(it)?.trip ?? it]);
  const groupsOf = (list: typeof rows) =>
    departureGroups(
      list,
      selectedRoute,
      transitTime.arriveBy ? transitTime.time : undefined,
      fareOf,
    );
  const sharing = !rentals && state.sharing;
  const [others, shared] = sharing
    ? [rows.filter(([, it]) => !usesSharing(it)), rows.filter(([, it]) => usesSharing(it))]
    : [rows, []];
  const lists = [groupsOf(others), groupsOf(shared)] as const;
  const groups = lists.flat();
  const current = groups.find((group) => group.index === selectedRoute);
  // A search for tomorrow can also find connections that leave tonight: then every day's
  // connections get its date. Shared vehicles always leave now. The day of the search is the one
  // the time field shows.
  const place = useTimedPlace();
  const searched = transitTime.time ?? transitRequestedAt;
  const searchZone = place ? zoneAt(place.lngLat) : undefined;
  const isOtherDay = ({ trip }: Connection) =>
    !rentals && !sameDay(endsOf(trip, zoneAt)[0], [searched, searchZone]);
  // (of the first list: what comes later with shared vehicles doesn't take the note away)
  const modesMissing =
    !rentals && preferredModes.length > 0 && !others.some(([, it]) => usesPreferredMode(it, state));
  // (of the first list too, right above its button for earlier ones)
  const first = others.map(([, it]) => it);
  const inTime = first.flatMap((it) => knownChances(it)?.inTime ?? []);
  const noneInTime =
    state.transitCursors?.earlier !== undefined &&
    !first.some((it) => it.chances && !knownChances(it)) &&
    inTime.length > 0 &&
    Math.max(...inTime) < SURE &&
    !isWalkAsQuick(first);
  const list = { current, fareOf, every: frequencies(itineraries), isOtherDay, hold: useHeld() };
  const fare = selected && fareOf(selected);
  // Below the list the trip is in: a list that comes later is under them.
  const theirs = !!sharing && !!found && usesSharing(found);
  const own = lists[theirs ? 1 : 0];
  const details =
    selected && found ? (
      <div className="route-details">
        <div className="route-summary">
          <div>
            <strong>{formatDuration(selected.durationS)}</strong>
            <span className="muted">
              {" · "}
              {formatSpan(...endsOf(selected, zoneAt), undefined, own.some(isOtherDay))}
            </span>
            <WalkWarnings itinerary={selected} />
          </div>
          {current ? <JourneyDepartures group={current} compact /> : null}
        </div>
        {rentals ? null : <FollowTrip trip={selected} />}
        <ArrivalNote itinerary={selected} />
        {fare ? (
          <p className="fare-note muted small">
            <strong>{fareLabel(fare)}</strong> · {fareNote(fare)}
          </p>
        ) : null}
        {live ? <LiveStatus found={found} live={live} retry={retry} /> : null}
        <ItineraryDetails key={selected.id} itinerary={selected} fare={fare} found={found} />
      </div>
    ) : null;
  return (
    <div className="transit-results">
      {itineraries.length ? (
        <>
          {sharing ? (
            <SharingLine
              key={transitRequestedAt}
              trips={shared.map(([, it]) => it)}
              others={others.map(([, it]) => it)}
              onOpen={jump.open}
              button={jump.button}
            />
          ) : null}
          {modesMissing ? (
            <p role="status">{t(sharing ? "transitModesUnshared" : "transitModesUnavailable")}</p>
          ) : null}
          {noneInTime ? <p role="status">{t("chancesNoneInTime")}</p> : null}
          <Connections {...list} groups={lists[0]} />
          {theirs ? null : details}
        </>
      ) : null}
      {actions}
      {shared.length ? (
        <>
          <h2 className="sharing-title" ref={jump.heading} tabIndex={-1}>
            {t("useSharing")}
          </h2>
          <Connections {...list} groups={lists[1]} theirs />
          {theirs ? details : null}
        </>
      ) : null}
      {itineraries.length ? (
        <TransitAttribution timetable={!rentals} sharing={sharingCredits(itineraries)} />
      ) : null}
    </div>
  );
}
