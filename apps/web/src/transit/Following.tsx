import { useEffect, useRef, useState } from "react";
import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { type AppState, useDispatch } from "../state.tsx";
import { OVER_MS, rememberOpen, useFollowedTrip } from "./followed.ts";
import {
  brokenAt,
  followedRides,
  type Ride,
  ridesOf,
  type Said,
  type Step,
  stepAt,
  withLive,
} from "./following.ts";
import {
  type Chances,
  fetchChances,
  fetchFollowed,
  type TransitItinerary,
  type TransitLeg,
  type TripChances,
} from "./motis.ts";
import {
  endsOf,
  ItineraryDetails,
  journeyTime,
  LineChip,
  RtTime,
  TransitAttribution,
  TripRides,
  trackLabel,
} from "./TransitPanel.tsx";
import "./following.css";

type Followed = NonNullable<AppState["following"]>;
type Answer = Awaited<ReturnType<typeof fetchFollowed>> & {
  at: number;
  known?: Map<string, TripChances> | undefined;
};

const MIN = 60_000;

/** Runs `look` every `ms` and when somebody comes back to the page, not while nobody looks. */
function whileLooking(look: () => void, ms: number) {
  const seen = () => void (document.hidden || look());
  const timer = setInterval(seen, ms);
  document.addEventListener("visibilitychange", seen);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", seen);
  };
}

function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => whileLooking(() => setNow(Date.now()), 10_000), []);
  return now;
}

/** How the trip does, asked for every minute until `over`. */
function useAnswer(question: string, over: number) {
  const [answer, setAnswer] = useState<Answer>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let first = true;
    let last = 0;
    const ask = async () => {
      const now = Date.now();
      // (somebody may look at it every few seconds)
      if (now > over || now - last < 20_000) return;
      last = now;
      try {
        const found: Answer = { ...(await fetchFollowed(question, signal)), at: Date.now() };
        if (signal.aborted) return;
        setFailed(false);
        // (a later one waits for the chances: what is suggested must not come and go)
        if (first) setAnswer(found);
        first = false;
        const asked = found.plan?.chances;
        const known = asked && (await fetchChances(asked, signal).catch(() => undefined));
        if (!signal.aborted) setAnswer({ ...found, known });
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    };
    void ask();
    const stop = whileLooking(ask, MIN);
    return () => {
      stop();
      controller.abort();
    };
  }, [question, over]);
  return { answer, failed };
}

/** The way to show next to the trip: a clearly better one, or how to go on when it breaks. */
function wayOf({ plan, own, known }: Answer, needed: boolean): TransitItinerary | undefined {
  const ways = plan?.itineraries ?? [];
  const others = own ? ways.slice(1) : ways;
  const best = others.find((it) => known?.get(it.id)?.recommended);
  if (best || !needed) return best;
  return others.toSorted((a, b) => a.end - b.end)[0];
}

/** "There 13:20 · 95% sure by 13:50" */
function There({ trip, chances }: { trip: TransitItinerary; chances?: Chances | undefined }) {
  const zoneAt = useZoneAt();
  const end = endsOf(trip, zoneAt)[1];
  const { sure } = chances ?? {};
  return (
    <p className="follow-there">
      <strong>{t("followThere", { time: formatTime(...end) })}</strong>
      {sure ? ` · ${t("chancesSure", { time: journeyTime([sure, end[1]], end) })}` : ""}
      {sure && chances?.guessed ? ` · ${t("chancesGuess")}` : ""}
    </p>
  );
}

/** When and where a vehicle leaves, or one gets off it, and how long that is from now. */
function When({ leg, off = false, now }: { leg: TransitLeg; off?: boolean; now: number }) {
  const zoneAt = useZoneAt();
  const stop = off ? leg.to : leg.from;
  const at = off ? leg.end : leg.start;
  const min = Math.round((at - now) / MIN);
  return (
    <span className="follow-when">
      <RtTime
        ms={at}
        timeZone={zoneAt(stop.lngLat)}
        delayMin={off ? leg.arrivalDelayMin : leg.departureDelayMin}
        realTime={leg.realTime}
      />
      {stop.track ? (
        <span className={stop.trackChanged ? "track changed" : "track"}>
          {trackLabel(stop.track, leg.vehicle)}
        </span>
      ) : null}
      {min < 60 ? (
        <span className="muted">{min > 0 ? t("inMinutes", { min }) : t("nowLabel")}</span>
      ) : null}
    </span>
  );
}

function Then({ ride, now }: { ride: Ride; now: number }) {
  return (
    <p className="follow-then">
      {t("followThen")} <LineChip leg={ride.on} />
      {ride.on.headsign ? <bdi className="headsign">{ride.on.headsign}</bdi> : null}
      <When leg={ride.on} now={now} />
    </p>
  );
}

/** What to do now on `trip`: where to get off or what to take, and what comes then. */
function NextStep({
  trip,
  step,
  lost,
  now,
}: {
  trip: TransitItinerary;
  step: Step;
  lost?: Ride | undefined;
  now: number;
}) {
  const zoneAt = useZoneAt();
  if (step.kind === "walk") return <p className="follow-where">{t("followWalk")}</p>;
  const first = trip.legs[0];
  const off = step.kind === "alight";
  const leg = off ? step.ride.off : step.ride.on;
  return (
    <>
      {/* (read out when the step changes, not every minute) */}
      <div role="status">
        <p className="follow-what">
          {off ? (
            t("followGetOff")
          ) : (
            <>
              {t("followTake")} <LineChip leg={leg} />
              {leg.headsign ? <bdi>{leg.headsign}</bdi> : null}
            </>
          )}
        </p>
        <p className="follow-where">
          <bdi>{off ? leg.to.name : leg.from.name}</bdi>
        </p>
      </div>
      <When leg={leg} off={off} now={now} />
      {off && step.next && step.next !== lost ? <Then ride={step.next} now={now} /> : null}
      {first && first.kind !== "transit" && now < first.start ? (
        <p className="follow-then">
          {t("followLeave", { time: formatTime(first.start, zoneAt(first.from.lngLat)) })}
        </p>
      ) : null}
    </>
  );
}

