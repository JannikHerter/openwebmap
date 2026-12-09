import type { Place } from "../search/photon.ts";

/**
 * The key of a place's outline in the tiles ("r964239"): only boundary relations are in them.
 * Search gives a city or country as `place=city` / `boundary=administrative`; a park or a
 * station that is a relation too has no outline, and its card loads no boundary tiles.
 */
export function outlineKey(place: Place | undefined): string | undefined {
  const osm = place?.osm;
  const category = place?.category ?? "";
  if (osm?.type !== "relation" || !/^(place|boundary)=/.test(category)) return undefined;
  return `r${osm.id}`;
}
