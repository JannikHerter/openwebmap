import { t } from "../lib/i18n.ts";

/**
 * Start, stops and destination: what the router takes (`max_locations` in
 * scripts/data/valhalla-limits.sh), as in the Android app (`MAX_VIA_STOPS`).
 */
export const MAX_WAYPOINTS = 10;

/** Said where another stop would be too many. */
export const maxStops = () => t("maxStops", { n: MAX_WAYPOINTS - 2 });

/** A copy of `items` with the item at `from` moved to `to` (the others keep their order). */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= items.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}
