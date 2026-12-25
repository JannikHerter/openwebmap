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
  "es",
  "pt",
  "it",
  "pl",
  "dk",
  "lt",
  "bg",
  "cy",
  "hu",
  "ee",
  "gr",
  "be",
]);

/**
 * What the open timetables of a country lack: most trains (`noTrains`: a trip by bus must not look
 * as if there were no train; `noTrainsOrWarsawMetro` names the metro too, which Warsaw's file
 * lacks), many cities' buses, trams and metros (`noCities`), or a bit of all
 * (`some`: only single regions, cities or operators). `onlyWallonia` is Belgium: no trains, and nothing local elsewhere.
 */
export type TransitGap =
  | "noTrains"
  | "noTrainsOrWarsawMetro"
  | "noCities"
  | "onlyWallonia"
  | "some";
export const GAPS: ReadonlyMap<string, TransitGap> = new Map([
  ["pt", "noTrains"],
  ["it", "noTrains"],
  ["pl", "noTrainsOrWarsawMetro"],
  ["sk", "noTrains"],
  ["hr", "noTrains"],
  ["rs", "noTrains"],
  ["bg", "noTrains"],
  ["hu", "noTrains"],
  ["gr", "noTrains"],
  ["be", "onlyWallonia"],
  ["at", "noCities"],
  ["es", "noCities"],
  ["cz", "some"],
  ["fr", "some"],
  ["si", "some"],
  ["al", "some"],
  ["lv", "some"],
  ["is", "some"],
]);

/**
 * The country of the first waypoint without local timetables. Neighbouring countries' feeds
 * can still supply some cross-border connections (docs/data-sources/transit.md).
 */
export function outsideTransitCoverage(points: LngLat[], countryAt: CountryAt): string | undefined {
  return points.map((p) => countryAt(p)).find((c) => c && !TIMETABLES.has(c));
}

/** The country of the first waypoint where many timetables are missing, one without trains first. */
export function partialTransitCoverage(
  points: LngLat[],
  countryAt: CountryAt,
): { country: string; gap: TransitGap } | undefined {
  const gaps = points.flatMap((p) => {
    const country = countryAt(p);
    const gap = country && GAPS.get(country);
    return country && gap ? [{ country, gap }] : [];
  });
  return gaps.find((g) => g.gap.startsWith("noTrains") || g.gap === "onlyWallonia") ?? gaps[0];
}
