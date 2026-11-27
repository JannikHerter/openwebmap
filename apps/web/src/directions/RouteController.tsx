import { useEffect, useRef } from "react";
import type { LngLat } from "../lib/geo.ts";
import {
  activeTrack,
  rememberTrack,
  storeRouteOptions,
  type TransitTime,
  useAppState,
  useDispatch,
} from "../state.tsx";
import { planTransit, TransitError } from "../transit/motis.ts";
import { fetchRoutes, fetchTrackRoute, type RouteOptions, RoutingError } from "./valhalla.ts";

/** Fetches routes whenever waypoints, mode or options change. Renders nothing. */
export function RouteController() {
  const state = useAppState();
  const { waypoints, mode, options, view, transitTime } = state;
  const track = mode === "transit" ? undefined : activeTrack(state);
  useEffect(() => rememberTrack(state.track), [state.track]);
  const dispatch = useDispatch();
  const active = view === "directions" || view === "navigating";
  const points = waypoints.filter((w) => w !== null).map((w) => w.lngLat);
  const complete = waypoints.every((w) => w !== null) && points.length >= 2;
  // public transport ignores the street options; bike and walking times don't depend on the clock
  const key = JSON.stringify([
    points,
    mode,
    // transit uses only these options: other changes mustn't plan the trip again
    mode === "transit" ? { sharing: options.sharing, wheelchair: options.wheelchair } : options,
    mode === "transit" || mode === "auto" ? transitTime : null,
    state.routeAttempt ?? 0,
  ]);

  // remember vehicle, bike type, avoid options … on this device; not the ones a shared link
  // opened with (on mount), only what the user changes afterwards
  const firstOptions = useRef(true);
  useEffect(() => {
    if (firstOptions.current) {
      firstOptions.current = false;
      return;
    }
    storeRouteOptions(options);
  }, [options]);

  useEffect(() => {
    if (!active || !complete) return;
    const controller = new AbortController();
    dispatch({ type: "routesLoading" });
    const failed = (err: unknown) => {
      if ((err as Error).name === "AbortError") return;
      dispatch({
        type: "routesFailed",
        noRoute: (err instanceof RoutingError || err instanceof TransitError) && err.noRoute,
        tooFar: err instanceof RoutingError && err.tooFar,
      });
    };
    const [pts, m, opts, when] = JSON.parse(key) as [
      LngLat[],
      typeof mode,
      // for transit only `{ sharing, wheelchair }` (see `key`)
      RouteOptions,
      TransitTime | null,
    ];
    if (m === "transit") {
      const { time, arriveBy } = when as TransitTime;
      // MOTIS plans start → destination; intermediate stops are ignored for transit
      planTransit(
        {
          from: pts[0] as LngLat,
          to: pts[pts.length - 1] as LngLat,
          arriveBy,
          ...(time !== undefined ? { time } : {}),
          ...(opts.sharing ? { sharing: true } : {}),
          ...(opts.wheelchair ? { wheelchair: true } : {}),
        },
        controller.signal,
      )
        .then((plan) =>
          dispatch({
            type: "itinerariesLoaded",
            itineraries: plan.itineraries,
            cursors: { earlier: plan.earlierCursor, later: plan.laterCursor },
          }),
        )
        .catch(failed);
    } else if (track) {
      fetchTrackRoute(track, m, opts, controller.signal)
        .then((route) => dispatch({ type: "routesLoaded", routes: [route] }))
        .catch(failed);
    } else {
      fetchRoutes(pts, m, opts, controller.signal, when ?? undefined, (routes) =>
        dispatch({ type: "routesEnriched", routes }),
      )
        .then((routes) => dispatch({ type: "routesLoaded", routes }))
        .catch(failed);
    }
    return () => controller.abort();
  }, [active, complete, key, track, dispatch]);

  return null;
}
