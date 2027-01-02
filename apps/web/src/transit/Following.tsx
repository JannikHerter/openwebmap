import { useEffect, useMemo, useRef, useState } from "react";
import { formatDate, formatDateTime, formatDuration, formatTime, sameDay } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useDispatch } from "../state.tsx";
import { useTripCard } from "../ui/tripCard.ts";
import { useFares } from "./fares.ts";
import { OVER_MS, readFollowed, rememberOpen, useFollowedTrip } from "./followed.ts";
import {
  brokenAt,
  type FollowedTrip,
  followedRides,
  holdPlatforms,
  isOpen,
  type KnownWay,
  knownStill,
  type LiveRides,
  liveOf,
  overAt,
  type Ride,
  ridesOf,
  type Said,
  type Step,
  stepAt,
  timesOf,
  withLive,
} from "./following.ts";
import {
  type Chances,
  fetchChances,
  fetchFollowed,
  type TransitItinerary,
  type TransitLeg,
} from "./motis.ts";
import { sharingCredits } from "./sources.ts";
import { TransitAttribution } from "./TransitAttribution.tsx";
import { LineChip, trackLabel } from "./TransitLabels.tsx";
import {
  BookingNote,
  endsOf,
  ItineraryDetails,
  journeyTime,
  RtTime,
  TripRides,
  WalkWarnings,
} from "./TransitPanel.tsx";
import "./following.css";

interface Answer extends Omit<Awaited<ReturnType<typeof fetchFollowed>>, "rides"> {
  /** As this answer or, when it doesn't know them (another timetable), one before has them. */
  live?: LiveRides | undefined;
  /** Something else is wrong than before, and which way is best then is being worked out. */
  pending?: boolean;
  at: number;
  /** What they said when it was asked for: what it suggests is only about that. */
  said: Said | undefined;
  /** The ride they will miss by it. */
  warned: number | undefined;
  /** What is wrong: the same as before, or something else. */
  problem: string;
  /** Their trip doesn't work: what was suggested was a way out, not a better one. */
  broken: boolean;
  known?: Map<string, KnownWay> | undefined;
  knownAt?: number | undefined;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Long before they leave and when they should be there nothing is urgent. */
const AHEAD_MS = 90 * MIN;
const LATE_MS = 30 * MIN;
const SELDOM_MS = 30 * MIN;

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

/** The ways next to their trip, or instead of what is left of it. */
const waysOf = ({ plan, own }: Answer) => plan?.itineraries.slice(own ? 1 : 0) ?? [];

/** The chances of an answer are worked out again when it says something else, or after this long. */
const SAME_CHANCES_MS = 5 * MIN;
const digest = ({ live, plan, own, aboard, warned }: Answer) =>
  JSON.stringify([
    live?.rides.map((l) => [l.start, l.end, l.cancelled, l.to.cancelled]),
    plan?.itineraries.map((it) => [it.id, it.end, timesOf(it)]),
    ...[own, aboard, warned],
  ]);

/** What was known of the ways of the answer `before`, unless it was about something else. */
function stillKnown(before: Answer, next: Answer): Pick<Answer, "known" | "knownAt"> {
  const gotOff = before.aboard && !next.aboard;
  if (before.said !== next.said || (!gotOff && before.own !== next.own)) return {};
  if (!before.aboard && next.aboard) return {};
  const ways = ({ plan, own }: Answer) => ({ ways: plan?.itineraries ?? [], own });
  const known = knownStill(ways(before), before.known ?? new Map(), ways(next), gotOff);
  // (their trip works again: whether another way is better than it has to be worked out)
  if (before.broken && !next.broken)
    for (const [id, its] of known) known.set(id, { ...its, recommended: false });
  // (how sure an arrival is when nobody says how late the trains are, nobody knows)
  if (next.live?.since) for (const [id, { chances: _, ...its }] of known) known.set(id, its);
  return { known, knownAt: next.live?.since ? 0 : before.knownAt };
}

/** How the trip does, asked for every minute until it is long over. */
function useAnswer(
  { trip, query }: FollowedTrip,
  live: LiveRides | undefined,
  said: Said | undefined,
) {
  const [answer, setAnswer] = useState<Answer>();
  const [failed, setFailed] = useState(false);
  const newest = useRef<Answer>(undefined);
  /** The times known last. */
  const latest = useRef(live);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const show = (next: Answer) => {
      newest.current = next;
      latest.current = next.live;
      setAnswer(next);
    };
    let last = 0;
    let asking = false;
    const ask = async () => {
      const now = Date.now();
      const before = newest.current;
      const shown = latest.current ? withLive(trip, latest.current.rides) : trip;
      const over = overAt(shown);
      // (somebody may look at it every few seconds)
      const urgent = now > shown.start - AHEAD_MS && now < over + LATE_MS;
      if (now > over + OVER_MS || now - last < (urgent ? 20_000 : SELDOM_MS)) return;
      // (one after the other: an older answer must not come after a newer one)
      if (asking) return;
      asking = true;
      last = now;
      try {
        const question = JSON.stringify({
          ...{ query, said, start: new Date(trip.start).toISOString() },
          rides: followedRides(trip) ?? [],
          known: latest.current?.heard,
          told: {
            missed: before?.warned,
            better:
              !!before &&
              !before.broken &&
              waysOf(before).some((it) => before.known?.get(it.id)?.recommended),
          },
        });
        const { rides, ...found } = holdPlatforms(
          await fetchFollowed(question, signal),
          latest.current ? withLive(trip, latest.current.rides) : trip,
          before?.plan?.itineraries,
        );
        if (signal.aborted) return;
        setFailed(false);
        const { heard, since } = found;
        const at = Date.now();
        const live = rides ? { rides, heard, since, at } : latest.current;
        const broken = brokenAt(ridesOf(live ? withLive(trip, live.rides) : trip), {
          said,
          warned: before?.warned,
        });
        const warned = broken?.why === "missed" ? broken.ride.index : undefined;
        const problem = JSON.stringify([broken?.why, broken?.ride.index, found.own, found.aboard]);
        const next: Answer = {
          ...{ ...found, live, at, said, warned, problem },
          broken: !!broken || said?.aboard === false,
        };
        const asked = found.plan?.chances;
        // (what was known of a way holds until it is worked out again, also when that fails)
        const old = before ? stillKnown(before, next) : {};
        const { knownAt = 0 } = old;
        if (
          !asked ||
          (now - knownAt < SAME_CHANCES_MS && digest(before as Answer) === digest(next))
        ) {
          show({ ...next, ...old });
          return;
        }
        show({ ...next, ...old, pending: before?.problem !== problem || before.pending === true });
        const known = await fetchChances(asked, signal).catch(() => undefined);
        // (none: asked for again the next time)
        const newer = known ? { known, knownAt: now } : { ...old, knownAt: 0 };
        if (!signal.aborted) show({ ...next, ...newer });
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        asking = false;
      }
    };
    void ask();
    const stop = whileLooking(ask, MIN);
    return () => {
      stop();
      controller.abort();
    };
  }, [trip, query, said]);
  return { answer, failed };
}

