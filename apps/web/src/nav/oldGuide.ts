import { useEffect, useMemo, useRef, useState } from "react";
import { routeChoices } from "../directions/alternatives.ts";
import { stopShapeIndices } from "../directions/routeDetails.ts";
import { fetchLiveTimeS } from "../directions/routeTraffic.ts";
import { fetchLiveRoute } from "../directions/valhalla.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { bearingDeg, cumulative, distanceM, type LngLat, pointAlong } from "../lib/geo.ts";
import { speechLanguage, t, tSpeech } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import {
  arrivalText,
  CLOSURE_RECHECK_MS,
  FASTER_CHECK_MS,
  FASTER_CHECK_SIMULATED_MS,
  FASTER_NOTICE_MS,
  type Fix,
  type Guide,
  type GuideInput,
  NOTICE_SPEECH_MS,
  progressAt,
  RETRY_MS,
  reportAhead,
  waitsAhead,
} from "./guide.ts";
import {
  firstSnap,
  remainingTime,
  snapAhead,
  stopPositions,
  stopsReached,
  tripFrom,
} from "./progress.ts";
import { countStops, type Signal, type StopCount, signalAt, visitable } from "./stopsInDoubt.ts";
import {
  avoidsClosures,
  canStillFollow,
  closuresAhead,
  eventsAhead,
  isClosedRoad,
  positionEvents,
  recordsOf,
  reportToSay,
  shownAhead,
  worthSwitching,
} from "./traffic.ts";
import { speak } from "./voice.ts";
import { spokenInstruction, withDistance, withLandmark, withOneLanguage } from "./wording.ts";

const OFF_ROUTE_M = 50;
/** Moved this far, the direction from where the car was says where it is going (not GPS jitter). */
const MOVED_M = 10;
/** … and up to this far: beyond it, from before a gap in the positions (a tunnel), it says little. */
const JUMP_M = 100;
const OFF_ROUTE_FIXES = 3;
const ARRIVAL_M = 25;
/** How far from the end of the route a fix may be to count as arrived. */
const ARRIVAL_RADIUS_M = 50;
/** Fixes vaguer than this never announce arrival (or save the parking spot). */
const ARRIVAL_MAX_ACCURACY_M = 100;
/** Close to the destination another way isn't worth looking for. */
const FASTER_MIN_REMAINING_M = 5_000;

/** Something is being said right now (or the browser can't tell). */
const speaking = () => typeof speechSynthesis !== "undefined" && speechSynthesis.speaking;

/**
 * The rules of a drive as they were before they moved to Rust (engine/crates/owm-core/src/nav), for
 * comparing the two. Goes away with progress.ts and traffic.ts once those are in use.
 */
