import { distanceM } from "../lib/geo.ts";
import type { Place } from "./photon.ts";

type Result = Pick<Place, "category" | "tags" | "lngLat">;

export const STATION_M = 500;
export const isStation = (p: Result) =>
  p.category === "railway=station" || p.category === "public_transport=station";

/**
 * A historic station can be a former one. Only the same Wikidata item nearby identifies
 * the working station, even when it uses a shorter name ("Hbf"). Keep the higher rank.
 * The phone's start page has one answer. The full app can look across all of them.
 */
export function stationsForListings<T extends Result>(
  places: T[],
  stations = places.filter(isStation),
): T[] {
  const listed = (p: T) => p.category === "historic=railway_station";
  if (!stations.length || !places.some(listed)) return places;
  const replace = (p: T) => {
    const item = p.tags?.wikidata;
    if (!listed(p) || !item || !/^Q\d+$/.test(item)) return p;
    return (
      stations.find(
        (s) => s.tags?.wikidata === item && distanceM(s.lngLat, p.lngLat) < STATION_M,
      ) ?? p
    );
  };
  return [...new Set(places.map(replace))];
}
