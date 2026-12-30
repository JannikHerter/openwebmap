import type { LngLat } from "../lib/geo.ts";
import type { MessageKey } from "../lib/i18n.ts";
import type { CountryAt } from "../lib/region.ts";

/** Timetable feeds are independent of road imports. The Swiss feed covers Liechtenstein too. */
const TIMETABLES: ReadonlySet<string> = new Set([
  "de",
  "nl",
  "be",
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
  "mc",
  "ro",
  "gb",
]);

/**
 * What the open timetables of a country lack: most trains (`noTrains`: a trip by bus must not look
 * as if there were no train; `noTrainsOrMetros`: some cities' metros too; `noTrainsOrWarsawMetro`
 * names the one that Warsaw's file lacks, `noTrainsOrNorthernIreland` the part of the United Kingdom
 * without any), many cities' and regions' buses, trams and
 * metros (`noCities`), or a bit of all
 * (`some`: only single regions, cities or operators).
 */
export type TransitGap =
  | "noTrains"
  | "noTrainsOrMetros"
  | "noTrainsOrWarsawMetro"
  | "noTrainsOrNorthernIreland"
  | "noCities"
  | "some";
/** What to say about it. */
export const TRANSIT_GAP_TEXTS: Record<TransitGap, MessageKey> = {
  noTrains: "transitNoTrains",
  noTrainsOrMetros: "transitNoTrainsOrMetros",
  noTrainsOrWarsawMetro: "transitNoTrainsOrWarsawMetro",
  noTrainsOrNorthernIreland: "transitNoTrainsOrNorthernIreland",
  noCities: "transitNoCities",
  some: "transitIncomplete",
};
export const GAPS: ReadonlyMap<string, TransitGap> = new Map([
  ["pt", "noTrainsOrMetros"],
  ["it", "noTrainsOrMetros"],
  ["pl", "noTrainsOrWarsawMetro"],
  ["gb", "noTrainsOrNorthernIreland"],
  ["hr", "noCities"],
  ["rs", "noTrains"],
  ["bg", "noTrains"],
  ["hu", "noTrains"],
  ["at", "noCities"],
  ["es", "noCities"],
  ["sk", "noCities"],
  ["ro", "noCities"],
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
  return gaps.find((g) => g.gap.startsWith("noTrains")) ?? gaps[0];
}
