package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.isTransitStop
import org.openwebmap.app.core.geo.distanceM

/* Saved places and recent searches: pure list operations (the web app's place/saved.ts). */

const val MAX_SAVED = 100
const val MAX_RECENT = 20

/**
 * Saves a place (first in the list) unless it is saved already. A full list drops its oldest
 * place, never home or work.
 */
fun withSaved(saved: List<SavedPlace>, place: Place): List<SavedPlace> {
    if (saved.any { it.place.id == place.id }) return saved
    val next = (listOf(SavedPlace(place)) + saved).toMutableList()
    var i = next.size - 1
    while (next.size > MAX_SAVED && i > 0) {
        if (next[i].label == null) next.removeAt(i)
        i--
    }
    return next
}

/**
 * A place saved under a provisional id (a label tapped on the map, before the search index
 * said what it is) becomes the place it turned out to be. Saved under that place already: the
 * one entry stays, with its home or work label (or the provisional one's, if it had none).
 */
fun withResolved(saved: List<SavedPlace>, provisionalId: String, place: Place): List<SavedPlace> {
    val provisional = saved.firstOrNull { it.place.id == provisionalId } ?: return saved
    if (provisionalId == place.id) return saved
    val existing = saved.firstOrNull { it.place.id == place.id }
        ?: return saved.map { if (it.place.id == provisionalId) it.copy(place = place) else it }
    val label = existing.label ?: provisional.label
    return saved.filterNot { it.place.id == provisionalId }.map { if (it === existing) it.copy(label = label) else it }
}

private fun plainName(s: String) = s.lowercase().filter { it.isLetterOrDigit() }

/** Two names of one place: the same letters, whatever the case, spaces and punctuation. */
fun sameName(a: String, b: String): Boolean {
    val x = plainName(a)
    return x.isNotEmpty() && x == plainName(b)
}

/**
 * Whether a place of the search index is the one a label of the map names: the same name, or
 * one name in the other ("Tram Rudolfplatz" and "Rudolfplatz"; not "Café Reichard" and
 * "Dom/Hbf"). Short names count only when they are the same.
 */
fun namesOnePlace(label: String, name: String): Boolean {
    val a = plainName(label)
    val b = plainName(name)
    if (a.isEmpty() || b.isEmpty()) return false
    if (a == b) return true
    return minOf(a.length, b.length) >= 4 && (a.contains(b) || b.contains(a))
}

/**
 * The place of the search index that a label tapped on the map is, of what the index found
 * near it; null if none surely is. Within 150 m; the same name first, then one name in the
 * other; and of the same sort as the map says it is (a station is no café, and no street or
 * square of that name; a park is no café named after it). The web app's place/saved.ts does the same (`resolveTapped`).
 */
fun resolveTapped(label: String, tapped: Place, near: List<Place>, withinM: Double = 150.0): Place? {
    val close = near.filter { distanceM(it.lngLat, tapped.lngLat) < withinM }
    fun sameSort(p: Place): Boolean {
        if (tapped.category == null) return true
        if (isTransitStop(tapped) || isTransitStop(p)) return isTransitStop(tapped) == isTransitStop(p)
        // both of a known sort: the same one (a park is no café named after it)
        val kind = p.category?.substringAfter('=', "") ?: return true
        return kind == tapped.category.substringAfter('=', "")
    }
    // the same name: only a stop for a stop (the map and the index may name the sort of a castle
    // that is a museum differently); one name in the other: of the same sort too
    fun stopForStop(p: Place) = tapped.category == null || isTransitStop(tapped) == isTransitStop(p)
    return close.firstOrNull { sameName(it.name, label) && stopForStop(it) }
        ?: close.firstOrNull { namesOnePlace(label, it.name) && sameSort(it) }
}

/**
 * The saved place a tapped label is, if one surely is: of the same name or sort as for the
 * search index, but where the map shows it (a saved branch of a chain 100 m away is another
 * branch), and the only one that could be meant.
 */
fun savedTapped(label: String, tapped: Place, saved: List<Place>): Place? {
    val candidates = saved.filter { distanceM(it.lngLat, tapped.lngLat) < SAVED_MATCH_M && namesOnePlace(label, it.name) }
    if (candidates.size > 1) return candidates.firstOrNull { it.id == tapped.id }
    return resolveTapped(label, tapped, candidates, SAVED_MATCH_M)
}

/** How close to a tapped label a saved place must be to be it. */
const val SAVED_MATCH_M = 30.0

fun withoutSaved(saved: List<SavedPlace>, id: String): List<SavedPlace> = saved.filterNot { it.place.id == id }

/**
 * Makes the place home or work (saving it if needed), or takes the label away again when it
 * already has it. Only one place has each label.
 */
fun withLabel(saved: List<SavedPlace>, place: Place, label: PlaceLabel): List<SavedPlace> {
    if (saved.firstOrNull { it.place.id == place.id }?.label == label) {
        return saved.map { if (it.place.id == place.id) it.copy(label = null) else it }
    }
    return withSaved(saved, place).map {
        when {
            it.place.id == place.id -> it.copy(label = label)
            it.label == label -> it.copy(label = null)
            else -> it
        }
    }
}

/** A place looked at or navigated to goes first in the recent ones (each once). */
fun withRecent(recent: List<Place>, place: Place): List<Place> {
    if (place.isMyLocation) return recent
    return (listOf(place) + recent.filterNot { it.id == place.id }).take(MAX_RECENT)
}
