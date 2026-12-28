package org.openwebmap.app.core.importer

import org.openwebmap.app.core.model.SavedPlace

/**
 * What the user looks over before an import is saved (web: importer/ImportDialog.tsx): the places
 * that are ready (list by list), those only roughly known, and those without a position.
 */
data class ImportReview(
    val read: Imported,
    /** The read places, some of them found by the search since. */
    val items: List<ImportItem> = read.items,
    /** The lists not to import (""  = the places on none). */
    val leftOut: Set<String> = emptySet(),
    /** The roughly known places to import all the same, by their index in `items`. */
    val wanted: Set<Int> = emptySet(),
    val lookup: Lookup = Lookup.Offered,
) {
    /** Asking our search for the places the file has no exact position for. */
    sealed interface Lookup {
        data object Offered : Lookup
        data class Running(val done: Int, val of: Int) : Lookup
        data object Failed : Lookup
        data object Done : Lookup
    }

    /** The places whose position is known, by the (first) list they are on. */
    val lists: Map<String, List<ImportItem>> = items
        .filter { it.found != null || (it.lngLat != null && !it.approximate) }
        .groupBy { it.extra.lists.firstOrNull().orEmpty() }
    val rough: List<IndexedValue<ImportItem>> = items.withIndex().filter { (_, it) -> it.found == null && it.approximate }
    val missing: List<ImportItem> = items.filter { it.found == null && it.lngLat == null }

    /** How many places the search can be asked for. */
    val open: Int = items.count(::canLocate)

    /**
     * The places to save. `roughAddress`: what the card of a roughly known one says instead of an
     * address, as it must not look exact.
     */
    fun chosen(saved: List<SavedPlace>, roughAddress: String): List<SavedPlace> {
        val near = rough.filter { it.index in wanted }.map { (_, it) -> it.copy(extra = it.extra.copy(address = it.extra.address ?: roughAddress)) }
        return toSaved(lists.filterKeys { it !in leftOut }.values.flatten() + near, saved)
    }
}

/** The places a review would save, and how many of them don't fit. */
class ImportChoice(private val review: ImportReview, private val saved: List<SavedPlace>, val places: List<SavedPlace>, val skipped: Int) {
    /**
     * Whether it still is what the review shows: it is worked out in the background. (Compared by
     * value, as Compose does to know when to work it out anew: a lookup that finds nothing makes a
     * new list of the same items.)
     */
    fun isOf(now: ImportReview, nowSaved: List<SavedPlace>): Boolean =
        now.items == review.items && now.leftOut == review.leftOut && now.wanted == review.wanted && nowSaved == saved
}
