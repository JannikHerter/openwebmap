package org.openwebmap.app.core.api

import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.normalizeQuery

private val NOT_WORDS = Regex("[^\\p{L}\\p{N}]+")

/**
 * Whether the `location` of a guess ("Köln Apotheke") is a town, `place` what the geocoder found
 * for it, and the whole `query` no place's name among what it `found` (web: PlaceInput.tsx).
 */
fun isTownOf(place: Place?, location: String, query: String, found: List<Place>): Boolean {
    fun key(name: String) = normalizeQuery(name).split(NOT_WORDS).filter { it.isNotEmpty() }.sorted()
    fun names(p: Place) = listOfNotNull(p.name, p.localName).map(::key)
    return place != null && place.kind in SETTLEMENT_KINDS && key(location) in names(place) &&
        // "Zoo Berlin" is the zoo's name, whichever way round
        found.none { key(query) in names(it) }
}