/** (What has left meanwhile is no way any more, however old the answer is.) */
const openWays = (answer: Answer, stranded: boolean, now: number) =>
  waysOf(answer).filter((it) => isOpen(it, { ...{ aboard: answer.aboard, stranded }, now }));

/** The way to show next to the trip: a clearly better one, or how to go on when it breaks. */
function wayOf(answer: Answer, needed: boolean, now: number): TransitItinerary | undefined {
  const others = openWays(answer, needed, now);
  const best = others.find((it) => answer.known?.get(it.id)?.recommended);
  if (best || !needed || answer.pending) return best;
  return others.toSorted((a, b) => a.end - b.end)[0];
}

/** When its first vehicle leaves: the walk there before that is no waiting. */
const leavesAt = (way: TransitItinerary) => ridesOf(way)[0]?.on.start ?? way.start;

/**
 * To walk there, for who is stranded near it. Which vehicle is best may still be being worked out: when
 * one leaves soon the walk waits for that, or they would set off on foot and then see it.
 */
function walkOf(answer: Answer, now: number): TransitItinerary | undefined {
  const soon = (it: TransitItinerary) => leavesAt(it) - now <= HOUR;
  if (answer.own || (answer.pending && openWays(answer, true, now).some(soon))) return undefined;
  return answer.plan?.walk;
}

/** "There 13:20 · 95% sure by 13:50" */
function There({
  trip,
  chances,
  now,
}: {
  trip: TransitItinerary;
  chances?: Chances | undefined;
  now: number;
}) {
  const zoneAt = useZoneAt();
  const end = endsOf(trip, zoneAt)[1];
  const { sure } = chances ?? {};
  return (
    <p className="follow-there">
      <strong>{t("followThere", { time: journeyTime(end, [now, end[1]]) })}</strong>
      {sure
        ? ` · ${t(chances?.guessed ? "chancesGuess" : "chancesSure", { time: journeyTime([sure, end[1]], end) })}`
        : ""}
    </p>
  );
}

