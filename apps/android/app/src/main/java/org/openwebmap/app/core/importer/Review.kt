package org.openwebmap.app.core.importer

import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.text.mergePlaces

/** A row appears in every list it belongs to, or in the group for no list (""). */
private val ImportItem.reviewLists: List<String> get() = extra.lists.ifEmpty { listOf("") }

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

    /** Count and choose each ready row once, even when several of its lists are checked. */
    val ready: List<ImportItem> = items.filter { it.found != null || (it.lngLat != null && !it.approximate) }
    val lists: Map<String, List<ImportItem>> = buildMap<String, MutableList<ImportItem>> {
        for (item in ready) for (name in item.reviewLists) getOrPut(name) { mutableListOf() }.add(item)
    }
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
        // The first list still sets the merge order when copies have different notes or space runs out.
        val ordered = ready.groupBy { it.reviewLists.first() }.values.flatten() + near
        val selected = if (leftOut.isEmpty()) ordered else ordered.mapNotNull { item ->
            val lists = item.reviewLists
            val kept = lists - leftOut
            when {
                // A rough place was ticked individually. Keep it even if its list was left out.
                kept.isEmpty() && !item.approximate -> null
                kept.size == lists.size -> item
                else -> item.copy(extra = item.extra.copy(lists = kept))
            }
        }
        return toSaved(selected, saved)
    }
}

/** Keep every selected row for saving, but count only the places the merge would change. */
class ImportChoice(private val review: ImportReview, private val saved: List<SavedPlace>, roughAddress: String) {
    val places = review.chosen(saved, roughAddress)
    val count: Int
    val skipped: Int

    init {
        val merged = mergePlaces(saved, places)
        count = merged.added + merged.updated
        skipped = merged.skipped
    }

    /**
     * Whether it still is what the review shows: it is worked out in the background. (Compared by
     * value, as Compose does to know when to work it out anew: a lookup that finds nothing makes a
     * new list of the same items.)
     */
    fun isOf(now: ImportReview, nowSaved: List<SavedPlace>): Boolean =
        now.items == review.items && now.leftOut == review.leftOut && now.wanted == review.wanted && nowSaved == saved
}
