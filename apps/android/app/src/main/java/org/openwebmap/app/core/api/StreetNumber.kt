package org.openwebmap.app.core.api

import org.openwebmap.app.core.model.Place

// (four digits and more: a postcode)
private val NUMBER_FOLLOWS = Regex("^\\s+(,|\\d{1,3}(?!\\d))")

/** A search text and where its cursor goes. */
data class QueryWithCaret(val text: String, val caret: Int)

/**
 * "Add street number" under a suggested street: the street with its town, and the cursor where
 * the number goes ("Hauptstraße |, 10827 Berlin"). The town keeps the search on this street, not
 * on the next town's of the same name. Null for anything but a street in a known town, and once
 * a number or its place follows the street's name in what is typed. A port of the web app's
 * apps/web/src/search/streetNumber.ts.
 */
fun withoutNumber(place: Place, typed: String): QueryWithCaret? {
    val city = place.addr?.city?.takeIf { it.isNotEmpty() } ?: return null
    if (place.kind != "street") return null
    val name = normalize(place.name)
    val query = normalize(typed.trimStart())
    if (query.startsWith(name) && NUMBER_FOLLOWS.containsMatchIn(query.substring(name.length))) return null
    val start = "${place.name} "
    return QueryWithCaret("$start, ${listOfNotNull(place.addr.postcode, city).joinToString(" ")}", start.length)
}
