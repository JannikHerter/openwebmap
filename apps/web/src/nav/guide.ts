import type { TrafficEvent } from "@openwebmap/shared";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { routeChoices } from "../directions/alternatives.ts";
import { stopShapeIndices } from "../directions/routeDetails.ts";
import { fetchLiveTimeS } from "../directions/routeTraffic.ts";
import { fetchLiveRoute, isArrival, type Maneuver, type Route } from "../directions/valhalla.ts";
import { timesAhead, waits } from "../directions/visits.ts";
import { loadedNav } from "../engine/core.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { cumulative, type LngLat, type Snap } from "../lib/geo.ts";
import { speechLanguage, t, tSpeech } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { type AppState, useDispatch } from "../state.tsx";
import { eventTitle } from "../traffic/labels.ts";
import { Drive, type DriveAnswer, type DriveEvent, type DriveFix, type Speech } from "./drive.ts";
import { turnExtent } from "./drive3d.ts";
import type { GpsProblem } from "./gps.ts";
import type { OldRoute } from "./oldRoute.ts";
import { speak } from "./voice.ts";
import { spokenInstruction, withDistance, withLandmark, withOneLanguage } from "./wording.ts";

export const RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
/** How often a faster way is looked for (sooner in the simulation, to try it out). */
export const FASTER_CHECK_MS = 180_000;
export const FASTER_CHECK_SIMULATED_MS = 20_000;
/** How long "Faster route found" stays on the screen: time to read it and to go back. */
export const FASTER_NOTICE_MS = 30_000;
/** After "taking a faster route", the next turn waits its turn to be said instead of cutting in. */
export const NOTICE_SPEECH_MS = 8_000;
/** A direction of travel is one from this speed on (the shared rules have the same). */
const HEADING_MIN_MPS = 3;
/** After a way round a closure was turned down for its turn-off being too close: ask again soon. */
export const CLOSURE_RECHECK_MS = 30_000;

export interface Fix extends DriveFix {
  takenMs: number;
}

/** Only these fields guide the drive. A later comparison route and road labels mustn't
 * restart the camera, reset arrival or announce the same turn again. */
export type Guidance = Pick<
  Route,
  | "id"
  | "shape"
  | "maneuvers"
  | "timeS"
  | "legTimesS"
  | "lengthM"
  | "costing"
  | "mph"
  | "departAt"
  | "timeRestricted"
  | "passesClosure"
  | "trafficIncomplete"
>;

/** Where a drive is, for the rules that take it over. */
export interface Handover {
  shape: LngLat[] | undefined;
  /** How many stops of that route are behind. */
  reached: number;
  /** … and how many more, if the driver says so (`DriveAnswer`). */
  held: number;
  /** The next ones on the way, if the car may have been there without a position. */
  maybe: Place[];
  fix: Fix | undefined;
  /** The route is one asked from where the car was. */
  fromHere: boolean;
  /** Where along it the car was last, if that is sure. */
  alongM: number | undefined;
  arrived: boolean;
}

type Visits = Parameters<typeof timesAhead>[2];

export interface GuideInput
  extends Pick<AppState, "waypoints" | "routes" | "selectedRoute" | "routeStatus" | "options"> {
  route: Guidance | undefined;
  /** How far the route ends from the destination, if that is worth telling. */
  endsShortM: number | undefined;
  /** The stay at each of the waypoints, charging included. */
  visits: Visits;
  /** The last position. */
  fix: Fix | undefined;
  /** The reports on the route. */
  incidents: TrafficEvent[];
  gpsProblem: GpsProblem | undefined;
  simulate: boolean;
  motorised: boolean;
  mode: Speech["mode"];
  voice: SpeechSynthesisVoice | undefined;
  /** A landmark at the next turn, for what is said there. */
  landmark: RefObject<string | undefined>;
  /** … at any turn. */
  landmarkAt: (maneuver: number) => string | undefined;
  /** The drive began with the shared rules, up to here. */
  handover: Handover | undefined;
  /** The shared rules can't go on. */
  onBroken: (at: Handover) => void;
}

/** Where the car is on its route, and what comes next. */
export interface Progress {
  snap: Snap;
  next: Maneuver | undefined;
  /** -1 behind the last one. */
  nextIndex: number;
  /** The one after it, for "then …". */
  after: Maneuver | undefined;
  distanceToNext: number;
  /** Metres since the road after the last turn was reached; negative in the turn itself. */
  sinceTurn: number;
  /** The turn the car is in. */
  turning: Maneuver | undefined;
  remainingM: number;
  remainingS: number;
  /** Of the route at the position. */
  bearing: number;
}

