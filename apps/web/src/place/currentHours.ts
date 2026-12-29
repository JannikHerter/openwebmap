import type { LngLat } from "../lib/geo.ts";
import { zoneAt } from "../lib/zone.ts";
import { type OpenState, placeNow } from "./openingHours.ts";

/**
 * Call refresh once at the first change in this card or list, or at local midnight.
 * nextChange uses the place's wall clock, so compare it with placeNow in the same zone.
 * Recheck on the hour for daylight saving time. Nothing runs in a hidden tab.
 */
export function onHoursChange(entries: [LngLat, OpenState | undefined][], refresh: () => void) {
  const start = Date.now();
  const clocks = new Map<string, { from: number; until: number }>();
  for (const [at, state] of entries) {
    if (!state) continue;
    const zone = zoneAt(at);
    let clock = clocks.get(zone);
    if (!clock) {
      const now = placeNow(start, zone);
      clock = { from: +now, until: now.setHours(24, 0, 0, 0) };
      clocks.set(zone, clock);
    }
    if (state.nextChange) clock.until = Math.min(clock.until, +state.nextChange);
  }
  if (!clocks.size) return;

  let timer: ReturnType<typeof setTimeout>;
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
  };
  function check() {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = Date.now();
    const hour = 3_600_000;
    let wait = hour - (now % hour);
    for (const [zone, { from, until }] of clocks) {
      // placeNow is precise to the second. Keep the fraction for a timer on the boundary.
      const local = +placeNow(now, zone) + (now % 1000);
      if (local < from || local >= until) {
        stop();
        refresh();
        return;
      }
      wait = Math.min(wait, until - local);
    }
    timer = setTimeout(check, wait);
  }
  document.addEventListener("visibilitychange", check);
  check();
  return stop;
}
