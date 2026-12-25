import type { LngLat } from "../lib/geo.ts";
import type { CountryAt } from "../lib/region.ts";

/** Timetable feeds are independent of road imports. The Swiss feed covers Liechtenstein too. */
const TIMETABLES: ReadonlySet<string> = new Set([
  "de",
  "nl",
  "lu",
  "ch",
  "li",
  "cz",
  "fr",
  "sk",
  "si",
  "hr",
  "rs",
  "al",
  "lv",
  "is",
  "fi",
  "no",
  "se",
  "ie",
  "at",
]);
/** Of those, the ones where the open timetables are only some regions' and cities'. */
const PARTLY: ReadonlySet<string> = new Set([
  "cz",
  "fr",
  "sk",
  "si",
  "hr",
  "rs",
  "al",
  "lv",
  "is",
  "at",
]);

/**
 * The country of the first waypoint without local timetables. Neighbouring countries' feeds
 * can still supply some cross-border connections (docs/data-sources/transit.md).
 */
export function outsideTransitCoverage(points: LngLat[], countryAt: CountryAt): string | undefined {
  return points.map((p) => countryAt(p)).find((c) => c && !TIMETABLES.has(c));
}

/** The country of the first waypoint where many timetables are missing. */
export function partialTransitCoverage(points: LngLat[], countryAt: CountryAt): string | undefined {
  return points.map((p) => countryAt(p)).find((c) => c && PARTLY.has(c));
}
