import type { Place } from "../search/photon.ts";
import { kindLabel } from "./osmLabels.ts";

/**
 * The names a Commons photo taken nearby is matched by: in the user's language and the local
 * one ("Sint-Romboutskathedraal / Cathédrale Saint-Rombaut"). None for a dropped pin (its name
 * is the nearest place's, or its coordinates) or a nameless map POI, which is named by its kind
 * ("Bench" would find any bench nearby).
 */
export function mediaNames(place: Place): string | undefined {
  if (place.isPin) return undefined;
  const own = place.name === kindLabel(place.category) ? undefined : place.name;
  return [...new Set([own, place.tags?.name].filter(Boolean))].join(" / ") || undefined;
}
