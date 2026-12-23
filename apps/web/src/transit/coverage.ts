import type { LngLat } from "../lib/geo.ts";
import type { CountryAt } from "../lib/region.ts";

/** Timetable feeds are independent of road imports. The Swiss feed covers Liechtenstein too. */
const TIMETABLES: ReadonlySet<string> = new Set(["de", "nl", "lu", "ch", "li"]);

/**
 * The country of the first waypoint without local timetables. Neighbouring countries' feeds
 * can still supply some cross-border connections (docs/data-sources/transit.md).
 */
export function outsideTransitCoverage(points: LngLat[], countryAt: CountryAt): string | undefined {
  return points.map((p) => countryAt(p)).find((c) => c && !TIMETABLES.has(c));
}
