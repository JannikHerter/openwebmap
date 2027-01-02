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

/**
 * The sources whose licence the build checked (overture-places.sql's `licensed`; a test of the
 * scripts keeps the two equal): a link or a file names one of these, or no Overture place.
 */
val OVERTURE_SOURCES = listOf(
    "meta", "BrightQuery", "Microsoft", "Foursquare", "Uberall", "AllThePlaces", "Krick", "PinMeTo", "DAC", "OpenTravel",
    "RenderSEO", "Birdeye",
)

private val NAMES = mapOf("meta" to "Meta", "AllThePlaces" to "All the Places")
private val LICENSES = mapOf("Foursquare" to "Apache-2.0", "AllThePlaces" to "CC0 1.0")

/** The source of an Overture place ("meta", "Foursquare" …), null for any other place. */
fun overtureSource(place: Place): String? =
    if (place.osmId != null) null else place.tags[OVERTURE_SOURCE]?.takeIf { it.isNotEmpty() }

/** The id of an Overture place, null for any other place or when it isn't known. */
fun overtureId(place: Place): String? =
    if (overtureSource(place) == null) null else place.tags[OVERTURE_ID]?.takeIf { it.isNotEmpty() }

/**
 * An Overture place in a link (`ov`: its source, `ovid`: its id), so that a shared place still
 * names its source, and a report says it isn't in OSM (web: overtureParams).
 */
fun overtureParams(place: Place): List<Pair<String, String>> {
    val source = overtureSource(place) ?: return emptyList()
    val id = overtureId(place)
    return if (id != null) listOf("ov" to source, "ovid" to id) else listOf("ov" to source)
}

private val ID_PARAM = Regex("^[\\w-]{1,64}$")

/**
 * The tags of an Overture place from a link or a file (web: overtureTags): a checked source, an
 * id of word characters; null for anything else, as it may be made up.
 */
fun overtureTags(source: String?, id: String?): Map<String, String>? {
    if (source == null || source !in OVERTURE_SOURCES) return null
    val checked = id?.takeIf(ID_PARAM::matches)
    return if (checked != null) mapOf(OVERTURE_SOURCE to source, OVERTURE_ID to checked) else mapOf(OVERTURE_SOURCE to source)
}

/** The tags back from a link's `ov` and `ovid` (web: overtureTagsFrom). */
fun overtureTagsFrom(params: Map<String, String>): Map<String, String>? = overtureTags(params["ov"], params["ovid"])

/** An Overture place in a shared list or an exported file: "Foursquare/<id>" or "Foursquare" (web: overtureRef). */
fun overtureRef(place: Place): String? {
    val source = overtureSource(place) ?: return null
    return overtureId(place)?.let { "$source/$it" } ?: source
}

/** The tags back from overtureRef's text. */
fun overtureTagsFromRef(ref: String?): Map<String, String>? {
    if (ref == null) return null
    val slash = ref.indexOf('/')
    return if (slash < 0) overtureTags(ref, null) else overtureTags(ref.substring(0, slash), ref.substring(slash + 1))
}

/** "Overture Maps Foundation · Foursquare (Apache-2.0)": the licence names become links. */
fun overtureCredit(source: String): String =
    "Overture Maps Foundation · ${NAMES[source] ?: source} (${LICENSES[source] ?: "CDLA-Permissive-2.0"})"
