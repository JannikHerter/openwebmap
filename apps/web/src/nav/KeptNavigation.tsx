import { type ComponentProps, useEffect, useMemo, useRef, useState } from "react";
import { routeChoices } from "../directions/alternatives.ts";
import {
  fetchRoutes,
  type Route,
  type RouteOptions,
  type StreetMode,
} from "../directions/valhalla.ts";
import type { TripTime } from "../directions/visits.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import {
  type AppState,
  activeTrack,
  initialState,
  routeRequestKey,
  useAppState,
  useDispatch,
} from "../state.tsx";
import { ErrorBoundary } from "../ui/ErrorBoundary.tsx";
import { forgetTrip, type KeptTrip, readTrip, TRIP_KEY, tripStore } from "./keptTrip.ts";
import { Navigation } from "./Navigation.tsx";
import { tripFrom } from "./progress.ts";
import type { tripWaits } from "./tripWaits.ts";
import "./keptNavigation.css";

/**
 * Navigation that goes on after a crash: while it runs the trip is stored on this device, and the
 * next start of the app asks whether to continue it. (Not the state in the address or the history: a
 * reload mustn't drop anybody into turn-by-turn unasked, and a link is the planned trip.)
 */

/** Written this often, so that a trip's age is counted from its end and not from its last stop. */
const ALIVE_MS = 60_000;
/** The tab before a reload may not have let go of the trip yet. */
const LOCK_WAIT_MS = 2_000;
/** On a bad connection the stored route is better than a longer wait. */
const ROUTE_WAIT_MS = 10_000;

/**
 * There is one stored trip, and it is the one of the tab that holds this lock until the signal. The
 * browser frees it when a tab is gone, however it went.
 */
function holdTrip(signal: AbortSignal, onHeld: () => void) {
  // (only over https, and not in old browsers: there a second tab isn't noticed)
  if (!navigator.locks) return onHeld();
  navigator.locks
    .request("owm-trip", { signal }, () => {
      onHeld();
      return new Promise<void>((done) => {
        if (signal.aborted) done();
        signal.addEventListener("abort", () => done());
      });
    })
    .catch(() => {}); // given up before it was free
}

type Driven = Parameters<ComponentProps<typeof Navigation>["onDriven"]>[0];

interface Keeping {
  driven: Driven | undefined;
  /** A track that a trip went on along (this tab may not know the file any more). */
  followed: Route | undefined;
}

