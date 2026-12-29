import { readStored } from "../lib/storage.ts";

/**
 * The trip under way, kept on this device (localStorage) so that navigation can go on after the
 * browser dropped the tab or the phone restarted: KeptNavigation.tsx writes and offers it. Here is
 * only what every start of the app needs. In two parts, since the route can be some 100 kB and the
 * rest is written every minute.
 */
export const TRIP_KEY = "trip";
export const TRIP_ROUTE_KEY = "trip-route";

/** So long after its last sign of life a trip is still offered: a long break, not yesterday's trip. */
export const TRIP_LASTS_MS = 4 * 3_600_000;

export function forgetTrip(): void {
  try {
    for (const key of [TRIP_KEY, TRIP_ROUTE_KEY]) localStorage.removeItem(`owm:${key}`);
  } catch {
    // storage blocked: nothing was kept
  }
}

/** Whether to ask about a trip at this start. One that is over its time, or broken, goes. */
export function tripWaits(now = Date.now()): boolean {
  const at = readStored<{ at?: unknown } | null>(TRIP_KEY, null)?.at;
  // (a little into the future: the clock was corrected meanwhile)
  if (typeof at !== "number" || Math.abs(now - at) > TRIP_LASTS_MS) {
    forgetTrip();
    return false;
  }
  const { hash, search } = window.location;
  const params = new URLSearchParams(search);
  if (params.has("simulate") || params.has("live")) return false;
  // A page that was open before (a reload, a dropped tab), or the app opened by itself. A link shows
  // what it is for, and the trip waits for the next start.
  const again = (window.history.state as { owm?: unknown } | null)?.owm !== undefined;
  return again || (!search && /^(#map=.*)?$/.test(hash));
}
