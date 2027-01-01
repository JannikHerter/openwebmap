import { useEffect, useRef } from "react";
import { type Action, type AppState, routeRequestKey, type TransitPage } from "../state.tsx";
import { loadChances } from "./chances.ts";
import { optionsQuery, planTransit, TransitError } from "./motis.ts";
import { usesSharing } from "./preferences.ts";

/**
 * The trip a page belongs to: an answer for another trip (swapped ends, new time, other options
 * such as "local and regional only") or for the list from before a refresh must not be merged.
 */
export const pagedTrip = (state: AppState) =>
  `${routeRequestKey(state)} ${state.transitRequestedAt}`;

export const cursorsOf = (state: AppState, shared: boolean) =>
  shared ? state.sharing?.cursors : state.transitCursors;

/** The connections before or after those of one list. `shared`: the one with shared vehicles. */
export async function askPage(
  state: AppState,
  page: TransitPage,
  shared: boolean,
  signal: AbortSignal,
) {
  const { waypoints, transitTime, sharing, options } = state;
  const cursor = cursorsOf(state, shared)?.[page];
  const from = waypoints[0];
  const to = waypoints[waypoints.length - 1];
  if (!from || !to || !cursor) return;
  const plan = await planTransit(
    {
      from: from.lngLat,
      to: to.lngLat,
      arriveBy: transitTime.arriveBy,
      cursor,
      missedChanges: true,
      chances: options.chances,
      ...(transitTime.time !== undefined ? { time: transitTime.time } : {}),
      ...optionsQuery(options),
      // (of two lists the first has none)
      ...(sharing && !shared ? { sharing: false } : {}),
    },
    signal,
  );
  const itineraries = shared ? plan.itineraries.filter(usesSharing) : plan.itineraries;
  return {
    loaded: {
      type: "itinerariesLoaded",
      itineraries,
      cursors: { earlier: plan.earlierCursor, later: plan.laterCursor },
      page,
      sharing: shared ? "page" : undefined,
    } satisfies Action,
    ...(itineraries.length ? { chances: plan.chances } : {}),
  };
}

/** When the second list is empty, the page it is still checking for shared vehicles. */
export function sharedPage(sharing: AppState["sharing"]) {
  return sharing?.behind?.find(({ page }) => sharing.cursors?.[page]);
}

/**
 * While there are no trips with shared vehicles, their list has no buttons of its own: it follows
 * the first one, page by page, once its own first answer is there. Not in the panel, which goes
 * when a place is opened over the trip.
 */
export function useSharedPages(state: AppState, dispatch: (action: Action) => void): void {
  const { sharing, itineraries } = state;
  // (an object of its own for each time it was asked for: the next one starts after a failed one)
  const asked = sharing && !itineraries.some(usesSharing) ? sharedPage(sharing) : undefined;
  const trip = pagedTrip(state);
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    if (!asked || !trip) return;
    const { page } = asked;
    const controller = new AbortController();
    askPage(latest.current, page, true, controller.signal).then(
      (found) => {
        if (controller.signal.aborted) return;
        dispatch(found?.loaded ?? { type: "sharedPageFailed", page });
        if (found) void loadChances(found, dispatch);
      },
      (err) => {
        const noRoute = err instanceof TransitError && err.noRoute;
        if (!controller.signal.aborted) dispatch({ type: "sharedPageFailed", page, noRoute });
      },
    );
    return () => controller.abort();
  }, [asked, trip, dispatch]);
}
