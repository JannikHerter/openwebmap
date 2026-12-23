import type { LngLat } from "../lib/geo.ts";
import { type Country, countryAt } from "../lib/region.ts";

/** Timetable feeds are independent of road imports. The Swiss feed covers Liechtenstein too. */
const TIMETABLES: ReadonlySet<Country> = new Set(["de", "nl", "lu", "ch", "li"]);

/**
 * Report the first waypoint without local timetables. Neighbouring countries' feeds
 * can still supply some cross-border connections (docs/data-sources/transit.md).
 */
export function outsideTransitCoverage(points: LngLat[]): Country | undefined {
  for (const p of points) {
    const country = countryAt(p);
    if (!TIMETABLES.has(country)) return country;
  }
  return undefined;
}

export function timetableNotice(country: string, partial: boolean) {
  if (country === "be") return partial ? "transitPartlyBelgium" : "transitNotInBelgium";
  if (country === "at") return partial ? "transitPartlyAustria" : "transitNotInAustria";
  return "transitTimetablesMissing";
}
