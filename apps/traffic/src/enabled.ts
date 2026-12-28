import type { TrafficSource } from "./sources/types.ts";

/**
 * Which sources a deployment polls. A source runs only when its country (`info.country`) is
 * one the map data covers: a feed of a country without a routing graph would cost requests,
 * memory and match attempts for nothing. So a new country's source is written, listed in
 * `sources/all.ts`, and stays off until the region has that country.
 *
 * `wanted` (`TRAFFIC_SOURCES`) is "all" and/or source ids. An id named there runs whatever the
 * region is (to try a source on another graph), and naming it is the only way to run a source
 * that is `optIn`: "all,<id>" adds one to the usual ones.
 */
export function enabledSources(
  sources: readonly TrafficSource[],
  wanted: string,
  countries: readonly string[],
): TrafficSource[] {
  const names = new Set(wanted.split(",").map((s) => s.trim()));
  const region = new Set(countries.map((c) => c.trim().toLowerCase()));
  return sources.filter(
    (s) =>
      names.has(s.info.id) ||
      (names.has("all") && !s.optIn && region.has(s.info.country.toLowerCase())),
  );
}
