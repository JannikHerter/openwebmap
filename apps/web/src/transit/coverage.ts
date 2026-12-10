import type { LngLat } from "../lib/geo.ts";
import { type Country, countryAt } from "../lib/region.ts";

/** The countries without timetables of their own yet (docs/data-sources/transit.md). */
const UNCOVERED: ReadonlySet<Country> = new Set(["be", "at", "ch", "li"]);

/**
 * The country of a trip that has no timetables of its own yet: Belgium's feeds need a
 * registration, Austria's an account, Switzerland's (which has Liechtenstein's buses) is too big
 * for the import so far. A trip that starts or ends there gets an explanation instead of a bare
 * "no route".
 */
export function outsideTransitCoverage(points: LngLat[]): Country | undefined {
  for (const p of points) {
    const country = countryAt(p);
    if (UNCOVERED.has(country)) return country;
  }
  return undefined;
}
