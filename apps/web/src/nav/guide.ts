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
import { isArrival } from "../directions/maneuvers.ts";
import { stopShapeIndices } from "../directions/routeDetails.ts";
import { fetchLiveTimeS } from "../directions/routeTraffic.ts";
import { fetchLiveRoute, type Maneuver, type Route } from "../directions/valhalla.ts";
import { loadedNav, loadNav } from "../engine/core.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { cumulative, type LngLat, type Snap } from "../lib/geo.ts";
import { speechLanguage, t, tSpeech } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { type AppState, useDispatch } from "../state.tsx";
import { eventTitle } from "../traffic/labels.ts";
import { Drive, type DriveAnswer, type DriveEvent, type DriveFix, type Speech } from "./drive.ts";
import { turnExtent } from "./drive3d.ts";
import type { GpsProblem } from "./gps.ts";
import { speak } from "./voice.ts";
import { spokenInstruction, withDistance, withLandmark, withOneLanguage } from "./wording.ts";

export const RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
/** How often a faster way is looked for (sooner in the simulation, to try it out). */
export const FASTER_CHECK_MS = 180_000;
export const FASTER_CHECK_SIMULATED_MS = 20_000;
/** How long "Faster route found" stays on the screen. */
export const FASTER_NOTICE_MS = 15_000;
/** After "taking a faster route", the next turn waits its turn to be said instead of cutting in. */
export const NOTICE_SPEECH_MS = 8_000;
/** A direction of travel is one from this speed on (the shared rules have the same). */
const HEADING_MIN_MPS = 3;
/** After a way round a closure was turned down for its turn-off being too close: ask again soon. */
export const CLOSURE_RECHECK_MS = 30_000;

export type Fix = DriveFix;

/** Only these fields guide the drive. A later comparison route and road labels mustn't
 * restart the camera, reset arrival or announce the same turn again. */
export type Guidance = Pick<
  Route,
  | "id"
  | "shape"
  | "maneuvers"
  | "timeS"
  | "lengthM"
  | "costing"
  | "departAt"
  | "timeRestricted"
  | "passesClosure"
>;

