/**
 * Places from Overture Maps that OSM doesn't have (scripts/data/build-overture.sh, ADR 0020):
 * the card names where they come from, with the source's licence. Overture's places are
 * CDLA-Permissive-2.0, Foursquare's Apache-2.0 (its NOTICE: the legal notice), All the Places'
 * CC0. Ported to the Android app as `core/place/Overture.kt`.
 */
import type { Place } from "../search/photon.ts";

/** The tag the search index carries an Overture place's source in. */
export const OVERTURE_SOURCE = "overture:source";
export const OVERTURE_ID = "overture:id";

/**
 * The sources whose licence the build checked (overture-places.sql's `licensed`; a test keeps
 * the two equal): a link or a file names one of these, or no Overture place.
 */
export const OVERTURE_SOURCES = [
  "meta",
  "BrightQuery",
  "Microsoft",
  "Foursquare",
  "Uberall",
  "AllThePlaces",
  "Krick",
  "PinMeTo",
  "DAC",
  "OpenTravel",
  "RenderSEO",
  "Birdeye",
];

const NAMES = new Map([
  ["meta", "Meta"],
  ["AllThePlaces", "All the Places"],
]);
const LICENSES = new Map([
  ["Foursquare", "Apache-2.0"],
  ["AllThePlaces", "CC0 1.0"],
]);

/** The source of an Overture place ("meta", "Foursquare" …), undefined for any other place. */
export function overtureSource(place: Place): string | undefined {
  return place.osm ? undefined : place.tags?.[OVERTURE_SOURCE] || undefined;
}

/** The id of an Overture place, undefined for any other place or when it isn't known. */
export function overtureId(place: Place): string | undefined {
  return overtureSource(place) ? place.tags?.[OVERTURE_ID] || undefined : undefined;
}

/**
 * An Overture place in a link (`ov`: its source, `ovid`: its id), so that a shared or reloaded
 * place still names its source, and a report says it isn't in OSM. Ported to the Android app's
 * placeLink (Share.kt).
 */
export function overtureParams(place: Place): [string, string][] {
  const source = overtureSource(place);
  if (!source) return [];
  const id = overtureId(place);
  return id
    ? [
        ["ov", source],
        ["ovid", id],
      ]
    : [["ov", source]];
}

/**
 * The tags of an Overture place from a link or a file (Android: overtureTags): a checked source,
 * an id of word characters; undefined for anything else, as it may be made up.
 */
export function overtureTags(
  source: string | null | undefined,
  id: string | null | undefined,
): Record<string, string> | undefined {
  if (!source || !OVERTURE_SOURCES.includes(source)) return undefined;
  return {
    [OVERTURE_SOURCE]: source,
    ...(id && /^[\w-]{1,64}$/.test(id) ? { [OVERTURE_ID]: id } : {}),
  };
}

/** The tags back from a link's `ov` and `ovid` (Android: placeLinkIn, Incoming.kt). */
export function overtureTagsFrom(params: URLSearchParams): Record<string, string> | undefined {
  return overtureTags(params.get("ov"), params.get("ovid"));
}

/** An Overture place in a shared list or an exported file: "Foursquare/<id>" or "Foursquare". */
export function overtureRef(place: Place): string | undefined {
  const source = overtureSource(place);
  if (!source) return undefined;
  const id = overtureId(place);
  return id ? `${source}/${id}` : source;
}

/** The tags back from overtureRef's text. */
export function overtureTagsFromRef(ref: unknown): Record<string, string> | undefined {
  if (typeof ref !== "string") return undefined;
  const slash = ref.indexOf("/");
  return slash < 0
    ? overtureTags(ref, undefined)
    : overtureTags(ref.slice(0, slash), ref.slice(slash + 1));
}

/** "Overture Maps Foundation · Foursquare (Apache-2.0)": the licence names become links. */
export function overtureCredit(source: string): string {
  const license = LICENSES.get(source) ?? "CDLA-Permissive-2.0";
  return `Overture Maps Foundation · ${NAMES.get(source) ?? source} (${license})`;
}
