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

/** "Overture Maps Foundation · Foursquare (Apache-2.0)": the licence names become links. */
fun overtureCredit(source: String): String =
    "Overture Maps Foundation · ${NAMES[source] ?: source} (${LICENSES[source] ?: "CDLA-Permissive-2.0"})"