export interface GuideInput
  extends Pick<AppState, "waypoints" | "routes" | "selectedRoute" | "routeStatus" | "options"> {
  route: Guidance | undefined;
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
  /** The nearest traffic report ahead. */
  ahead: { event: TrafficEvent; aheadM: number } | undefined;
  /** Stays so on the route it was reached on. */
  arrived: boolean;
  /** The route asked for is the way to a trip planned from elsewhere, not a detour. */
  toTrip: boolean;
  faster: { savingS: number; until: number } | undefined;
  /** Goes on with another route from here. */
  take: (waypoints: Array<Place | null>, route: Route) => void;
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

/** Something is being said right now (or the browser can't tell). */
const speaking = () => typeof speechSynthesis !== "undefined" && speechSynthesis.speaking;

/** What the rules said last, and the route and reports it was about. */
interface Seen {
  shape: LngLat[];
  progress: DriveAnswer["progress"];
  ahead: Guide["ahead"];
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
  const [seen, setSeen] = useState<Seen>();
  const [stops, setStops] = useState<Array<number | undefined>>([]);
  const [ready, setReady] = useState(!!loadedNav());
  // the route on which the destination was reached: from then on it stays reached, with no more
  // route work, so the walk to the door doesn't bring the turns back (nor take away the question
  // how it was)
  const [arrivedOn, setArrivedOn] = useState<LngLat[]>();
  const [toTrip, setToTrip] = useState(false);
  const [faster, setFaster] = useState<Guide["faster"]>();
  /** Until then a turn prompt is queued behind what is being said. */
  const queueTurnsUntil = useRef(0);
  /** The route is one asked from where the car was, not the planned trip's. */
  const fromHere = useRef(false);
  /** A new route is asked for: the trip before, which holds again if the car comes back to it. */
  const asked = useRef<
    { waypoints: Array<Place | null>; route: Route | undefined; reached: number } | undefined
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
    }),
    [],
  );

  const load = useCallback(() => {
    loadNav().then(
      () => setReady(true),
      () => {}, // (the next position tries again)
    );
  }, []);
  useEffect(load, [load]);

  const askFrom = useCallback(
    (fix: Fix) => {
      const { waypoints, routes, selectedRoute } = now.current;
      const before = asked.current ?? { waypoints, route: routes[selectedRoute] };
      const trip = before.waypoints;
      asked.current = { ...before, reached: reached.current };
      fromHere.current = true;
      dispatch({ type: "reroute", waypoints: tripFrom(carHere(fix), trip, reached.current) });
    },
    [dispatch],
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
        case "report": {
          const report = reports.current[event.index];
          if (!report) return;
          const distance = formatSpokenDistance(event.metres);
          return say(tSpeech("trafficAhead", { what: eventTitle(report, tSpeech), distance }), {
            alert: true,
          });
        }
        case "stop": {
          // queued behind a turn prompt of this same position, not cutting it off
          const stop = (asked.current?.waypoints ?? waypoints)[event.index];
          return say(tSpeech("stopReached", { name: stop?.name ?? "" }), { interrupt: false });
        }
        case "arrived":
          if (route) setArrivedOn(route.shape);
          // after what is being said (a "stop reached" of the last stop just before the end)
          return say(tSpeech("arrived"), { interrupt: false });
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
          if (before?.route)
            dispatch({ type: "takeRoute", waypoints: before.waypoints, route: before.route });
        }
      }
    },
    [say, askFrom, dispatch],
  );

  /** Asks the rules, does what they say and shows where the car is. */
  const tell = useCallback(
    (ask: (rules: Drive) => DriveAnswer) => {
      const current = drive.current;
      if (!current) return;
      let answer: DriveAnswer;
      try {
        answer = ask(current.rules);
      } catch (error) {
        // a mistake of ours in there: start over with the next position
        console.error(error);
        drive.current = undefined;
        setReady(false);
        return;
      }
      reached.current = answer.reached;
      const { progress, events } = answer;
      last.current = progress;
      const event = progress?.ahead && reports.current[progress.ahead.report];
      setSeen({
        shape: current.shape,
        progress,
        ahead: event && progress?.ahead && { event, aheadM: progress.ahead.aheadM },
      });
      for (const event of events) act(event, events);
    },
    [act],
  );

  const onFix = useCallback(
    (fix: Fix) => {
      now.current.fix = fix;
      if (!loadedNav()) load();
      tell((rules) => rules.moved(fix, now.current.routeStatus !== "ready", speech()));
    },
    [load, tell, speech],
  );

  // a route (the first, or another): before it is drawn, so that no turn of the one before shows
  const shape = route?.shape;
  useLayoutEffect(() => {
    const core = loadedNav();
    const { route, waypoints, fix } = now.current;
    if (!ready || !core || !shape || !route || drive.current?.shape === shape) return;
    // A stop reached on the detour while the router worked is not one to go back to.
    if (asked.current && asked.current.reached < reached.current && fix) {
      askFrom(fix);
      return;
    }
    asked.current = undefined;
    const points = waypoints.map((w) => w?.lngLat);
    const before = drive.current;
    reached.current = 0;
    reports.current = [];
    if (before) {
      before.shape = shape;
      tell((rules) => rules.route(route, points, fromHere.current, speech()));
    } else {
      try {
        const rules = new Drive(core, route, points, !!waypoints[0]?.isMyLocation);
        drive.current = { rules, shape };
      } catch {
        return; // (a line without a stretch)
      }
      if (fix) tell((rules) => rules.moved(fix, now.current.routeStatus !== "ready", speech()));
    }
    setStops(drive.current?.rules.stops() ?? []);
  }, [ready, shape, tell, speech, askFrom]);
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
  }, [incidents, shape, ready, tell, speech]);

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
      const { fix, gpsProblem, routeStatus, routes, selectedRoute, waypoints, options } =
        now.current;
      const rules = drive.current?.shape === route.shape ? drive.current.rules : undefined;
      // no position right now: the last one says nothing about where the car is
      if (asking || !rules || !fix || gpsProblem || routeStatus !== "ready") return;
      const snap = last.current?.snap;
      if (!snap || rules.wantsOther() === "no") return;
      const rest = tripFrom(placeHere(snap.point), waypoints, reached.current);
      const points = rest.flatMap((w) => (w ? [w.lngLat] : []));
      if (points.length < 2) return;
      // an alternative the driver picked on purpose: only a gain beyond its own extra time
      const { fastest } = routeChoices(routes);
      const chosenGapS = route.timeS - (routes[fastest]?.timeS ?? route.timeS);
      const remainingShape = [snap.point, ...route.shape.slice(snap.index + 1)];
      asking = true;
      // both with the traffic of now: the planned times of the current route say nothing about a
      // jam that built up on it since
      const [fresh, left] = await Promise.allSettled([
        fetchLiveRoute(points, "auto", options, signal),
        fetchLiveTimeS(
          remainingShape,
          route.costing,
          options,
          stopShapeIndices(route.maneuvers, snap.index),
          signal,
        ),
      ]);
      asking = false;
      // no answer, navigation ended, or the position was lost while asking (the answer starts
      // where the car no longer is): keep the route, try again next time
      if (signal.aborted || fresh.status === "rejected") return;
      if (now.current.routeStatus !== "ready" || now.current.gpsProblem) return;
      const candidate = fresh.value;
      const verdict = rules.judge({
        shape: candidate.shape,
        usable: !candidate.timeRestricted && !candidate.passesClosure,
        timeS: candidate.speedIncomplete ? undefined : candidate.timeS,
        remainingS: left.status === "fulfilled" ? left.value : undefined,
        chosenGapS,
        choseOther: selectedRoute !== fastest,
      });
      if (verdict.kind === "keep") return;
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
      setFaster({ savingS, until: Date.now() + FASTER_NOTICE_MS });
      queueTurnsUntil.current = Date.now() + NOTICE_SPEECH_MS;
      say(
        verdict.kind === "faster"
          ? tSpeech("fasterRouteSpoken", { min: Math.round(savingS / 60) })
          : tSpeech("closedAheadSpoken"),
        { alert: true, interrupt: false },
      );
    };
    const timer = setInterval(check, simulate ? FASTER_CHECK_SIMULATED_MS : FASTER_CHECK_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(soon);
      controller.abort();
    };
  }, [route, motorised, simulate, dispatch, say]);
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
      if (here) askFrom(here);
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
    (waypoints: Array<Place | null>, route: Route) => {
      fromHere.current = true;
      dispatch({ type: "takeRoute", waypoints, route });
    },
    [dispatch],
  );
  return {
    onFix,
    progress,
    stops,
    reached: () => reached.current,
    ahead: current?.ahead,
    arrived: !!shape && arrivedOn === shape,
    toTrip,
    faster,
    take,
  };
}
