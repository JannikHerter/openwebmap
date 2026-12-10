import type { Place } from "./photon.ts";

/**
 * The search results with the user's own matches (saved and recent places) put in: first, but
 * after a chain's nearest stores when the results have some ("ikea" near Riedlingen: Ulm's
 * store before the IKEA in Hamburg the user went to once), in the order the search put them
 * (a city or landmark it put first stays first).
 */
export function withOwnMatches(results: Place[], stores: Place[], own: Place[]): Place[] {
  const ids = new Set(stores.map((p) => p.id));
  const last = results.findLastIndex((p) => ids.has(p.id));
  return [...results.slice(0, last + 1), ...own, ...results.slice(last + 1)];
}