/** Another way: where to get off, for who sits in its first vehicle, and what to take then. */
function WayOn({ trip, now }: { trip: TransitItinerary; now: number }) {
  const zoneAt = useZoneAt();
  const step = stepAt(ridesOf(trip), now);
  const aboard = step.kind === "alight" ? step.ride : undefined;
  const legs = aboard ? trip.legs.slice(trip.legs.indexOf(aboard.off) + 1) : trip.legs;
  return (
    <>
      {aboard ? <NextStep trip={trip} step={{ kind: "alight", ride: aboard }} now={now} /> : null}
      <div className="leg-stops">
        <TripRides trip={{ ...trip, legs }} day={endsOf(trip, zoneAt)[1]} />
      </div>
    </>
  );
}

const nameOf = ({ on }: Ride) => on.line ?? on.headsign ?? on.to.name;

/**
 * Somebody's trip while it runs: the next step in large, then when they are there, and another way only
 * when they need one. By the clock: nobody has to share where they are.
 */
export function Following({ trip, query }: Followed) {
  const dispatch = useDispatch();
  const [, keep] = useFollowedTrip();
  // biome-ignore lint/correctness/useExhaustiveDependencies: only for another trip
  useEffect(() => keep({ trip, query }), [trip, query]);
  // the next step first, however far down the button to get here was
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.closest(".panel-body")?.scrollTo(0, 0);
    rememberOpen(true);
    return () => rememberOpen(false);
  }, []);
  const [said, setSaid] = useState<Said>();
  const now = useNow();
  const { answer, failed } = useAnswer(
    JSON.stringify({ query, rides: followedRides(trip) ?? [], said }),
    trip.end + OVER_MS,
  );
  const shown = answer?.rides ? withLive(trip, answer.rides) : trip;
  const rides = ridesOf(shown);
  const step = stepAt(rides, now, said);
  const broken = brokenAt(rides);
  const missed = said?.aboard === false && step.kind === "board" ? step.ride : undefined;
  const lost = missed ?? broken?.ride;
  /** The next vehicle is the one they can't take. */
  const stuck = step.kind === "board" && lost === step.ride;
  const way = step.kind === "walk" || !answer ? undefined : wayOf(answer, !!lost);
  const own = answer?.own ? answer.plan?.itineraries[0] : undefined;
  const chancesOf = (it: TransitItinerary | undefined) => it && answer?.known?.get(it.id)?.chances;
  const problem = missed
    ? t("followMissed", { line: nameOf(missed) })
    : broken?.why === "cancelled"
      ? t("followCancelled", { line: nameOf(broken.ride) })
      : broken
        ? t("followMissing", { line: nameOf(broken.ride), stop: broken.ride.on.from.name })
        : t("followBetter");
  // above what they were told before when that doesn't work any more
  const otherWay =
    lost || way ? (
      <div className="follow-way">
        <h2 role="alert">{problem}</h2>
        {way ? (
          <>
            <WayOn trip={way} now={now} />
            <There trip={way} chances={chancesOf(way)} />
            <button
              type="button"
              className="action primary"
              onClick={() => {
                const params = new URLSearchParams(query);
                // (from where this way starts)
                const [lng, lat] = way.legs[0]?.from.lngLat ?? [];
                if (lat !== undefined) params.set("fromPlace", `${lat},${lng}`);
                dispatch({ type: "followTrip", trip: way, query: params.toString() });
              }}
            >
              {t("followTakeWay")}
            </button>
          </>
        ) : answer ? (
          <p>{t("followNone")}</p>
        ) : null}
      </div>
    ) : null;
  return (
    <section ref={section} className="following" aria-label={t("followTitle")}>
      {lost ? otherWay : null}
      {stuck ? null : (
        <div className="follow-step">
          <NextStep trip={shown} step={step} lost={lost} now={now} />
        </div>
      )}
      {lost ? null : otherWay}
      {stuck ? null : <There trip={shown} chances={chancesOf(own)} />}
      <div className="follow-actions">
        {said ? (
          <button type="button" className="action" onClick={() => setSaid(undefined)}>
            {t("followOn")}
          </button>
        ) : step.kind === "alight" ? (
          <button
            type="button"
            className="action"
            onClick={() => setSaid({ ride: step.ride.index, aboard: false })}
          >
            {t("followNotOn")}
          </button>
        ) : null}
        <button
          type="button"
          className="action"
          onClick={() => {
            keep(null);
            window.history.back();
          }}
        >
          {t("followEnd")}
        </button>
      </div>
      {failed && answer ? (
        <p className="hint">{t("followStale", { time: formatTime(answer.at) })}</p>
      ) : failed || (answer && !answer.rides) ? (
        <p className="hint">{t("followTimetable")}</p>
      ) : null}
      <ItineraryDetails itinerary={shown} />
      <TransitAttribution timetable sharing={false} />
    </section>
  );
}
