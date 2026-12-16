package org.openwebmap.app.core.place

import org.openwebmap.app.core.model.Place

/*
 * Places from Overture Maps that OSM doesn't have (scripts/data/build-overture.sh, ADR 0020):
 * the card names where they come from, with the source's licence. A port of the web app's
 * apps/web/src/place/overture.ts.
 */

/** The tag the search index carries an Overture place's source in. */
const val OVERTURE_SOURCE = "overture:source"
const val OVERTURE_ID = "overture:id"

private val NAMES = mapOf("meta" to "Meta", "AllThePlaces" to "All the Places")
private val LICENSES = mapOf("Foursquare" to "Apache-2.0", "AllThePlaces" to "CC0 1.0")

/** The source of an Overture place ("meta", "Foursquare" …), null for any other place. */
fun overtureSource(place: Place): String? =
    if (place.osmId != null) null else place.tags[OVERTURE_SOURCE]?.takeIf { it.isNotEmpty() }

/**
 * An Overture place in a link (`ov`: its source, `ovid`: its id), so that a shared place still
 * names its source, and a report says it isn't in OSM (web: overtureParams).
 */
fun overtureParams(place: Place): List<Pair<String, String>> {
    val source = overtureSource(place) ?: return emptyList()
    val id = place.tags[OVERTURE_ID]?.takeIf { it.isNotEmpty() }
    return if (id != null) listOf("ov" to source, "ovid" to id) else listOf("ov" to source)
}

private val SOURCE_PARAM = Regex("^[A-Za-z][\\w-]{0,31}$")
private val ID_PARAM = Regex("^[\\w-]{1,64}$")

/** The tags back from a link (web: overtureTagsFrom); words only, as a link may be made up. */
fun overtureTagsFrom(params: Map<String, String>): Map<String, String>? {
    val source = params["ov"]?.takeIf(SOURCE_PARAM::matches) ?: return null
    val id = params["ovid"]?.takeIf(ID_PARAM::matches)
    return if (id != null) mapOf(OVERTURE_SOURCE to source, OVERTURE_ID to id) else mapOf(OVERTURE_SOURCE to source)
}

/** "Overture Maps Foundation · Foursquare (Apache-2.0)": the licence names become links. */
fun overtureCredit(source: String): String =
    "Overture Maps Foundation · ${NAMES[source] ?: source} (${LICENSES[source] ?: "CDLA-Permissive-2.0"})"
