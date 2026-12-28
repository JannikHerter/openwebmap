import { useCallback, useEffect } from "react";
import { SHARING_PAGE } from "../lib/url.ts";
import {
  type AppState,
  labelPending,
  tripCard,
  useAppState,
  useDispatch,
  type View,
} from "../state.tsx";
import { isMobile, useIsMobile } from "./layout.ts";

/** A small card's page in the history (`pageKey`): one entry, whatever place it shows. */
export const TRIP_CARD = "trip-card";

/** `useTripCard`, for a state outside of what is rendered. */
export const asTripCard = (state: AppState): boolean => tripCard(state) && !isMobile();

/**
 * Whether a place opened over the trip is a small card on the map: on big screens, where the
 * directions stay beside it. A phone has no room for both: there its card covers them.
 */
export function useTripCard(): boolean {
  const mobile = useIsMobile();
  return tripCard(useAppState()) && !mobile;
}

/** The view in the panel: beside such a small card still the directions. */
export function usePanelView(): View {
  const small = useTripCard();
  const { view } = useAppState();
  return small ? "directions" : view;
}

/** Before a small card goes: the focus in it goes back to the map, not to the page. */
export function leaveTripCard(): void {
  if (document.activeElement?.closest(".trip-card"))
    document.querySelector<HTMLElement>(".maplibregl-canvas")?.focus({ preventScroll: true });
}

/** Closes the place's card (a small one too), also by Escape. */
export function useClosePlace(): () => void {
  const state = useAppState();
  const small = useTripCard();
  const dispatch = useDispatch();
  const { view, details, overTrip } = state;
  const pending = labelPending(state);
  // Use the list's existing entry so browser Back doesn't reopen the card we just left. Over
  // direct rentals too: their own back arrow goes back in history, to the trip.
  const inHistory = !!(
    state.nearbyList ||
    state.fromDirectory ||
    (state.overTrip && (state.rentals || state.following) && !small)
  );
  const close = useCallback(() => {
    leaveTripCard();
    // (likewise the directions under a small card, and that card under its details)
    const { under } = (window.history.state ?? {}) as { under?: string };
    // (and on a phone the trip at its list with shared vehicles, which is a page too)
    const isUnder = small
      ? under?.startsWith("directions")
      : (details && under === TRIP_CARD) || (overTrip && under === SHARING_PAGE);
    if (inHistory || (isUnder && !pending)) window.history.back();
    else dispatch({ type: "closePlace" });
  }, [inHistory, small, details, overTrip, pending, dispatch]);

  // Escape closes it like its button (not while typing or in a panel/popup)
  useEffect(() => {
    if (view !== "place") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as Element | null;
      if (target?.closest("input, textarea, select, dialog, [role=dialog], .maplibregl-popup"))
        return;
      // a native dialog closes on Escape itself; the card behind it stays
      if (document.querySelector("dialog[open]")) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, close]);
  return close;
}
