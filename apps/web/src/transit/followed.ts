import { useEffect } from "react";
import { readStored, useStored, writeStored } from "../lib/storage.ts";
import type { AppState } from "../state.tsx";
import type { FollowedTrip } from "./following.ts";

/** The trip by public transport somebody is on, as this device keeps it: phones forget pages. */

const KEY = "following";
/** In this tab its page is open: a reload opens it again. */
const OPEN = "owm:following-open";

/** So long after it should have ended a trip is not offered any more, and deleted. */
export const OVER_MS = 3 * 3_600_000;

/** (What another version of the app kept in another form is none.) */
const running = (followed: FollowedTrip | null) =>
  followed?.trip &&
  Array.isArray(followed.trip.legs) &&
  (followed.end ?? followed.trip.end) + OVER_MS > Date.now()
    ? followed
    : undefined;

/** The trip, unless it is long over, and what keeps another one (or none). */
export function useFollowedTrip() {
  const [followed, keep] = useStored<FollowedTrip | null>(KEY, null);
  const now = running(followed);
  const isOver = !!followed && !now;
  // (where somebody went is nobody's business any more, also on their own device)
  // biome-ignore lint/correctness/useExhaustiveDependencies: also one that an answer has kept since
  useEffect(() => {
    if (isOver) keep(null);
  }, [isOver, followed, keep]);
  return [now, keep] as const;
}

/** The trip as it is kept now, for a page of the history that showed it. */
export const readFollowed = () => running(readStored<FollowedTrip | null>(KEY, null));

export function rememberOpen(open: boolean): void {
  try {
    if (open) sessionStorage.setItem(OPEN, "1");
    else sessionStorage.removeItem(OPEN);
  } catch {
    // storage blocked: a reload shows the connections
  }
}

/** The app as it opens, with the followed trip if this tab showed it. */
export function withFollowed(state: AppState): AppState {
  if (readStored(KEY, null) && !readFollowed()) writeStored(KEY, null);
  try {
    if (state.view !== "directions" || !sessionStorage.getItem(OPEN)) return state;
  } catch {
    return state;
  }
  const following = readFollowed();
  return following ? { ...state, following } : state;
}
