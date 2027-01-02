import { expandAbbreviations, type Place } from "./photon.ts";
import { isStation } from "./stationListings.ts";

/**
 * Search as you type. The suggestions used to wait for a pause of 250 ms in typing: at an
 * ordinary pace (a key every ~110 ms) nothing showed until the whole name was typed. Now a
 * search goes out on the key at a slower pace. Once keys come in a burst, searches are
 * batched until typing stops. Results stay on screen, narrowed to what still matches,
 * until the next ones arrive.
 */

/** In a burst, search this long after the last key … */
export const DEBOUNCE_MS = 120;
/** … or this long after the previous search, whichever comes first. */
export const MAX_WAIT_MS = 300;

/** How long to wait before searching for what is typed now (ms, as performance.now()). */
export function searchDelay(now: number, lastSent: number | undefined, batching: boolean): number {
  if (lastSent === undefined) return 0;
  // At most two keys per interval: waiting would still send one search per key.
  // Once batching, keep the same cadence until a full interval passes without a search.
  if (!batching && now - lastSent >= MAX_WAIT_MS / 2) return 0;
  return Math.max(0, Math.min(DEBOUNCE_MS, lastSent + MAX_WAIT_MS - now));
}

/** Enter can send a queued search early. Once sent, typing on leaves it in flight. */
export function scheduleSearch(search: () => void, delay: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const sendNow = () => {
    if (timer === undefined) return;
    cancel();
    search();
  };
  if (delay) timer = setTimeout(sendNow, delay);
  else search();
  return { sendNow, cancel };
}

const fold = (s: string) =>
  s
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u00df/g, "ss");

const words = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * The results of an earlier query that still fit what is typed now: the user typed on
 * ("Kölner D" → "Kölner Do"), and every word typed starts a word of the place's name, address
 * or native name. Results of a query that isn't the start of the typed text (a word deleted,
 * another one typed) aren't shown: clicking one would open a place the user no longer asks
 * for.
 */
export function stillMatching(results: Place[], resultsFor: string, typed: string): Place[] {
  if (!resultsFor || !fold(typed).startsWith(fold(resultsFor))) return [];
  if (fold(typed) === fold(resultsFor)) return results;
  const wanted = words(expandAbbreviations(typed));
  return results.filter((place) => {
    const expanded = isStation(place) ? expandAbbreviations(place.name) : undefined;
    const have = words(
      [place.name, expanded, place.address, place.tags?.name].filter(Boolean).join(" "),
    );
    return wanted.every((w) => have.some((h) => h.startsWith(w)));
  });
}