function TripKeeper({ driven, followed }: Keeping) {
  const state = useAppState();
  const { routes, selectedRoute, waypoints, mode, options, charging, routeStatus } = state;
  const route = routes[selectedRoute];
  const shape = route?.shape;
  const [store] = useState(tripStore);
  const [holds, setHolds] = useState(false);
  // of this route, not of the one before a reroute
  const now = driven && driven.shape === shape ? driven : undefined;
  const reached = now?.reached ?? 0;
  const over = !!now?.arrived;
  const track = !!activeTrack(state) || (!!shape && followed?.shape === shape);
  const tripOnly = !!state.beforeTour;

  useEffect(() => {
    const leaving = new AbortController();
    let held = false;
    holdTrip(leaving.signal, () => {
      held = true;
      setHolds(true);
    });
    return () => {
      // navigation was ended here. (A tab that is closed or dropped doesn't get to this.)
      if (held) forgetTrip();
      leaving.abort();
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a route's late details are none of the trip's
  useEffect(() => {
    if (!holds) return;
    if (over) return forgetTrip();
    // While a new route is asked for the waypoints are already the new one's: what is stored holds.
    if (routeStatus !== "ready" || !route || mode === "transit") return;
    if (!waypoints.every((w): w is Place => !!w)) return;
    store.keep({
      mode,
      options,
      waypoints,
      reached,
      route,
      ...(charging && { charging: waypoints.map((w) => charging.get(w) ?? null) }),
      ...(tripOnly && { tripOnly }),
      ...(track && { track }),
    });
  }, [holds, over, routeStatus, shape, waypoints, reached, mode, options, charging, track]);

  useEffect(() => {
    if (!holds || over) return;
    const timer = setInterval(store.stillGoing, ALIVE_MS);
    // the last thing a phone's browser runs before it drops a tab
    document.addEventListener("visibilitychange", store.stillGoing);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", store.stillGoing);
    };
  }, [holds, over, store]);
  return null;
}

type Props = Omit<ComponentProps<typeof Navigation>, "onDriven">;

/** While navigating: `Navigation`, its trip kept until it ends. Before that the question about a `start` with one. */
export function KeptNavigation({ start, ...props }: Props & { start: Start | undefined }) {
  const [track, setTrack] = useState<Route>();
  const navigating = useAppState().view === "navigating";
  return (
    <>
      {navigating ? <Guidance {...props} track={track} /> : null}
      <ErrorBoundary>
        {start ? <ContinueTrip start={start} onTrack={setTrack} /> : null}
      </ErrorBoundary>
    </>
  );
}

function Guidance({ track, ...props }: Props & { track: Route | undefined }) {
  const [driven, setDriven] = useState<Driven>();
  const simulated = useMemo(() => new URLSearchParams(window.location.search).has("simulate"), []);
  return (
    <>
      {simulated ? null : <TripKeeper driven={driven} followed={track} />}
      {/* a bug in there ends its view, not the trip: a reload asks about it */}
      <ErrorBoundary>
        <Navigation {...props} onDriven={setDriven} />
      </ErrorBoundary>
    </>
  );
}

/** The automatic stays, for the same places as the waypoints' (that is how the state looks them up). */
function chargingOf({ waypoints, charging }: KeptTrip): AppState["charging"] {
  if (!charging) return undefined;
  return new Map(
    waypoints.flatMap((w, i) => {
      const stay = charging[i];
      return stay ? [[w, stay] as const] : [];
    }),
  );
}

/**
 * The trip from here with the traffic of now, as a reroute would ask for it: past the stops that
 * were reached, and only those. Without a connection or a position the route as it was.
 */
async function routeOn(trip: KeptTrip, signal: AbortSignal) {
  const { route, waypoints, reached, mode, options, track } = trip;
  const asBefore = route && { route, waypoints, reached };
  if (asBefore && (track || !navigator.onLine)) return asBefore;
  try {
    const rest = tripFrom(await myLocationPlace(), waypoints, reached);
    // the request as RouteController makes it, stays at the stops included
    const key = routeRequestKey({
      ...initialState,
      waypoints: rest,
      mode,
      options,
      charging: chargingOf(trip),
    });
    const [points, , , when] = JSON.parse(key) as [LngLat[], unknown, unknown, TripTime | null];
    const answers = AbortSignal.any([signal, AbortSignal.timeout(ROUTE_WAIT_MS)]);
    const routes = await fetchRoutes(
      points,
      mode as StreetMode,
      options as RouteOptions,
      answers,
      when ?? undefined,
      { findMore: false, underway: true },
    );
    const best = routes[(mode === "auto" && routeChoices(routes).fastest) || 0];
    if (best) return { route: best, waypoints: rest, reached: 0 };
  } catch {
    // no position, no answer, no way: the stored route
  }
  return asBefore;
}

type Start = NonNullable<ReturnType<typeof tripWaits>>;

/**
 * Whether the app was opened by itself, or its page was open before (a reload, a dropped tab). A link
 * shows what it is for, and the trip waits for the next start.
 */
function openedForNothing({ url, before, state }: Start): boolean {
  if (state.tripImport) return false; // another question
  const { hash, search } = new URL(url);
  const again = (before as { owm?: unknown } | null)?.owm !== undefined;
  if (again) return !/[?&](simulate|live)\b/.test(search);
  // (directions shared from another app are in the state, not in the address)
  return state.view === "home" && !search && /^(#map=.*)?$/.test(hash);
}

/** "Continue to X?" at the start of the app. */
function ContinueTrip({ start, onTrack }: { start: Start; onTrack: (route: Route) => void }) {
  const ask = openedForNothing(start);
  const state = useAppState();
  const dispatch = useDispatch();
  const ref = useRef<HTMLDialogElement>(null);
  const [trip, setTrip] = useState<KeptTrip>();
  const [status, setStatus] = useState<"asking" | "routing" | "failed">("asking");
  const going = useRef<AbortController>(undefined);

  // not while another tab drives: it is that one's trip
  useEffect(() => {
    const looking = new AbortController();
    const timer = setTimeout(() => looking.abort(), LOCK_WAIT_MS);
    holdTrip(looking.signal, () => {
      // (one that is over its time goes also when nothing is asked)
      const stored = readTrip();
      if (ask) setTrip(stored);
      looking.abort();
    });
    // answered in another tab
    const answered = (e: StorageEvent) => {
      if (e.key !== `owm:${TRIP_KEY}`) return;
      going.current?.abort();
      setTrip(undefined);
    };
    window.addEventListener("storage", answered);
    return () => {
      clearTimeout(timer);
      looking.abort();
      going.current?.abort();
      window.removeEventListener("storage", answered);
    };
  }, [ask]);
  useEffect(() => {
    if (!trip) return;
    if (!ref.current?.open) ref.current?.showModal();
    // left open for hours: over its time, it goes
    const seen = () => {
      if (!document.hidden && !readTrip()) setTrip(undefined);
    };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [trip]);
  const destination = trip?.waypoints.at(-1);
  if (!trip || !destination) return null;

  const go = async () => {
    const controller = new AbortController();
    going.current = controller;
    const { signal } = controller;
    setStatus("routing");
    const on = await routeOn(trip, signal);
    if (signal.aborted) return;
    if (!on) return setStatus("failed");
    const { mode, options, tripOnly } = trip;
    const { waypoints, route, reached } = on;
    const device = state.beforeTour ?? state;
    dispatch({
      type: "restore",
      snapshot: {
        view: "directions",
        waypoints,
        mode,
        options,
        ...(tripOnly && {
          beforeTour: { options: device.options, transitTime: device.transitTime },
        }),
      },
    });
    dispatch({ type: "takeRoute", waypoints, route });
    // not into the address or the history, which are what was planned here
    const planned = state.waypoints;
    dispatch({
      type: "startNavigation",
      charging: chargingOf(trip),
      goesOn: { reached, planned },
    });
    if (trip.track) onTrack(route);
    setTrip(undefined);
  };
  return (
    <dialog
      ref={ref}
      className="report-dialog continue-trip"
      aria-labelledby="continue-trip"
      // Escape is a "no" too
      onClose={() => {
        going.current?.abort();
        forgetTrip();
        setTrip(undefined);
      }}
    >
      <h2 id="continue-trip">{t("tripInterrupted")}</h2>
      {status === "failed" ? (
        <p className="status error" role="alert">
          {t("routeError")}
        </p>
      ) : null}
      <button
        type="button"
        className="action primary"
        disabled={status === "routing"}
        onClick={() => void go()}
      >
        {status === "routing"
          ? t("routeFromHere")
          : destination.isMyLocation
            ? t("continueToStart")
            : t("continueTo", { name: destination.name })}
      </button>
      <button type="button" className="action" onClick={() => ref.current?.close()}>
        {t("stopNavigation")}
      </button>
    </dialog>
  );
}