/** When and where a vehicle leaves, or one gets off it, and how long that is from now. */
function When({ leg, off = false, now }: { leg: TransitLeg; off?: boolean; now: number }) {
  const zoneAt = useZoneAt();
  const stop = off ? leg.to : leg.from;
  const at = off ? leg.end : leg.start;
  const min = Math.round((at - now) / MIN);
  const timeZone = zoneAt(stop.lngLat);
  const day = [at, timeZone] as [number, string];
  return (
    <span className="follow-when">
      {sameDay(day, [now, timeZone]) ? null : <span>{formatDate(...day)}</span>}
      <RtTime
        ms={at}
        timeZone={timeZone}
        delayMin={off ? leg.arrivalDelayMin : leg.departureDelayMin}
        realTime={(off ? leg.arrivalLive : leg.departureLive) ?? leg.realTime}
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
          {t("followLeave", { time: today(first.start, zoneAt(first.from.lngLat), now) })}
        </p>
      ) : null}
    </>
  );
}

/** Another way: where to get off, for who sits in its first vehicle, and what to take then. */
function WayOn({ trip, aboard, now }: { trip: TransitItinerary; aboard: boolean; now: number }) {
  const ride = aboard ? ridesOf(trip)[0] : undefined;
  const legs = ride ? trip.legs.slice(trip.legs.indexOf(ride.off) + 1) : trip.legs;
  const walk = legs.reduce((sum, l) => sum + l.durationS, 0);
  return (
    <>
      {ride && ride.off.end > now - MIN ? (
        <NextStep trip={trip} step={{ kind: "alight", ride }} now={now} />
      ) : null}
      {legs.some((l) => l.kind === "transit") ? (
        <div className="leg-stops">
          <TripRides trip={{ ...trip, legs }} day={now} />
        </div>
      ) : walk ? (
        <p className="follow-then">{t("walkFor", { duration: formatDuration(walk) })}</p>
      ) : null}
      <BookingNote legs={legs} />
      <WalkWarnings itinerary={trip} />
    </>
  );
}

/** A time, with its date when that isn't today there. */
const today = (at: number, zone: string, now: number) => journeyTime([at, zone], [now, zone]);

const nameOf = ({ on }: Ride) => on.line ?? on.headsign ?? on.to.name;

/**
 * Somebody's trip while it runs: the next step in large, then when they are there, and another way only
 * when they need one. By the clock: nobody has to share where they are.
 */
