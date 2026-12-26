package org.openwebmap.app.core.model

/*
 * The saved places on the map: which are shown, and with what icon. A port of the web app's
 * place/savedOnMap.ts. MapController draws them.
 */

/** From this zoom on (a town with its surroundings): farther out they would only cover the map. */
const val SAVED_MIN_ZOOM = 10f

/** A saved place as the map shows it. */
data class ShownPlace(
    val place: Place,
    /** The emoji on the map: of the user's label, else of the first of its lists that is shown. */
    val icon: String,
    /** The user's own word for it, else its name. */
    val name: String,
)

private val PlaceLabel.emoji get() = if (this == PlaceLabel.HOME) "🏠" else "💼"

/**
 * The places to draw: those with a list that isn't switched off (`hidden`, by name; "": the places
 * on no list), the ones with a label first.
 */
fun placesShown(saved: List<SavedPlace>, hidden: Set<String>): List<ShownPlace> {
    val (labelled, others) = saved.partition { it.label != null || it.ownLabel != null }
    return (labelled + others).mapNotNull { p ->
        val visible = p.lists.ifEmpty { listOf("") }.filter { it !in hidden }
        if (visible.isEmpty()) return@mapNotNull null
        val own = splitEmoji(p.ownLabel.orEmpty())
        val icon = own.emoji ?: p.label?.emoji ?: visible.firstNotNullOfOrNull { splitEmoji(it).emoji } ?: "⭐"
        ShownPlace(p.place, icon, own.text.ifEmpty { p.place.name })
    }
}

/**
 * The switched-off lists after a list was renamed: it stays as it was, on or off. One that became
 * part of another (`merged`) is as that one is (and its own name is kept: "Undo" brings the list back).
 */
fun hiddenAfterRename(hidden: Set<String>, from: String, to: String, merged: Boolean): Set<String> = when {
    merged || from == to -> hidden
    from in hidden -> hidden - from + to
    else -> hidden - to
}

/** Without the lists that are gone, so that a new one of an old name is shown. */
fun tidyHidden(hidden: Set<String>, saved: List<SavedPlace>): Set<String> {
    if (hidden.isEmpty()) return hidden
    val names = listNames(saved).toSet() + ""
    return hidden.filterTo(LinkedHashSet()) { it in names }
}
