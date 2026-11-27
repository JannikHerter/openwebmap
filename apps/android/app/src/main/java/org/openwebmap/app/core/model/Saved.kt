package org.openwebmap.app.core.model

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
