import { useEffect, useRef } from "react";
import type { LngLat } from "../lib/geo.ts";
import { TooManyRequests } from "../lib/http.ts";
import {
  type Action,
  activeTrack,
  rememberTrack,
  routeRequestKey,
  storeRouteOptions,
  useAppState,
  useDispatch,
} from "../state.tsx";
import { loadChances } from "../transit/chances.ts";
import {
  optionsQuery,
  planInSteps,
  TransitError,
  type TransitPlan,
  withWalk,
} from "../transit/motis.ts";
import { useSharedPages } from "../transit/pages.ts";
import { usesSharing } from "../transit/preferences.ts";
import {
  fetchRoutes,
  fetchTrackRoute,
  forgetTabRide,
  invalidTruck,
  type Route,
  type RouteOptions,
  RoutingError,
  recentRoute,
} from "./valhalla.ts";
import type { TripTime } from "./visits.ts";

type Comparisons = Partial<
  Record<"bicycle" | "pedestrian", { key: string; requested: number; routes: Route[] }>
>;

/** Fetches routes whenever waypoints, mode or options change. Renders nothing. */
export function RouteController() {
  const state = useAppState();
  const { waypoints, mode, options, view } = state;
  const track = mode === "transit" ? undefined : activeTrack(state);
  useEffect(() => rememberTrack(state.track), [state.track]);
  const dispatch = useDispatch();
  useSharedPages(state, dispatch);
  // Inspecting a place on the map keeps the trip active. Fetching it again on Back
  // would replace the user's chosen alternative with the first route. The same under
  // "Add a missing place" opened from such a view.
  const shown = view === "addPlace" ? (state.addPlace?.from ?? "home") : view;
  const active =
    shown === "directions" || shown === "navigating" || (shown === "place" && !!state.overTrip);
  const filled = waypoints.length >= 2 && !waypoints.includes(null);
  const complete = filled && !invalidTruck(mode, options);
  const key = routeRequestKey(state);
  // a route navigation took over as it is (a faster way): nothing to ask the router
  const taken = state.takenRoute === key;
  // a reroute while driving needs no more alternatives than the router's (read when the
  // request starts: starting navigation itself mustn't ask again)
  const navigating = useRef(view === "navigating");
  navigating.current = view === "navigating";

  // Only switching tabs keeps these two answers. A new trip, edit, refresh or navigation
  // drops both, including any still being enriched. The speech locale lasts for the page
  // (changing languages reloads it), so it can't change inside a comparison.
  const comparisons = useRef<Comparisons>({});
  // A dropped pin gets its name later. Its exact coordinates stay the same.
  const stops =
    active && filled && !track && !taken && view !== "navigating"
      ? JSON.stringify(waypoints.map((w) => w?.lngLat ?? null))
      : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: these changes end a comparison
  useEffect(
    () => () => {
      comparisons.current = {};
    },
    [stops, options, state.transitTime, state.routeAttempt, state.outing],
  );
  // The ride behind the Bike tab's time stays while the tab shows that time: a change for the
  // car (its options, the departure) keeps both, and a change for the bike asks for both anew.
  // In the cleanup, which runs before the tabs ask for the changed trip's times.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these changes end that ride
  useEffect(() => forgetTabRide, [stops, state.routeAttempt, state.outing]);

  // remember vehicle, bike type, avoid options … on this device; not the ones a shared link
  // opened with (on mount), only what the user changes afterwards, and not a designed
  // Tour's (its trip only: `beforeTour`)
  const deviceOptions = state.beforeTour?.options ?? options;
  const firstOptions = useRef(true);
  useEffect(() => {
    if (firstOptions.current) {
      firstOptions.current = false;
      return;
    }
    storeRouteOptions(deviceOptions);
  }, [deviceOptions]);

  useEffect(() => {
    if (!active || !complete || taken) return;
    const saved = comparisons.current;
    const tab =
      !track && !navigating.current && (mode === "bicycle" || mode === "pedestrian")
        ? mode
        : undefined;
    const requested = Date.now();
    const last = tab && saved[tab];
    if (last && last.key === key && recentRoute(last.requested, requested)) {
      dispatch({ type: "routesLoaded", routes: last.routes });
      return;
    }
    if (tab) delete saved[tab];
    const controller = new AbortController();
    dispatch({ type: "routesLoading" });
    // A reply already being decoded can still resolve (or become a routing error)
    // after a newer trip has taken over. Only this request's own trip may receive it.
    const commit = (action: Action) => {
      if (!controller.signal.aborted) dispatch(action);
    };
    const failed = (err: unknown) => {
      if ((err as Error).name === "AbortError") return;
      commit({
        type: "routesFailed",
        noRoute: (err instanceof RoutingError || err instanceof TransitError) && err.noRoute,
        tooFar: err instanceof RoutingError && err.tooFar,
        limitM: err instanceof RoutingError ? err.limitM : undefined,
        tooMany: err instanceof TooManyRequests,
        busy: err instanceof TransitError && err.busy,
      });
    };
    const [pts, m, opts, when] = JSON.parse(key) as [
      LngLat[],
      typeof mode,
      // for transit only `{ sharing, wheelchair, regionalOnly, bikeOnBoard, parkRide, chances }` (`key`)
      RouteOptions,
      TripTime | null,
    ];
    if (m === "transit") {
      const { time, arriveBy } = when as TripTime;
      const requestedAt = Date.now();
      const load = (plan: TransitPlan, sharing?: "loading") => {
        commit({
          type: "itinerariesLoaded",
          requestedAt,
          itineraries: withWalk(plan),
          cursors: { earlier: plan.earlierCursor, later: plan.laterCursor },
          sharing,
        });
        void loadChances(plan, commit, controller.signal);
      };
      let listed = false;
      // MOTIS plans start → destination; intermediate stops are ignored for transit
      planInSteps(
        {
          from: pts[0] as LngLat,
          to: pts[pts.length - 1] as LngLat,
          arriveBy,
          missedChanges: true,
          chances: opts.chances,
          ...(time !== undefined ? { time } : {}),
          ...optionsQuery(opts),
        },
        controller.signal,
        (plan) => {
          listed = true;
          load(plan, "loading");
        },
      )
        .then((plan) => {
          if (!listed) return load(plan);
          commit({ type: "sharingLoaded", plan });
          // (the others have theirs from the first answer)
          if (plan.itineraries.some(usesSharing)) void loadChances(plan, commit, controller.signal);
        })
        // (the trips on the screen are right without the shared vehicles)
        .catch((err) => (listed ? commit({ type: "sharingLoaded" }) : failed(err)));
    } else if (track) {
      fetchTrackRoute(track, m, opts, controller.signal)
        .then((route) => commit({ type: "routesLoaded", routes: [route] }))
        .catch(failed);
    } else {
      fetchRoutes(pts, m, opts, controller.signal, when ?? undefined, {
        onEnriched: (routes) =>
          commit({
            type: "routesEnriched",
            routes,
            inspecting: !!document.querySelector(".turn-preview"),
          }),
        findMore: !navigating.current,
        underway: navigating.current,
        openTab: tab !== undefined,
        onReusable: tab
          ? (routes) => {
              saved[tab] = { key, requested, routes };
            }
          : undefined,
      })
        .then((routes) => commit({ type: "routesLoaded", routes }))
        .catch(failed);
    }
    return () => controller.abort();
  }, [active, complete, key, mode, track, dispatch, taken]);

  return null;
}
