package org.openwebmap.app.core.api

import org.openwebmap.app.core.model.Place

// (four digits and more: a postcode)
private val HOUSE_NUMBER = Regex("\\d{1,3}[a-z]?")

/** A search text and where its cursor goes. */
data class QueryWithCaret(val text: String, val caret: Int)

/**
 * "Add street number" under a suggested street: the street with its town, and the cursor where
 * the number goes ("Hauptstraße |, 10827 Berlin"). The town keeps the search on this street, not
 * on the next town's of the same name. Null for anything but a street in a known town, and once
 * a number is typed or the cursor waits for one. A port of the web app's
 * apps/web/src/search/streetNumber.ts.
 */
fun withoutNumber(place: Place, typed: String): QueryWithCaret? {
    val city = place.addr?.city?.takeIf { it.isNotEmpty() } ?: return null
    if (place.kind != "street") return null
    val start = "${place.name} "
    if (typed.startsWith("$start,")) return null
    // "Hauptstr. 12a", "16 rue de la Loi"; not the 17 of "Straße des 17. Juni"
    val name = brandWords(place.name)
    if (brandWords(typed).any { HOUSE_NUMBER.matches(it) && it !in name }) return null
    return QueryWithCaret("$start, ${listOfNotNull(place.addr.postcode, city).joinToString(" ")}", start.length)
}
