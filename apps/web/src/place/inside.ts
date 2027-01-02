import { withTimeout } from "../lib/http.ts";
import { levelParts } from "../map/indoor.ts";
import { normalize } from "../search/intent.ts";
import { type Place, photonLang, placeFromPhoton } from "../search/photon.ts";
import { CATEGORIES } from "../ui/categories.ts";

/**
 * "At this place": the shops, cafés and services inside a venue, from the geocoder's
 * /inside (apps/geocoder/src/venues.rs): the index's places whose point lies in the venue's
 * OSM outline — for a station mapped as a node, the station buildings around it.
 */

/** Kinds of places with contents worth listing (the geocoder's venues::group_of). */
const VENUES = new Set([
  "shop=mall",
  "shop=department_store",
  "building=train_station",
  "public_transport=station",
  "railway=station",
  "aeroway=aerodrome",
  "aeroway=terminal",
  "tourism=museum",
  "tourism=zoo",
  "tourism=theme_park",
  "amenity=hospital",
  "amenity=university",
  "amenity=exhibition_centre",
  "amenity=conference_centre",
  "leisure=stadium",
]);

export function isVenue(place: Place): boolean {
  return !!place.osm && !place.isPin && !!place.category && VENUES.has(place.category);
}

export interface Inside {
  /** The venue found: its OSM id, name and the box around all its parts [w, s, e, n]. */
  venue: { osm: string; name?: string; bbox: [number, number, number, number]; parts: number };
  /** Most important first. */
  places: Place[];
}

/** At most this many places come back (the geocoder's limit). */
export const MAX_INSIDE = 200;

/** In display order. Use the same OSM tags as Nearby and Android's Inside.kt. */
export const INSIDE_KINDS = [
  "addPlaceFood",
  "insideShops",
  "sights",
  "insideArt",
  "toilets",
  "addPlaceOther",
] as const;
type InsideKind = (typeof INSIDE_KINDS)[number];
export interface DirectoryFilters {
  query: string;
  kind: InsideKind | null;
}

const kindsByTag = new Map<string, InsideKind>();
for (const { id, osmTags } of CATEGORIES) {
  const kind =
    id === "sights" || id === "toilets"
      ? id
      : id === "restaurant" || id === "cafe" || id === "bar"
        ? "addPlaceFood"
        : null;
  if (kind) for (const tag of osmTags) kindsByTag.set(tag.replace(":", "="), kind);
}

export function insideKind({ category = "" }: Place): InsideKind {
  const kind = kindsByTag.get(category);
  if (kind) return kind;
  if (category.startsWith("shop=")) return "insideShops";
  if (category === "tourism=artwork" || category === "historic=memorial") return "insideArt";
  return "addPlaceOther";
}

export function filteredFloors(places: Place[], { query, kind }: DirectoryFilters): FloorGroup[] {
  const name = normalize(query);
  return groupByFloor(
    places.filter(
      (p) => (!kind || insideKind(p) === kind) && (!name || normalize(p.name).includes(name)),
    ),
  );
}

export async function placesInside(place: Place, signal?: AbortSignal): Promise<Inside | null> {
  if (!place.osm || !place.category) return null;
  const [key = "", value = ""] = place.category.split("=");
  const params = new URLSearchParams({
    lon: place.lngLat[0].toFixed(6),
    lat: place.lngLat[1].toFixed(6),
    osm: `${place.osm.type[0]?.toUpperCase()}${place.osm.id}`,
    osm_key: key,
    osm_value: value,
    limit: String(MAX_INSIDE),
    lang: photonLang,
  });
  const res = await fetch(`/api/search/inside?${params}`, { signal: withTimeout(signal) });
  // an older geocoder (or the Photon fallback) has no /inside: no section, no error
  if (!res.ok) return null;
  const data = (await res.json()) as {
    features: Parameters<typeof placeFromPhoton>[0][];
    venue?: Inside["venue"];
  };
  if (!data.venue) return null;
  const places = data.features.map(placeFromPhoton).filter((p) => p.name);
  return { venue: data.venue, places };
}

/** The single levels of an OSM `level` value: "0;1" → ["0", "1"], "-1" → ["-1"]. */
export function levelsOfPlace(place: Place): string[] {
  const level = place.tags?.level;
  if (!level) return [];
  return [...new Set(levelParts(level))].filter((l) => /^-?\d+(\.\d+)?$/.test(l));
}

export interface FloorGroup {
  /** "0", "-1" …; undefined: places without a (usable) level */
  level: string | undefined;
  places: Place[];
}

/**
 * The places by floor, lowest first, places without a level last. A place on several
 * levels ("0;1", an escalator-linked shop) is listed under its lowest one. Within a floor
 * the order stays (most important first).
 */
export function groupByFloor(places: Place[]): FloorGroup[] {
  const groups = new Map<string | undefined, Place[]>();
  for (const p of places) {
    const levels = levelsOfPlace(p).sort((a, b) => Number(a) - Number(b));
    const key = levels[0];
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  return [...groups.entries()]
    .map(([level, list]) => ({ level, places: list }))
    .sort((a, b) =>
      a.level === undefined ? 1 : b.level === undefined ? -1 : Number(a.level) - Number(b.level),
    );
}