export interface Guide {
  /** A position; only the shared rules need to be told. */
  onFix?: (fix: Fix) => void;
  progress: Progress | undefined;
  /** Where along the route each stop is. */
  stops: Array<number | undefined>;
  /** How many of them are reached. */
  reached: () => number;
  /** … and how many after them the route has behind it, though the car may not have been there. */
  held: number;
  /** "Were you at the bakery?": a stop the car may have been at without a position. */
  question: Place | undefined;
  /** Until the answer it stays in the trip. */
  answerStop: (visited: boolean) => void;
  /** The nearest traffic report ahead. */
  ahead: { event: TrafficEvent; aheadM: number } | undefined;
  /** Stays so on the route it was reached on. */
  arrived: boolean;
  /** The route asked for is the way to a trip planned from elsewhere, not a detour. */
  toTrip: boolean;
  /** `old`: the route it took the place of (none when that one is closed ahead). */
  faster: { savingS: number; until: number; old?: OldRoute | undefined } | undefined;
  /** Goes on with another route from here; `among`: the routes it was chosen from. */
  take: (waypoints: Array<Place | null>, route: Route, among?: Route[]) => void;
}

/** What the screen shows of a turn, from where the car is. */
export function progressAt(
  route: Pick<Guidance, "shape" | "maneuvers">,
  cum: number[],
  at: NonNullable<DriveAnswer["progress"]>,
): Progress {
  const { maneuvers, shape } = route;
  const { snap, nextIndex, distanceToNext, remainingM, remainingS, bearing } = at;
  const next = maneuvers[nextIndex] ?? maneuvers[maneuvers.length - 1];
  const previous = maneuvers[nextIndex - 1];
  const lastTurn = previous && nextIndex > 1 && !isArrival(previous.type) ? previous : undefined;
  const tip = lastTurn && turnExtent(shape, cum, lastTurn, next?.beginShapeIndex)?.tip;
  return {
    snap,
    next,
    nextIndex,
    after: nextIndex >= 0 ? maneuvers[nextIndex + 1] : undefined,
    distanceToNext,
    sinceTurn: tip === undefined ? Number.POSITIVE_INFINITY : snap.alongM - tip,
    turning: tip !== undefined && snap.alongM < tip ? lastTurn : undefined,
    remainingM,
    remainingS,
    bearing,
  };
}

const placeHere = (lngLat: LngLat): Place => ({
  id: "my-location",
  name: t("myLocation"),
  lngLat,
  isMyLocation: true,
});

/** Where the car is, and where it is heading (while it drives: standing, a phone says little). */
const carHere = ({ lngLat, bearingDeg, speedMps = 0 }: Fix): Place => ({
  ...placeHere(lngLat),
  ...(bearingDeg !== undefined && speedMps >= HEADING_MIN_MPS ? { headingDeg: bearingDeg } : {}),
});

/** The trip from here when `reached` of its stops are behind: those still ahead and the destination. */
export function tripFrom(
  here: Place,
  waypoints: Array<Place | null>,
  reached: number,
): Array<Place | null> {
  if (waypoints.length < 2) return [here, waypoints[waypoints.length - 1] ?? null];
  return [here, ...waypoints.slice(1, -1).slice(reached), waypoints[waypoints.length - 1] ?? null];
}

/** Seconds to stay here, at each stop still ahead and at the end. */
export const waitsAhead = (route: Guidance, visits: Visits, reached: number, remainingS: number) =>
  waits(timesAhead(remainingS, route.legTimesS ?? [], visits, reached, Date.now()));

/** What is said at the end of the route. */
export const arrivalText = ({
  endsShortM,
  formatSpokenDistance,
}: Pick<GuideInput, "endsShortM"> & { formatSpokenDistance: (m: number) => string }) =>
  endsShortM === undefined
    ? tSpeech("arrived")
    : tSpeech("routeEndsShort", { distance: formatSpokenDistance(endsShortM) });

/** Something is being said right now (or the browser can't tell). */
const speaking = () => typeof speechSynthesis !== "undefined" && speechSynthesis.speaking;

