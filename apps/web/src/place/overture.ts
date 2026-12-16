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

const NAMES: Record<string, string> = { meta: "Meta", AllThePlaces: "All the Places" };
const LICENSES: Record<string, string> = { Foursquare: "Apache-2.0", AllThePlaces: "CC0 1.0" };

/** The source of an Overture place ("meta", "Foursquare" …), undefined for any other place. */
export function overtureSource(place: Place): string | undefined {
  return place.osm ? undefined : place.tags?.[OVERTURE_SOURCE] || undefined;
}

/**
 * An Overture place in a link (`ov`: its source, `ovid`: its id), so that a shared or reloaded
 * place still names its source, and a report says it isn't in OSM. Ported to the Android app's
 * placeLink (Share.kt).
 */
export function overtureParams(place: Place): [string, string][] {
  const source = overtureSource(place);
  if (!source) return [];
  const id = place.tags?.[OVERTURE_ID];
  return id
    ? [
        ["ov", source],
        ["ovid", id],
      ]
    : [["ov", source]];
}

/** The tags back from a link (Android: placeLinkIn, Incoming.kt); words only, as a link may be made up. */
export function overtureTagsFrom(params: URLSearchParams): Record<string, string> | undefined {
  const source = params.get("ov");
  if (!source || !/^[A-Za-z][\w-]{0,31}$/.test(source)) return undefined;
  const id = params.get("ovid");
  return {
    [OVERTURE_SOURCE]: source,
    ...(id && /^[\w-]{1,64}$/.test(id) ? { [OVERTURE_ID]: id } : {}),
  };
}

/** "Overture Maps Foundation · Foursquare (Apache-2.0)": the licence names become links. */
export function overtureCredit(source: string): string {
  const license = LICENSES[source] ?? "CDLA-Permissive-2.0";
  return `Overture Maps Foundation · ${NAMES[source] ?? source} (${license})`;
}
