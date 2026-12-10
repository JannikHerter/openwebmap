import type { LngLat } from "../lib/geo.ts";
import { countryAt } from "../lib/region.ts";

/**
 * The country of a trip that has no timetables of its own yet: Belgium's feeds need a
 * registration, Austria's an account (docs/data-sources/transit.md). A trip that starts or ends
 * there gets an explanation instead of a bare "no route".
 */
export function outsideTransitCoverage(points: LngLat[]): "be" | "at" | undefined {
  for (const p of points) {
    const country = countryAt(p);
    if (country === "be" || country === "at") return country;
  }
  return undefined;
}