/** What the voice says of a report ahead. `closed`: it may call the road closed. */
export function reportAhead(report: TrafficEvent, closed: boolean, distance: string): string {
  if (!closed) return tSpeech("trafficAhead", { what: eventTitle(report, tSpeech), distance });
  return report.road
    ? tSpeech("roadClosedAheadOn", { road: report.road, distance })
    : tSpeech("roadClosedAhead", { distance });
}

/** What the rules said last, and the route and reports it was about. */
interface Seen {
  shape: LngLat[];
  progress: DriveAnswer["progress"];
  ahead: Guide["ahead"];
  held: number;
  question: Place | undefined;
}

/**
 * A drive with the rules the Android app has too (engine/crates/owm-core/src/nav): they are told each
 * position and say what to do; here is what it sounds like, and where new routes come from.
 */
export function useGuide(input: GuideInput): Guide {
  const { route, waypoints, routeStatus, incidents, simulate, motorised, mode, voice } = input;
  const { formatSpokenDistance, units } = useDistances();
  const dispatch = useDispatch();
  const now = useRef({ ...input, formatSpokenDistance, units });
  now.current = { ...input, formatSpokenDistance, units };

  const drive = useRef<{ rules: Drive; shape: LngLat[] } | undefined>(undefined);
  const reports = useRef<TrafficEvent[]>([]);
  const last = useRef<DriveAnswer["progress"]>(undefined);
  const reached = useRef(0);
  /** The next stops, as far as the driver is asked about them, and how many the route has behind it. */
  const doubt = useRef<{ held: number; places: Place[] }>({ held: 0, places: [] });
  const [seen, setSeen] = useState<Seen>();
  const [stops, setStops] = useState<Array<number | undefined>>([]);
  // the route on which the destination was reached: from then on it stays reached, with no more
  // route work, so the walk to the door doesn't bring the turns back (nor take away the question
  // how it was)
  const [arrivedOn, setArrivedOn] = useState<LngLat[]>();
  const arrived = useRef<LngLat[]>(undefined);
  const [toTrip, setToTrip] = useState(false);
  const [faster, setFaster] = useState<Guide["faster"]>();
  /** Until then a turn prompt is queued behind what is being said. */
  const queueTurnsUntil = useRef(0);
  /** The route is one asked from where the car was, not the planned trip's. */
  const fromHere = useRef(false);
  /** Where along the route the car was last, as the rules know it. */
  const lastM = useRef<number>(undefined);
  /** A new route is asked for: the trip before, which holds again if the car comes back to it. */
  const asked = useRef<
    | { waypoints: Array<Place | null>; routes: Route[]; selected: number; reached: number }
    | undefined
  >(undefined);

  const say = useCallback(
    (text: string | undefined, how: { alert?: boolean; interrupt?: boolean } = {}) =>
      speak(text, now.current, how),
    [],
  );
  const speech = useCallback(
    (): Speech => ({
      mode: now.current.mode,
      // (while a new route is asked for, what is due on the one before stays due)
      ready: !!now.current.voice && now.current.routeStatus === "ready",
      speaking: speaking(),
      now: Date.now(),
    }),
    [],
  );

  const askFrom = useCallback(
    (fix: Fix) => {
      const { waypoints, routes, selectedRoute } = now.current;
      const before = asked.current ?? { waypoints, routes, selected: selectedRoute };
      const trip = before.waypoints;
      asked.current = { ...before, reached: reached.current };
      fromHere.current = true;
      dispatch({ type: "reroute", waypoints: tripFrom(carHere(fix), trip, reached.current) });
    },
    [dispatch],
  );
  /** Asks again if a stop was reached while the router worked: its answer would go back to it. */
  const askAgain = useCallback((): boolean => {
    const { fix } = now.current;
    if (!fix || !asked.current || asked.current.reached >= reached.current) return false;
    askFrom(fix);
    return true;
  }, [askFrom]);

  /** The stops still to come on the trip that the rules count. */
  const toCome = useCallback(
    () => (asked.current?.waypoints ?? now.current.waypoints).slice(1, -1).slice(reached.current),
    [],
  );

  /** Asks the rules. A mistake of ours in there hands the drive over to the old ones. */
  const attempt = useCallback(
    <T>(ask: () => T): T | undefined => {
      try {
        return ask();
      } catch (error) {
        console.error(error);
        const shape = drive.current?.shape;
        drive.current = undefined;
        const pending = askAgain() || now.current.routeStatus !== "ready";
        // (a route on its way has the stops ahead again)
        const held = pending ? 0 : doubt.current.held;
        now.current.onBroken({
          shape,
          reached: reached.current,
          held,
          maybe: held ? [] : doubt.current.places,
          fix: now.current.fix,
          fromHere: fromHere.current,
          alongM: lastM.current,
          arrived: !!shape && arrived.current === shape,
        });
        return undefined;
      }
    },
    [askAgain],
  );

  const act = useCallback(
    (event: DriveEvent, others: DriveEvent[]) => {
      const { route, fix, waypoints, units, formatSpokenDistance, landmarkAt } = now.current;
      // right after "taking a faster route" the turn is said after it, not instead of it
      const interrupt = Date.now() >= queueTurnsUntil.current;
      switch (event.kind) {
        case "turn": {
          const m = route?.maneuvers[event.index];
          if (!m) return;
          const text = withOneLanguage(m.verbalPre ?? m.instruction, m.streetNames, speechLanguage);
          return say(withLandmark(spokenInstruction(text, units), landmarkAt(event.index)), {
            interrupt,
          });
        }
        case "early": {
          const m = route?.maneuvers[event.index];
          const text =
            m?.verbalAlert && withOneLanguage(m.verbalAlert, m.streetNames, speechLanguage);
          // it says how far: the same words as at the turn could make drivers turn into an
          // earlier street
          return say(text && withDistance(text, event.metres, units), { interrupt });
        }
        case "report":
        case "road-closed": {
          const report = reports.current[event.index];
          if (!report) return;
          const closed = event.kind === "road-closed";
          const distance = formatSpokenDistance(event.metres);
          return say(reportAhead(report, closed, distance), { alert: true });
        }
        case "stop": {
          // queued behind a turn prompt of this same position, not cutting it off
          const stop = (asked.current?.waypoints ?? waypoints)[event.index];
          return say(tSpeech("stopReached", { name: stop?.name ?? "" }), { interrupt: false });
        }
        case "arrived":
          if (route) {
            arrived.current = route.shape;
            setArrivedOn(route.shape);
          }
          // after what is being said (a "stop reached" of the last stop just before the end)
          return say(arrivalText(now.current), { interrupt: false });
        case "rejoin-track":
          return say(tSpeech("rejoinTrack"));
        case "lost": {
          if (!fix) return;
          const first = event.why === "to-trip";
          setToTrip(first);
          // after a "stop reached" of this same position, not cutting it off
          say(tSpeech(first ? "routeFromHere" : "rerouting"), {
            interrupt: !others.some((e) => e.kind === "stop"),
          });
          asked.current = undefined;
          return askFrom(fix);
        }
        case "back": {
          // the driver found the way back: the route holds again, whatever the router answers
          const before = asked.current;
          asked.current = undefined;
          const route = before?.routes[before.selected];
          if (route)
            dispatch({
              type: "takeRoute",
              waypoints: before.waypoints,
              route,
              among: before.routes,
            });
        }
      }
    },
    [say, askFrom, dispatch],
  );

  /** Does what the rules say and shows where the car is. */
  const tell = useCallback(
    (ask: (rules: Drive) => DriveAnswer) => {
      const current = drive.current;
      if (!current) return;
      const answer = attempt(() => ask(current.rules));
      if (!answer) return;
      const { progress, events, held, maybe } = answer;
      reached.current = answer.reached;
      const places = toCome()
        .slice(0, held + maybe)
        .filter((w) => w !== null);
      doubt.current = { held, places };
      last.current = progress;
      lastM.current = answer.lastM;
      const event = progress?.ahead && reports.current[progress.ahead.report];
      setSeen({
        shape: current.shape,
        progress,
        ahead: event && progress?.ahead && { event, aheadM: progress.ahead.aheadM },
        held,
        question: places[0],
      });
      for (const event of events) act(event, events);
    },
    [act, attempt, toCome],
  );

  const onFix = useCallback(
    (fix: Fix) => {
      now.current.fix = fix;
      tell((rules) => rules.moved(fix, now.current.routeStatus !== "ready", speech()));
    },
    [tell, speech],
  );

  // a route (the first, or another): before it is drawn, so that no turn of the one before shows
  const shape = route?.shape;
  useLayoutEffect(() => {
    const { route, waypoints, fix } = now.current;
    if (!shape || !route || drive.current?.shape === shape) return;
    // A stop reached on the detour while the router worked is not one to go back to.
    if (askAgain()) return;
    asked.current = undefined;
    const points = waypoints.map((w) => w?.lngLat);
    const before = drive.current;
    reached.current = 0;
    // (should the rules fail with this route: it may go to the same stops next)
    doubt.current.held = 0;
    lastM.current = undefined;
    reports.current = [];
    if (before) {
      before.shape = shape;
      tell((rules) => rules.route(route, points, fromHere.current, speech()));
    } else {
      attempt(() => {
        const core = loadedNav();
        if (!core) throw new Error("the shared navigation rules are gone");
        const rules = new Drive(core, route, points, !!waypoints[0]?.isMyLocation);
        drive.current = { rules, shape };
      });
      if (fix) tell((rules) => rules.moved(fix, now.current.routeStatus !== "ready", speech()));
    }
    setStops(attempt(() => drive.current?.rules.stops()) ?? []);
  }, [shape, tell, speech, askAgain, attempt]);
  useEffect(
    () => () => {
      drive.current?.rules.drop();
      drive.current = undefined;
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: another route starts without reports
  useEffect(() => {
    if (!drive.current || (!incidents.length && !reports.current.length)) return;
    reports.current = incidents;
    tell((rules) => rules.reports(incidents, speech()));
  }, [incidents, shape, tell, speech]);

  // The first prompt waits for the browser to load a voice.
  // biome-ignore lint/correctness/useExhaustiveDependencies: said when one of them changes
  useEffect(() => {
    if (now.current.routeStatus === "ready") tell((rules) => rules.voice(speech()));
  }, [voice, mode, tell, speech]);

  // As on Android, warn when the only route back takes a restricted or closed road.
  useEffect(() => {
    if (!fromHere.current || !route || (!route.timeRestricted && !route.passesClosure)) return;
    say(tSpeech(route.timeRestricted ? "routeTimeRestricted" : "routePassesClosure"), {
      alert: true,
      interrupt: false,
    });
  }, [route, say]);

  // Now and then: would the router, with the traffic of now, take another way that is clearly
  // faster? Then switch to it (no tap needed while driving) and say so.
  useEffect(() => {
    if (!route || !motorised || route.departAt !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    let soon: ReturnType<typeof setTimeout> | undefined;
    // one check at a time: the recheck after a closure and the regular one must not both ask
    let asking = false;
    const check = async () => {
      const { fix, gpsProblem, routeStatus, routes, selectedRoute, waypoints, visits, options } =
        now.current;
      const rules = drive.current?.shape === route.shape ? drive.current.rules : undefined;
      // no position right now: the last one says nothing about where the car is
      if (asking || !rules || !fix || gpsProblem || routeStatus !== "ready") return;
      const at = last.current;
      if (!at || (attempt(() => rules.wantsOther()) ?? "no") === "no") return;
      const { snap } = at;
      const driven = routes[selectedRoute];
      const reachedAsked = reached.current;
      const rest = tripFrom(placeHere(snap.point), waypoints, reachedAsked);
      const points = rest.flatMap((w) => (w ? [w.lngLat] : []));
      if (points.length < 2) return;
      // an alternative the driver picked on purpose: only a gain beyond its own extra time
      const { fastest } = routeChoices(routes);
      const chosenGapS =
        fastest === undefined ? 0 : route.timeS - (routes[fastest]?.timeS ?? route.timeS);
      const remainingShape = [snap.point, ...route.shape.slice(snap.index + 1)];
      asking = true;
      // both with the traffic of now: the planned times of the current route say nothing about a
      // jam that built up on it since
      // … and with the stays ahead: a jam behind a long one is gone by then, on both
      const waitsS = waitsAhead(route, visits, reached.current, at.remainingS);
      const stops = stopShapeIndices(route.maneuvers, snap.index);
      // (from the end: a stop counts as reached a little before its point on the route)
      const stopWaitsS = waitsS.slice(-stops.length - 1, -1);
      const [fresh, left] = await Promise.allSettled([
        fetchLiveRoute(
          points,
          "auto",
          options,
          signal,
          { arriveBy: false, waitsS },
          { underway: true },
        ),
        fetchLiveTimeS(
          remainingShape,
          route.costing,
          options,
          stops,
          signal,
          undefined,
          true,
          stopWaitsS,
        ),
      ]);
      asking = false;
      // no answer, navigation ended, or the position was lost while asking (the answer starts
      // where the car no longer is): keep the route, try again next time
      if (signal.aborted || fresh.status === "rejected") return;
      if (now.current.routeStatus !== "ready" || now.current.gpsProblem) return;
      const candidate = fresh.value;
      const verdict = attempt(() =>
        rules.judge({
          shape: candidate.shape,
          usable: !candidate.timeRestricted && !candidate.passesClosure,
          timeS:
            candidate.speedIncomplete || candidate.trafficIncomplete ? undefined : candidate.timeS,
          remainingS: left.status === "fulfilled" ? left.value : undefined,
          chosenGapS,
          choseOther: selectedRoute !== (fastest ?? 0),
        }),
      );
      if (!verdict || verdict.kind === "keep") return;
      if (verdict.kind === "ask-soon") {
        if (simulate) return;
        clearTimeout(soon);
        soon = setTimeout(check, CLOSURE_RECHECK_MS);
        return;
      }
      // the way just looked up, as it is: asking again could bring another one
      fromHere.current = true;
      dispatch({ type: "takeRoute", waypoints: rest, route: candidate });
      const savingS = verdict.kind === "faster" ? verdict.savingS : Number.POSITIVE_INFINITY;
      const old = verdict.kind === "faster" &&
        driven && {
          route: driven,
          waypoints,
          reached: reachedAsked,
          alongM: snap.alongM,
          instead: candidate.shape,
        };
      setFaster({ savingS, until: Date.now() + FASTER_NOTICE_MS, old: old || undefined });
      queueTurnsUntil.current = Date.now() + NOTICE_SPEECH_MS;
      say(
        verdict.kind === "faster"
          ? tSpeech("fasterRouteSpoken", { min: Math.round(savingS / 60) })
          : tSpeech(
              verdict.kind === "round-closed-road" ? "closedAheadSpoken" : "closureAheadSpoken",
            ),
        { alert: true, interrupt: false },
      );
    };
    const timer = setInterval(check, simulate ? FASTER_CHECK_SIMULATED_MS : FASTER_CHECK_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(soon);
      controller.abort();
    };
  }, [route, motorised, simulate, dispatch, say, attempt]);
  useEffect(() => {
    if (!faster) return;
    const timer = setTimeout(() => setFaster(undefined), Math.max(0, faster.until - Date.now()));
    return () => clearTimeout(timer);
  }, [faster]);

  // a reroute that failed (no connection): try again from where we are then, less and less often
  const retries = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each asking has other waypoints
  useEffect(() => {
    if (routeStatus === "ready") retries.current = 0;
    if (routeStatus !== "error" && routeStatus !== "no-route" && routeStatus !== "too-far") return;
    const delay = RETRY_MS[Math.min(retries.current, RETRY_MS.length - 1)];
    const timer = setTimeout(() => {
      retries.current += 1;
      const here = now.current.fix;
      if (here && now.current.route?.id !== "track") askFrom(here);
      dispatch({ type: "retryRoutes" });
    }, delay);
    return () => clearTimeout(timer);
  }, [routeStatus, dispatch, waypoints, askFrom]);

  const cum = useMemo(() => (shape ? cumulative(shape) : []), [shape]);
  const current = seen && seen.shape === shape ? seen : undefined;
  const at = current?.progress;
  const progress = useMemo(
    () => (route && at ? progressAt(route, cum, at) : undefined),
    [route, cum, at],
  );
  const take = useCallback(
    (waypoints: Array<Place | null>, route: Route, among?: Route[]) => {
      fromHere.current = true;
      dispatch({ type: "takeRoute", waypoints, route, among });
    },
    [dispatch],
  );
  const answerStop = useCallback(
    (visited: boolean) => {
      const { fix, routeStatus } = now.current;
      let another = false;
      tell((rules) => {
        const answer = rules.answered(visited, routeStatus !== "ready");
        another = answer.another;
        return answer;
      });
      if (!another || !fix) return;
      setToTrip(false);
      askFrom(fix);
    },
    [tell, askFrom],
  );
  return {
    onFix,
    progress,
    stops,
    reached: () => reached.current,
    held: current?.held ?? 0,
    question: current?.question,
    answerStop,
    ahead: current?.ahead,
    arrived: !!shape && arrivedOn === shape,
    toTrip,
    faster,
    take,
  };
}