export function Following(followed: FollowedTrip) {
  const { trip, query } = followed;
  const dispatch = useDispatch();
  const beside = useTripCard();
  const zoneAt = useZoneAt();
  const fareOf = useFares(useMemo(() => [trip], [trip]));
  const [kept, keep] = useFollowedTrip();
  const ended = useRef(false);
  /** The trip that this page has kept. */
  const mine = useRef<string>(undefined);
  // the next step first, however far down the button to get here was
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.closest(".panel-body")?.scrollTo(0, 0);
    rememberOpen(true);
    return () => rememberOpen(false);
  }, []);
  // (this page may have been closed for another one since they said it)
  const [before] = useState(kept?.trip.id === trip.id ? kept : followed);
  const [said, setSaid] = useState(before.said);
  const now = useNow();
  const { answer, failed } = useAnswer(followed, before.live, said);
  /** What it suggests is about what they say now. */
  const current = answer?.said === said ? answer : undefined;
  // (without an answer yet: as they were when this page was open last)
  const live = answer ? answer.live : before.live;
  const shown = live ? withLive(trip, live.rides) : trip;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only for what is kept
  useEffect(() => {
    // (an answer may still come while the page closes, or when they have ended it in another tab)
    if (ended.current || (mine.current === trip.id && readFollowed()?.trip.id !== trip.id)) return;
    mine.current = trip.id;
    keep({ trip, query, said, live, end: overAt(shown) });
  }, [trip, query, said, live]);
  const rides = ridesOf(shown);
  const known = { said, warned: answer?.warned };
  const step = stepAt(rides, now, known);
  const broken = brokenAt(rides, known);
  const notOn = said?.aboard === false && step.kind === "board" ? step.ride : undefined;
  // it is only late: they wait for it, and the clock knows again when it leaves
  const late = !!notOn && !!current && notOn.on.start > now;
  useEffect(() => {
    if (late) setSaid(undefined);
  }, [late]);
  const missed = late ? undefined : notOn;
  const lost = missed ?? broken?.ride;
  /** The vehicle they wait for or sit in is the one that doesn't work. */
  const stuck = step.kind !== "walk" && lost === step.ride;
  const way = step.kind === "walk" || !current ? undefined : wayOf(current, !!lost, now);
  // (next to the vehicles, however soon they are: it is later with each minute that one waits, so
  // the best of the two would change on the way there)
  const walk = lost && current ? walkOf(current, now) : undefined;
  // Tomorrow's first train isn't what to do now.
  const walkFirst = !!walk && !!way && leavesAt(way) - now > HOUR;
  /** (Without a connection the answer is from a while ago, and they may still be where they were.) */
  const walkEnd = Math.max(walk?.end ?? 0, now + (walk?.durationS ?? 0) * 1000);
  const own = current?.own ? current.plan?.itineraries[0] : undefined;
  const chancesOf = (it: TransitItinerary | undefined) => it && current?.known?.get(it.id)?.chances;
  // They may be in it all the same: it waited, they ran, or what is reported isn't true.
  const early = broken?.why === "missed" ? 2 * MIN : 0;
  const gone = broken && broken.why !== "skipped" && broken.ride.on.start - early <= now;
  const maybeOn = notOn ?? (stuck && step.kind === "board" && gone ? step.ride : undefined);
  const problem = missed
    ? t("followMissed", { line: nameOf(missed) })
    : broken?.why === "cancelled"
      ? t("followCancelled", { line: nameOf(broken.ride) })
      : broken?.why === "skipped"
        ? t("followSkips", { line: nameOf(broken.ride), stop: broken.ride.off.to.name })
        : broken
          ? t("followMissing", { line: nameOf(broken.ride), stop: broken.ride.on.from.name })
          : t("followBetter");
  // How old the times are, where they aren't of now
  const heardAt = live?.since ?? live?.at ?? now;
  const time = sameDay([heardAt], [now]) ? formatTime(heardAt) : formatDateTime(heardAt);
  const isOld = !!answer && (!!live?.since || live?.at !== answer.at);
  const hint =
    failed || isOld
      ? !live
        ? t("followTimetable")
        : t(failed ? "followStale" : "followHeld", { time })
      : null;
  // above what they were told before when that doesn't work any more
  const walkLine = walk ? (
    <p className="follow-walk">
      {t("walkFor", { duration: formatDuration(walk.durationS) })} ·{" "}
      {t("followThere", { time: today(walkEnd, endsOf(walk, zoneAt)[1][1], now) })}
    </p>
  ) : null;
  const otherWay =
    lost || way ? (
      <div className="follow-way">
        <h2 role="alert">{problem}</h2>
        {walkFirst ? walkLine : null}
        {way ? (
          <>
            <WayOn trip={way} aboard={current?.aboard === true} now={now} />
            <There trip={way} chances={chancesOf(way)} now={now} />
            <button
              type="button"
              className="action primary"
              onClick={() => {
                const params = new URLSearchParams(query);
                // (from where this way starts)
                const [lng, lat] = way.legs[0]?.from.lngLat ?? [];
                if (lat !== undefined) params.set("fromPlace", `${lat},${lng}`);
                // (it starts in the vehicle they sit in, whatever is reported about that)
                const inIt = current?.aboard ? { said: { ride: 0, aboard: true } } : {};
                const live = liveOf(way, current?.since ?? current?.at ?? now);
                dispatch({
                  ...{ type: "followTrip", trip: way, query: params.toString(), live, ...inIt },
                });
              }}
            >
              {t("followTakeWay")}
            </button>
          </>
        ) : current && !current.pending && !walk && !waysOf(current).length ? (
          <p>{t("followNone")}</p>
        ) : null}
        {walkFirst ? null : walkLine}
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
      {stuck ? null : <There trip={shown} chances={chancesOf(own)} now={now} />}
      <div className="follow-actions">
        {maybeOn ? (
          <button
            type="button"
            className="action"
            onClick={() => setSaid({ ride: maybeOn.index, aboard: true })}
          >
            {t("followOn", { line: nameOf(maybeOn) })}
          </button>
        ) : step.kind === "alight" && !stuck ? (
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
            ended.current = true;
            keep(null);
            // (Back would only close the card of a place beside it)
            if (beside) dispatch({ type: "endTrip" });
            else window.history.back();
          }}
        >
          {t("followEnd")}
        </button>
      </div>
      {hint ? <p className="hint">{hint}</p> : null}
      <ItineraryDetails itinerary={shown} fare={fareOf(shown)} found={shown} />
      <TransitAttribution timetable sharing={sharingCredits([shown])} />
    </section>
  );
}
