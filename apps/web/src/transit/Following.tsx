import { useEffect, useRef, useState } from "react";
import { formatDuration, formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useDispatch } from "../state.tsx";
import { useTripCard } from "../ui/tripCard.ts";
import { OVER_MS, rememberOpen, useFollowedTrip } from "./followed.ts";
import {
  brokenAt,
  type FollowedTrip,
  followedRides,
  holdPlatforms,
  isOpen,
  knownStill,
  type Ride,
  ridesOf,
  type Said,
  type Step,
  stepAt,
  withLive,
  withPlatforms,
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

interface Answer extends Awaited<ReturnType<typeof fetchFollowed>> {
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
  known?: Map<string, TripChances> | undefined;
  knownAt?: number | undefined;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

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
const digest = ({ rides, plan, own, aboard, warned }: Answer) =>
  JSON.stringify([
    rides?.map((l) => [l.start, l.end, l.cancelled, l.to.cancelled]),
    plan?.itineraries.map((it) => [it.id, it.end]),
    ...[own, aboard, warned],
  ]);

/** What was known of the ways of the answer `before`, unless it was about something else. */
function stillKnown(before: Answer, next: Answer): Pick<Answer, "known" | "knownAt"> {
  const gotOff = before.aboard && !next.aboard;
  if (before.said !== next.said || (!gotOff && before.own !== next.own)) return {};
  if (!before.aboard && next.aboard) return {};
  const [old, ways] = [before.plan?.itineraries ?? [], next.plan?.itineraries ?? []];
  const known = knownStill(old, before.known ?? new Map(), ways, gotOff);
  // (their trip works again: whether another way is better than it has to be worked out)
  if (before.broken && !next.broken)
    for (const [id, its] of known) known.set(id, { ...its, recommended: false });
  return { known, knownAt: before.knownAt };
}

/** How the trip does, asked for every minute until it is long over. */
function useAnswer({ trip, query }: FollowedTrip, said: Said | undefined) {
  const [answer, setAnswer] = useState<Answer>();
  const [failed, setFailed] = useState(false);
  const newest = useRef<Answer>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const show = (next: Answer) => {
      newest.current = next;
      setAnswer(next);
    };
    let last = 0;
    let asking = false;
    const ask = async () => {
      const now = Date.now();
      const before = newest.current;
      const { end } = before?.rides ? withLive(trip, before.rides) : trip;
      // (somebody may look at it every few seconds)
      if (now > Math.max(end, trip.end) + OVER_MS || now - last < 20_000) return;
      // (one after the other: an older answer must not come after a newer one)
      if (asking) return;
      asking = true;
      last = now;
      try {
        const question = JSON.stringify({
          ...{ query, said, start: new Date(trip.start).toISOString() },
          rides: followedRides(trip) ?? [],
          told: {
            missed: before?.warned,
            better:
              !!before &&
              !before.broken &&
              waysOf(before).some((it) => before.known?.get(it.id)?.recommended),
          },
        });
        const found = holdPlatforms(
          await fetchFollowed(question, signal),
          before?.rides ? withLive(trip, before.rides) : trip,
          before?.plan?.itineraries,
        );
        if (signal.aborted) return;
        setFailed(false);
        const live = ridesOf(found.rides ? withLive(trip, found.rides) : trip);
        const broken = brokenAt(live, { said, warned: before?.warned });
        const warned = broken?.why === "missed" ? broken.ride.index : undefined;
        const problem = JSON.stringify([broken?.why, broken?.ride.index, found.own, found.aboard]);
        const next: Answer = {
          ...{ ...found, at: Date.now(), said, warned, problem },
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
        const latest = known ? { known, knownAt: now } : { ...old, knownAt: 0 };
        if (!signal.aborted) show({ ...next, ...latest });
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

/**
 * To walk there, for who is stranded near it. Which vehicle is best may still be being worked out: when
 * one leaves soon the walk waits for that, or they would set off on foot and then see it.
 */
function walkOf(answer: Answer, now: number): TransitItinerary | undefined {
  const soon = (it: TransitItinerary) => it.start - now <= HOUR;
  if (answer.own || (answer.pending && openWays(answer, true, now).some(soon))) return undefined;
  return answer.plan?.walk;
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
function WayOn({ trip, aboard, now }: { trip: TransitItinerary; aboard: boolean; now: number }) {
  const zoneAt = useZoneAt();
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
          <TripRides trip={{ ...trip, legs }} day={endsOf(trip, zoneAt)[1]} />
        </div>
      ) : walk ? (
        <p className="follow-then">{t("walkFor", { duration: formatDuration(walk) })}</p>
      ) : null}
    </>
  );
}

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
  const [kept, keep] = useFollowedTrip();
  const ended = useRef(false);
  // the next step first, however far down the button to get here was
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.closest(".panel-body")?.scrollTo(0, 0);
    rememberOpen(true);
    return () => rememberOpen(false);
  }, []);
  // (this page may have been closed for another one since they said it)
  const [said, setSaid] = useState((kept?.trip.id === trip.id ? kept : followed).said);
  const now = useNow();
  const { answer, failed } = useAnswer(followed, said);
  /** What it suggests is about what they say now. */
  const current = answer?.said === said ? answer : undefined;
  const shown = answer?.rides ? withLive(trip, answer.rides) : trip;
  const { end } = shown;
  const platforms = shown.legs.map((leg) => leg.from.trackChanged && leg.from.track).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: only for what is kept
  useEffect(() => {
    // (an answer may still come while the page closes)
    if (!ended.current) keep({ trip: withPlatforms(trip, shown), query, said, end });
  }, [trip, query, said, end, platforms]);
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
  const walkFirst = !!walk && !!way && way.start - now > HOUR;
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
  // above what they were told before when that doesn't work any more
  const walkLine = walk ? (
    <p className="follow-walk">
      {t("walkFor", { duration: formatDuration(walk.durationS) })} ·{" "}
      {t("followThere", { time: formatTime(walkEnd, endsOf(walk, zoneAt)[1][1]) })}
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
            <There trip={way} chances={chancesOf(way)} />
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
                dispatch({ type: "followTrip", trip: way, query: params.toString(), ...inIt });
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
      {stuck ? null : <There trip={shown} chances={chancesOf(own)} />}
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
