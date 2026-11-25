import type { LngLat } from "../lib/geo.ts";
import { countryAt } from "../lib/region.ts";

/**
 * No Belgian timetables are imported yet (the feeds need a registration,
 * docs/data-sources/transit.md), so a trip that starts or ends there gets an explanation
 * instead of a bare "no route".
 */
export function outsideTransitCoverage(points: LngLat[]): boolean {
  return points.some((p) => countryAt(p) === "be");
}