export function useOldGuide({
  route,
  endsShortM,
  fix,
  waypoints,
  visits,
  routes,
  selectedRoute,
  routeStatus,
  options,
  incidents,
  gpsProblem,
  simulate,
  motorised,
  mode,
  voice,
  landmark: landmarkRef,
  handover,
}: GuideInput): Guide {
  const { formatSpokenDistance, units } = useDistances();
  const dispatch = useDispatch();
  const speech = useRef({ mode, voice });
  speech.current = { mode, voice };
  const fixRef = useRef<Fix | undefined>(undefined);
  fixRef.current = fix;
  const shape = route?.shape;
  const cum = useMemo(() => (shape ? cumulative(shape) : []), [shape]);
  const total = cum[cum.length - 1] ?? 0;
  const offRouteCount = useRef(0);
  /** The last spot along the route (of that route: keyed by its shape, from its first render on). */
  const lastAlong = useRef<{
    shape?: unknown;
    m?: number | undefined;
    fix?: Fix;
    /** … and the one before that position. */
    before?: number | undefined;
  }>({
    shape: handover?.shape,
    m: handover?.alongM ?? (handover?.fromHere ? 0 : undefined),
  });
  /** Where the car was when it had last moved `MOVED_M`, and in which direction it moved then. */
  const moved = useRef<{ from?: LngLat; deg?: number }>({});
  const spoken = useRef(new Set<string>());
  /** Traffic reports announced already (kept across reroutes: the same jam once). */
  const announced = useRef(new Set<string>());
  /** Until then a turn prompt is queued behind what is being said (see NOTICE_SPEECH_MS). */
  const queueTurnsUntil = useRef(0);
  /** Where the last new route was asked from, until the car is on a route again. */
  const reroutedFrom = useRef<LngLat | undefined>(undefined);
  /** How far along the current route the car has been. */
  // how many of the trip's stops are reached on this route (`stopsReached`): what "stop
  // reached" is said for and what a reroute leaves out
  // (of this route's line: a new route is a new count, the same one with more details is not)
  // (`held`: behind on the route, but the driver is asked whether the car was there)
  const reached = useRef<StopCount & { shape: unknown; fix?: Fix }>({
    shape: handover?.shape,
    n: handover?.reached ?? 0,
    held: handover?.held ?? 0,
  });
  // the next stops on the route that the car may have been at without a position
  const [maybeVisited, setMaybeVisited] = useState<Place[]>(handover?.maybe ?? []);
  const signal = useRef<Signal | undefined>(undefined);
  const [, showAnswer] = useState(0);
  // the route is one asked from where the car was (a reroute), not the planned trip's
  const rerouted = useRef(!!handover?.fromHere);
  /** The car has been on the planned route since navigation started. */
  const beenOnRoute = useRef(false);
  // the route being asked for is the first one from where the car is, for a trip planned from
  // elsewhere: not a detour ("Recalculating"), the way to the trip ("Route from your location")
  const [toTrip, setToTrip] = useState(false);
  const [faster, setFaster] = useState<Guide["faster"]>();
  // the route on which the destination was reached: from then on it stays reached (as on
  // Android), with no more route work, so the walk to the door doesn't bring the turns back
  // (nor take away the question how it was)
  const [arrivedOn, setArrivedOn] = useState(handover?.arrived ? route : undefined);

  // reset per route
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the route changes
  useEffect(() => {
    spoken.current.clear();
    offRouteCount.current = 0;
    // (the last spot along the route and the moves are keyed by its shape, see `progress`)
  }, [route]);

  // The stops of the route that is driven: a trip asked for anew has fewer, but until its route
  // is there, the old one goes on with its own (as on Android).
  const planned = useRef(waypoints);
  if (routeStatus === "ready") planned.current = waypoints;
  const plannedTrip = planned.current;
  const stops = useMemo(
    () => (route && plannedTrip.length > 2 ? stopPositions(route, plannedTrip) : []),
    [route, plannedTrip],
  );
  const progress = useMemo(() => {
    if (!route || !fix) return undefined;
    // the direction the car moves, from where it was (not GPS jitter)
    // (a jump, after a gap in the positions, says little of it; nor a move within the
    // position's error: drift while standing)
    // a new route: nothing of the one before (its first render already counts stops)
    if (lastAlong.current.shape !== route.shape) {
      // One asked from where the car is begins there: not at the nearest spot, which may be on
      // the way back beyond a stop when the car drove on away from it meanwhile.
      lastAlong.current = { shape: route.shape, m: rerouted.current ? 0 : undefined };
      moved.current = {};
    }
    // A fix as vague as the route is wide moves neither the last spot along it nor where the
    // car came from: snapped onto the way back, it would have the next precise one matched
    // there too (beyond a stop the car is still short of)
    const precise = (fix.accuracyM ?? 0) < OFF_ROUTE_M;
    const from = moved.current.from;
    const movedM = from ? distanceM(from, fix.lngLat) : undefined;
    if (precise && (!from || (movedM ?? 0) >= Math.max(MOVED_M, 2 * (fix.accuracyM ?? 0)))) {
      const step = from && (movedM ?? 0) <= JUMP_M;
      moved.current = { from: fix.lngLat, deg: step ? bearingDeg(from, fix.lngLat) : undefined };
    }
    const last = lastAlong.current.m;
    if (lastAlong.current.fix !== fix) {
      lastAlong.current.fix = fix;
      lastAlong.current.before = last;
    }
    const deg = moved.current.deg;
    const done = reached.current.shape === route.shape ? reached.current.n : 0;
    const first =
      last === undefined
        ? firstSnap(route.shape, fix.lngLat, OFF_ROUTE_M, fix.accuracyM, deg)
        : undefined;
    // (the direction decides only near a stop, where the route may turn back, and after a gap)
    const ahead =
      last === undefined
        ? undefined
        : snapAhead(
            route.shape,
            fix.lngLat,
            last,
            OFF_ROUTE_M,
            deg,
            stops,
            cum,
            done,
            fix.accuracyM,
          );
    const snap = first?.snap ?? ahead;
    const unsure = first?.unsure ?? ahead?.unsure;
    if (!snap) return undefined;
    if (snap.distanceM <= OFF_ROUTE_M && precise && !unsure) lastAlong.current.m = snap.alongM;
    const nextIndex = route.maneuvers.findIndex((m) => m.beginShapeIndex > snap.index);
    const next =
      nextIndex >= 0 ? route.maneuvers[nextIndex] : route.maneuvers[route.maneuvers.length - 1];
    const distanceToNext = next
      ? Math.max(0, (cum[next.beginShapeIndex] ?? total) - snap.alongM)
      : 0;
    const remainingM = Math.max(0, total - snap.alongM);
    const remainingS = remainingTime(route, nextIndex, distanceToNext, remainingM, total);
    const a = route.shape[snap.index] as LngLat;
    // At a U-turn the shape can start with two identical points.
    const b =
      cum[snap.index + 1] === cum[snap.index]
        ? pointAlong(route.shape, cum, snap.alongM + 2, snap.index).point
        : (route.shape[snap.index + 1] ?? a);
    const bearing = bearingDeg(a, b);
    const at = { snap, nextIndex, distanceToNext, remainingM, remainingS, bearing };
    return progressAt(route, cum, at);
  }, [route, fix, cum, total, stops]);

  // voice prompts
  // biome-ignore lint/correctness/useExhaustiveDependencies: the landmark is read when speaking
  useEffect(() => {
    // Keep the first prompt available while the browser is still loading voices.
    if (!progress?.next || !route || !voice) return;
    // Only on the route, and not while a new one is asked for (a detour may cross the old
    // route): there the progress is the nearest spot on a road the car is not on, and its
    // next turn is not one to say on this one (the same for stops and traffic).
    if (progress.snap.distanceM > OFF_ROUTE_M || routeStatus !== "ready") return;
    // nor from a fix as vague as the route is wide: it may lie on the way back, or 100 m
    // ahead (a turn said early is not said again when the car gets there)
    if ((fix?.accuracyM ?? 0) >= OFF_ROUTE_M) return;
    const { next, nextIndex, distanceToNext } = progress;
    const speed = fix?.speedMps ?? 13;
    // right after "taking a faster route" the turn is said after it, not instead of it
    const interrupt = Date.now() >= queueTurnsUntil.current;
    const key = `${route.id}:${nextIndex}`;
    if (distanceToNext < Math.max(60, speed * 7) && !spoken.current.has(`${key}:pre`)) {
      spoken.current.add(`${key}:pre`);
      spoken.current.add(`${key}:alert`);
      const text = withOneLanguage(
        next.verbalPre ?? next.instruction,
        next.streetNames,
        speechLanguage,
      );
      speak(withLandmark(spokenInstruction(text, units), landmarkRef.current), speech.current, {
        interrupt,
      });
    } else if (
      distanceToNext < Math.max(400, speed * 25) &&
      distanceToNext > 150 &&
      !spoken.current.has(`${key}:alert`)
    ) {
      spoken.current.add(`${key}:alert`);
      const alert =
        next.verbalAlert && withOneLanguage(next.verbalAlert, next.streetNames, speechLanguage);
      // the early prompt says how far: the same words as at the turn could make drivers turn
      // into an earlier street
      speak(alert && withDistance(alert, distanceToNext, units), speech.current, { interrupt });
    }
  }, [progress, route, fix, routeStatus, voice, units]);

  // As on Android, warn when the only route back takes a restricted or closed road.
  useEffect(() => {
    if (!rerouted.current || !route || (!route.timeRestricted && !route.passesClosure)) return;
    speak(
      tSpeech(route.timeRestricted ? "routeTimeRestricted" : "routePassesClosure"),
      speech.current,
      {
        alert: true,
        interrupt: false,
      },
    );
  }, [route]);

  // The clock and "Stop reached" must use the same fix, even if the car stays there.
  const previous = reached.current.shape === shape ? reached.current : undefined;
  const precise = (fix?.accuracyM ?? 0) < OFF_ROUTE_M;
  const counted: StopCount = { n: previous?.n ?? 0, held: previous?.held ?? 0 };
  let count = counted;
  if (
    progress &&
    fix &&
    route &&
    routeStatus === "ready" &&
    arrivedOn !== route &&
    previous?.fix !== fix
  ) {
    const found = (alongM?: number) =>
      stopsReached(
        stops,
        waypoints,
        counted.n,
        alongM,
        // A vague fix can put the car beyond a stop it is still short of.
        precise ? fix.lngLat : undefined,
        rerouted.current,
      );
    count = countStops(
      counted,
      found(precise && progress.snap.distanceM <= OFF_ROUTE_M ? progress.snap.alongM : undefined),
      found(),
      { shape: route.shape, cum, stops },
      lastAlong.current.before,
      progress.snap,
    );
  }
  const { n: behind, held } = count;
  // The stop to ask about: one this route has behind it, or the next one ahead. (While a new
  // route is asked for, the trip is that one's already.)
  const ready = routeStatus === "ready";
  const nextStop = waypoints.slice(1, -1)[ready ? behind : 0];
  const maybe = maybeVisited[0];
  const asked =
    (ready && held) || (nextStop && maybe && distanceM(nextStop.lngLat, maybe.lngLat) < 1)
      ? nextStop
      : undefined;
  useEffect(() => {
    if (fix && (fix.accuracyM ?? 0) < OFF_ROUTE_M)
      signal.current = signalAt(signal.current, fix.lngLat, Date.now());
  }, [fix]);

  // off-route detection → reroute from the current position
  useEffect(() => {
    if (!progress || !fix || routeStatus !== "ready" || (route && arrivedOn === route)) return;
    let before: number | undefined;
    if (route) {
      if (reached.current.shape !== route.shape) {
        reached.current = { shape: route.shape, n: 0, held: 0 };
        // (the time before this route says nothing of a stop added with it)
        if (rerouted.current) signal.current = undefined;
      }
      // An address arriving for a pin can change the waypoints between GPS fixes.
      if (reached.current.fix === fix) return;
      reached.current.fix = fix;
      before = reached.current.n;
      reached.current.n = behind;
      reached.current.held = held;
      if (behind > before || held) setMaybeVisited([]);
      // "Stop reached" for each stop reached with this position
      for (let i = before + 1; i <= reached.current.n; i++) {
        const key = `${route.id}:${route.shape.length}:stop:${i}`;
        if (spoken.current.has(key)) continue;
        spoken.current.add(key);
        // queued behind a turn prompt of this same position, not cutting it off
        speak(tSpeech("stopReached", { name: waypoints[i]?.name ?? "" }), speech.current, {
          interrupt: false,
        });
      }
    }
    // A matched track has only its ends as pins. Rerouting would discard the path.
    if (route?.id === "track") {
      if (!precise) return;
      if (progress.snap.distanceM <= OFF_ROUTE_M) offRouteCount.current = 0;
      else if (++offRouteCount.current === OFF_ROUTE_FIXES) {
        spoken.current.clear();
        speak(tSpeech("rejoinTrack"), speech.current);
      }
      return;
    }
    if (progress.snap.distanceM > OFF_ROUTE_M && precise) {
      // Asked from this spot already, and this route was the answer: it begins on the nearest
      // road, and the car stands beside that (a square, a field, a large car park). Asking
      // again would bring it again, every few seconds.
      const asked = reroutedFrom.current;
      if (asked && distanceM(asked, fix.lngLat) < OFF_ROUTE_M) {
        offRouteCount.current = 0;
        return;
      }
      offRouteCount.current++;
      if (offRouteCount.current >= OFF_ROUTE_FIXES) {
        offRouteCount.current = 0;
        reroutedFrom.current = fix.lngLat;
        const first = !rerouted.current && !beenOnRoute.current && !waypoints[0]?.isMyLocation;
        setToTrip(first);
        // after a "stop reached" of this same position, not cutting it off
        speak(tSpeech(first ? "routeFromHere" : "rerouting"), speech.current, {
          interrupt: before === reached.current.n,
        });
        const here: Place = {
          id: "my-location",
          name: t("myLocation"),
          lngLat: fix.lngLat,
          isMyLocation: true,
        };
        rerouted.current = true;
        // (the question stays when the new route has the stop ahead)
        const places = (route ? waypoints.slice(1, -1).slice(behind) : []).filter(
          (w) => w !== null,
        );
        const visited = visitable(
          signal.current?.gap,
          places.map((w) => w.lngLat),
        );
        if (held || visited) setMaybeVisited(places.slice(0, held || visited));
        if (signal.current) signal.current.gap = undefined;
        dispatch({
          type: "reroute",
          // the stops reached stay behind (and only those)
          waypoints: route
            ? tripFrom(
                here,
                waypoints,
                reached.current.shape === route.shape ? reached.current.n : 0,
              )
            : [here, ...waypoints.slice(1)],
        });
      }
    } else {
      offRouteCount.current = 0;
      if (progress.snap.distanceM <= OFF_ROUTE_M) {
        reroutedFrom.current = undefined;
        if (precise) beenOnRoute.current = true;
      }
    }
  }, [progress, fix, routeStatus, dispatch, route, waypoints, arrivedOn, behind, held, precise]);

  const answerStop = (visited: boolean) => {
    if (!fix) return;
    // (the gap is talked about: the next new route doesn't ask again)
    if (signal.current) signal.current.gap = undefined;
    const passed = ready && held > 0;
    if (visited && passed) {
      // the route goes on past it already
      reached.current.n++;
      reached.current.held--;
      showAnswer((i) => i + 1);
      return;
    }
    setMaybeVisited(visited ? maybeVisited.slice(1) : []);
    // the route goes there already
    if (!visited && !passed) return;
    rerouted.current = true;
    offRouteCount.current = 0;
    reroutedFrom.current = fix.lngLat;
    setToTrip(false);
    const here: Place = {
      id: "my-location",
      name: t("myLocation"),
      lngLat: fix.lngLat,
      isMyLocation: true,
    };
    dispatch({
      type: "reroute",
      waypoints: tripFrom(here, waypoints, (ready ? behind : 0) + (visited ? 1 : 0)),
    });
  };

  // the traffic reports ahead on the route: the nearest is shown, each announced once when it
  // comes close (also the one after a jam we are in)
  const reports = useMemo(
    () => (shape ? positionEvents(incidents, shape) : []),
    [shape, incidents],
  );
  const allAhead = useMemo(
    () => (progress ? eventsAhead(reports, progress.snap.alongM) : []),
    [reports, progress],
  );
  const shown = useMemo(() => (route ? shownAhead(allAhead, route.shape) : []), [route, allAhead]);
  const ahead = shown[0];
  const allAheadRef = useRef(allAhead);
  allAheadRef.current = allAhead;
  useEffect(() => {
    if (!progress || progress.snap.distanceM > OFF_ROUTE_M || routeStatus !== "ready") return;
    if ((fix?.accuracyM ?? 0) >= OFF_ROUTE_M) return;
    const next = reportToSay(shown, announced.current, Date.now());
    if (!next) return;
    // Leave room for spoken turns only in full guidance. A report that is still ahead
    // when the driver turns sound back on, or a voice loads, can still be heard.
    if (mode === "muted" || !voice || speaking()) return;
    if (mode === "full" && progress.distanceToNext < 400) return;
    for (const id of recordsOf(next, shown)) announced.current.add(id);
    speak(
      reportAhead(next.event, isClosedRoad(next.event), formatSpokenDistance(next.aheadM)),
      speech.current,
      { alert: true },
    );
  }, [shown, progress, mode, voice, routeStatus, fix?.accuracyM, formatSpokenDistance]);

  // Now and then: would the router, with the traffic of now, take another way that is clearly
  // faster? Then switch to it (no tap needed while driving) and say so.
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const tripRef = useRef({
    waypoints,
    visits,
    options,
    routeStatus,
    routes,
    selectedRoute,
    arrivedOn,
  });
  tripRef.current = { waypoints, visits, options, routeStatus, routes, selectedRoute, arrivedOn };
  const gpsProblemRef = useRef(gpsProblem);
  gpsProblemRef.current = gpsProblem;
  useEffect(() => {
    if (!route || route.id === "track" || !motorised || route.departAt !== undefined) return;
    const controller = new AbortController();
    let soon: ReturnType<typeof setTimeout> | undefined;
    // one check at a time: the recheck after a closure and the regular one must not both ask
    let asking = false;
    const check = () => {
      if (asking) return;
      const p = progressRef.current;
      const here = fixRef.current;
      const trip = tripRef.current;
      if (!p || !here || trip.routeStatus !== "ready" || p.snap.distanceM > OFF_ROUTE_M) return;
      if (trip.arrivedOn === route) return;
      // no position right now: the last one says nothing about where the car is
      if (gpsProblemRef.current) return;
      // a closure on the way ahead: any way round it, whatever the times say (and without
      // them: timing the current route goes round the closed road); also close to the end
      const closures = closuresAhead(allAheadRef.current);
      if (!closures.length && p.remainingM < FASTER_MIN_REMAINING_M) return;
      const start: Place = {
        id: "my-location",
        name: t("myLocation"),
        lngLat: p.snap.point,
        isMyLocation: true,
      };
      const reachedAsked = reached.current.shape === route.shape ? reached.current.n : 0;
      // a new route would go back to a stop this one has behind it: not before the answer
      if (reached.current.shape === route.shape && reached.current.held) return;
      const rest = tripFrom(start, trip.waypoints, reachedAsked);
      const points = rest.flatMap((w) => (w ? [w.lngLat] : []));
      if (points.length < 2) return;
      // an alternative the driver picked on purpose: only a gain beyond its own extra time
      const { fastest } = routeChoices(trip.routes);
      const chosenGapS =
        fastest === undefined ? 0 : route.timeS - (trip.routes[fastest]?.timeS ?? route.timeS);
      const remainingShape = route.shape.slice(p.snap.index);
      remainingShape[0] = p.snap.point;
      // both with the traffic of now: the planned times of the current route say nothing
      // about a jam that built up on it since
      // … and with the stays ahead: a jam behind a long one is gone by then, on both
      const waitsS = waitsAhead(route, trip.visits, reachedAsked, p.remainingS);
      asking = true;
      const when = { arriveBy: false, waitsS };
      const fresh = fetchLiveRoute(points, "auto", trip.options, controller.signal, when, {
        underway: true,
      });
      const stops = stopShapeIndices(route.maneuvers, p.snap.index);
      // without it a closure can still be gone round
      const left = fetchLiveTimeS(
        remainingShape,
        route.costing,
        trip.options,
        stops,
        controller.signal,
        undefined,
        true,
        // (from the end: a stop counts as reached a little before its point on the route)
        waitsS.slice(-stops.length - 1, -1),
      ).catch(() => undefined);
      // the next check may ask when both of this one's requests are over
      void Promise.allSettled([fresh, left]).then(() => {
        asking = false;
      });
      Promise.all([fresh, left])
        .then(([candidate, remainingS]) => {
          const now = progressRef.current;
          // navigation ended (or the route changed) while asking: nothing to switch
          if (controller.signal.aborted) return;
          if (!now || tripRef.current.routeStatus !== "ready") return;
          // Never switch unasked to a route that may be closed (as on Android).
          if (candidate.timeRestricted || candidate.passesClosure) return;
          // the position was lost while asking: the answer starts where the car no longer is
          if (gpsProblemRef.current) return;
          // … or the car left the route, or is at or past where the other way branches off:
          // it must be on the stretch both share, onwards from here, with the turn-off as
          // far ahead as a turn is first told: time to hear of the change and to change
          // lanes (a ramp 30 m beside the motorway is not one the car can still take)
          if (now.snap.distanceM > OFF_ROUTE_M) return;
          const speed = fixRef.current?.speedMps ?? 13;
          const lead = Math.max(400, speed * 25);
          if (!canStillFollow(candidate.shape, route.shape, now.snap.point, lead)) {
            // In a town the way round a closure often leaves at the next junction: too
            // close this time, but a closure does not wait three minutes. From further on
            // the answer may leave the route far enough ahead.
            if (closures.length && !simulate) {
              clearTimeout(soon);
              soon = setTimeout(check, CLOSURE_RECHECK_MS);
            }
            return;
          }
          let saving: number | undefined;
          if (
            closures.length &&
            avoidsClosures(
              closures,
              candidate.shape,
              remainingShape,
              trip.selectedRoute === (fastest ?? 0),
            )
          )
            saving = Number.POSITIVE_INFINITY;
          // no way round (or the bridge is beside our road): faster by the times, if at all
          else if (
            remainingS !== undefined &&
            !candidate.speedIncomplete &&
            !candidate.trafficIncomplete
          )
            saving = worthSwitching({
              remainingS,
              remainingShape,
              candidateTimeS: candidate.timeS,
              candidateShape: candidate.shape,
              chosenGapS,
            });
          if (saving === undefined) return;
          // a stop reached while asking: the answer goes to it again (asked anew, soon if a
          // closure waits ahead)
          const counted = reached.current.shape === route.shape ? reached.current : undefined;
          if ((counted?.n ?? 0) !== reachedAsked || counted?.held) {
            if (closures.length && !simulate) {
              clearTimeout(soon);
              soon = setTimeout(check, CLOSURE_RECHECK_MS);
            }
            return;
          }
          // the way just looked up, as it is: asking again could bring another one
          rerouted.current = true;
          dispatch({ type: "takeRoute", waypoints: rest, route: candidate });
          const driven = Number.isFinite(saving) && trip.routes[trip.selectedRoute];
          const old = driven && {
            route: driven,
            waypoints: trip.waypoints,
            reached: reachedAsked,
            alongM: p.snap.alongM,
            instead: candidate.shape,
          };
          setFaster({
            savingS: saving,
            until: Date.now() + FASTER_NOTICE_MS,
            old: old || undefined,
          });
          queueTurnsUntil.current = Date.now() + NOTICE_SPEECH_MS;
          speak(
            Number.isFinite(saving)
              ? tSpeech("fasterRouteSpoken", { min: Math.round(saving / 60) })
              : tSpeech(closures.some(isClosedRoad) ? "closedAheadSpoken" : "closureAheadSpoken"),
            speech.current,
            { alert: true, interrupt: false },
          );
        })
        .catch(() => {}); // no answer: keep the route, try again next time
    };
    const timer = setInterval(check, simulate ? FASTER_CHECK_SIMULATED_MS : FASTER_CHECK_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(soon);
      controller.abort();
    };
  }, [route, motorised, simulate, dispatch]);
  useEffect(() => {
    if (!faster) return;
    const timer = setTimeout(() => setFaster(undefined), Math.max(0, faster.until - Date.now()));
    return () => clearTimeout(timer);
  }, [faster]);

  // a reroute that failed (no connection): try again from where we are now, less and less often
  const retries = useRef(0);
  useEffect(() => {
    if (routeStatus === "ready") retries.current = 0;
    if (routeStatus !== "error" && routeStatus !== "no-route" && routeStatus !== "too-far") return;
    const delay = RETRY_MS[Math.min(retries.current, RETRY_MS.length - 1)];
    const timer = setTimeout(() => {
      retries.current += 1;
      const here = fixRef.current;
      if (here && route?.id !== "track") {
        rerouted.current = true;
        dispatch({
          type: "reroute",
          waypoints: [
            { id: "my-location", name: t("myLocation"), lngLat: here.lngLat, isMyLocation: true },
            ...waypoints.slice(1),
          ],
        });
      }
      dispatch({ type: "retryRoutes" });
    }, delay);
    return () => clearTimeout(timer);
  }, [routeStatus, dispatch, waypoints, route?.id]);

  // Not only along the route: an off-route fix snaps to the end too (300 m past the
  // destination is "0 m to go" on the route). The fix must really be there, and be precise.
  const routeEnd = route?.shape[route.shape.length - 1];
  const fromEndM = fix && routeEnd ? distanceM(fix.lngLat, routeEnd) : Number.POSITIVE_INFINITY;
  const arrivedNow =
    progress !== undefined &&
    // the route must be the one being driven: while a new one is asked for, its end may be
    // across a canal from the road the car is on; and the fix must be on it (one that snaps
    // to its end from the other bank, too vague to ask for a new route, is not an arrival)
    routeStatus === "ready" &&
    progress.snap.distanceM <= OFF_ROUTE_M &&
    progress.remainingM < ARRIVAL_M &&
    (fix?.accuracyM ?? 0) <= ARRIVAL_MAX_ACCURACY_M &&
    fromEndM <= Math.max(ARRIVAL_RADIUS_M, fix?.accuracyM ?? 0);
  if (arrivedNow && route && arrivedOn !== route) setArrivedOn(route);
  const arrived = arrivedNow || (route !== undefined && arrivedOn === route);
  const toldArrival = useRef(!!handover?.arrived);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per arrival, even if units change
  useEffect(() => {
    // after what is being said, not cutting it off (a "stop reached" of the last stop just
    // before the end may still be spoken)
    if (!arrived) toldArrival.current = false;
    else if (!toldArrival.current)
      speak(arrivalText({ endsShortM, formatSpokenDistance }), speech.current, {
        interrupt: false,
      });
  }, [arrived]);

  return {
    stops,
    progress,
    ahead,
    arrived,
    toTrip,
    faster,
    reached: () => behind,
    held,
    question: arrived ? undefined : (asked ?? undefined),
    answerStop,
    take: (via, candidate, among) => {
      rerouted.current = true;
      // (a stop asked about is ahead again on this route)
      const doubted = waypoints.slice(1, -1).slice(behind, behind + held);
      if (held) setMaybeVisited(doubted.filter((w) => w !== null));
      dispatch({ type: "takeRoute", waypoints: via, route: candidate, among });
    },
  };
}
