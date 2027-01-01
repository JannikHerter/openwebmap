package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.isTransitStop
import org.openwebmap.app.core.geo.distanceM

/* Saved places and recent searches: pure list operations (the web app's place/saved.ts). */

/** As the web app's, where a browser's storage sets it: a list that is full here fits there too. */
const val MAX_SAVED = 3000
const val MAX_RECENT = 20
const val MAX_NOTE = 1000
const val MAX_OWN_LABEL = 40

/**
 * Search calls a way "W123", links and backups "w123". Keep the stored id for edits,
 * preferring the exact entry if an older version already saved both. Pins keep their own ids.
 */
fun findSaved(saved: List<SavedPlace>, place: Place): SavedPlace? {
    val exact = saved.firstOrNull { it.place.id == place.id }
    if (exact != null || place.osmType == null || place.osmId == null) return exact
    return saved.firstOrNull { it.place.osmType == place.osmType && it.place.osmId == place.osmId }
}

/** Changes the note of a saved place; empty text removes it. */
fun withNote(saved: List<SavedPlace>, id: String, text: String): List<SavedPlace> {
    val note = text.trim().take(MAX_NOTE).ifEmpty { null }
    if (saved.none { it.place.id == id && it.note != note }) return saved
    return saved.map { if (it.place.id == id) it.copy(note = note) else it }
}

/**
 * The user's own label for a place (saving it if needed), instead of home or work; empty text
 * removes it. Null when there is no room to save it.
 */
fun withOwnLabel(saved: List<SavedPlace>, place: Place, text: String): List<SavedPlace>? {
    val ownLabel = cleanName(text, MAX_OWN_LABEL).ifEmpty { null }
    val next = if (ownLabel == null) saved else withSaved(saved, place) ?: return null
    val entry = findSaved(next, place)
    return next.map { p ->
        when {
            p !== entry -> p
            ownLabel == null -> p.copy(ownLabel = null)
            else -> p.copy(label = null, ownLabel = ownLabel)
        }
    }
}

/**
 * Saves a place (first in the list) unless it is saved already. Null when the list is full: no
 * place is ever dropped to make room for another.
 */
fun withSaved(saved: List<SavedPlace>, place: Place): List<SavedPlace>? {
    if (findSaved(saved, place) != null) return saved
    return if (saved.size < MAX_SAVED) listOf(SavedPlace(place.copy(facility = null))) + saved else null
}

/**
 * A place saved under a provisional id (a label tapped on the map, before the search index
 * said what it is) becomes the place it turned out to be. Saved under that place already: the
 * one entry stays, with its label and note (or the provisional one's, where it has none), on the
 * lists of both.
 */
fun withResolved(saved: List<SavedPlace>, provisionalId: String, place: Place): List<SavedPlace> {
    val provisional = saved.firstOrNull { it.place.id == provisionalId } ?: return saved
    val existing = findSaved(saved, place)
        ?: return saved.map { if (it.place.id == provisionalId) it.copy(place = place) else it }
    if (existing === provisional) return saved
    val labelled = if (existing.label != null || existing.ownLabel != null) existing else provisional
    val merged = existing.copy(label = labelled.label, ownLabel = labelled.ownLabel, note = existing.note ?: provisional.note)
        .withLists(existing.lists + provisional.lists)
    return saved.filterNot { it.place.id == provisionalId }.map { if (it === existing) merged else it }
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
 * near it; null if none surely is. As near as a saved place must be (`matchRadius`: 30 m, a
 * branch 100 m away is another branch; a stop 10 m; a large place 150 m); the same name first, then one name in the
 * other; and of the same sort as the map says it is (a station is no café, and no street or
 * square of that name; a park is no café named after it). The web app's place/saved.ts does the same (`resolveTapped`).
 */
fun resolveTapped(label: String, tapped: Place, near: List<Place>, withinM: Double = matchRadius(tapped)): Place? {
    // the nearest first: of two branches of one name, the one at the tap
    val close = near.filter { distanceM(it.lngLat, tapped.lngLat) < withinM }.sortedBy { distanceM(it.lngLat, tapped.lngLat) }
    // (a bus stop is no rail station of its name, also in the index's answer)
    val same = close.filter { sameName(it.name, label) && stopForStop(tapped, it) && busForBus(tapped, it) }
    // two of the name about as near as each other: no telling which (the card stays the tapped one)
    if (same.size > 1 && distanceM(same[1].lngLat, tapped.lngLat) - distanceM(same[0].lngLat, tapped.lngLat) < AMBIGUOUS_M) return null
    return same.firstOrNull() ?: close.firstOrNull { namesOnePlace(label, it.name) && sameSort(tapped, it) && busForBus(tapped, it) }
}

/** Two places of one name nearer to each other's distance than this can't be told apart. */
private const val AMBIGUOUS_M = 20.0

/** The same name needs only this: a stop for a stop (the map and the index may name the sort of a castle that is a museum differently). */
private fun stopForStop(tapped: Place, p: Place) = tapped.category == null || isTransitStop(tapped) == isTransitStop(p)

/** One name in the other needs this too: both of a known sort, the same one (a park is no café named after it). */
private fun sameSort(tapped: Place, p: Place): Boolean {
    val category = tapped.category ?: return true
    if (isTransitStop(tapped) || isTransitStop(p)) return isTransitStop(tapped) == isTransitStop(p)
    val kind = p.category?.substringAfter('=', "") ?: return true
    return kind == category.substringAfter('=', "")
}

/**
 * The saved place a tapped label is, if one surely is: of the name and sort the label is (as
 * for the search index), where the map shows it, and the only one that could be meant. Where:
 * within 30 m (a saved branch of a chain 100 m away is another branch); a stop within 10 m (the
 * one of the other direction, across the street, has the same name); for a large place (a
 * park, a station, a zoo), whose saved point can lie far from its label, within 150 m.
 */
fun savedTapped(label: String, tapped: Place, saved: List<Place>): Place? {
    val withinM = matchRadius(tapped)
    val candidates = saved.filter {
        distanceM(it.lngLat, tapped.lngLat) < withinM && busForBus(tapped, it) &&
            ((sameName(it.name, label) && stopForStop(tapped, it)) || (namesOnePlace(label, it.name) && sameSort(tapped, it)))
    }
    // two of them (two "Kiosk"s side by side): the one of the tapped sort, or the tapped one itself
    return candidates.singleOrNull()
        ?: candidates.filter { sortOf(it.category) == sortOf(tapped.category) }.singleOrNull()
        ?: candidates.firstOrNull { it.id == tapped.id }
}

/**
 * A station is no bus stop of its name, and a bus stop no station: saved, one would open (and
 * lose its star) for the other. Unknown sorts say nothing.
 */
private fun busForBus(tapped: Place, p: Place): Boolean {
    // only what is surely one or the other: a stop tagged as a platform or a stop position
    // (as many bus stops are, beside highway=bus_stop) says nothing
    fun bus(c: String?) = c?.contains("bus") == true
    // (railway=…, building=train_station or the map's kinds; public_transport=station is any
    // station, a bus station too)
    fun rail(c: String?) = c != null && !c.startsWith("public_transport=") && c.substringAfter('=', "") in RAIL_STATIONS
    return !((bus(tapped.category) && rail(p.category)) || (rail(tapped.category) && bus(p.category)))
}

/** Sorts that are surely a station of trains (or trams, the underground), never a bus stop. */
private val RAIL_STATIONS = setOf("station", "halt", "train_station", "subway_station", "light_rail_station", "tram_stop")

/** A rough sort, the same for the map's kinds and the index's tags: a bus stop, or not. */
private fun sortOf(category: String?): String = when {
    category == null -> ""
    category.contains("bus") -> "bus"
    else -> category.substringAfter('=', "")
}

/** How close to a tapped label a saved place must be to be it. */
const val SAVED_MATCH_M = 30.0

/** … and a stop (a point: its label is where it is saved; the other direction's is across the street). */
const val STOP_MATCH_M = 10.0

/**
 * How close to a tapped label a place (saved, or of the search index's answer: the same for
 * both, a bookmark follows the card) must be to be it.
 */
fun matchRadius(tapped: Place): Double = when {
    isLarge(tapped) -> LARGE_MATCH_M
    isPointStop(tapped) -> STOP_MATCH_M
    else -> SAVED_MATCH_M
}

/**
 * A stop of one direction, a point (a bus or tram stop, a platform): the other direction's
 * stop of its name is across the street. Not a bus station or ferry terminal (often an area,
 * its label far from its saved point).
 */
private fun isPointStop(tapped: Place): Boolean = tapped.category?.substringAfter('=', "") in POINT_STOPS

private val POINT_STOPS = setOf("bus_stop", "tram_stop", "platform", "stop_position")

/** … and a large one (see `isLarge`). */
const val LARGE_MATCH_M = 150.0

/** Places whose label and saved point can lie far apart: areas, and stations. */
private val LARGE_KINDS = setOf(
    "park", "garden", "zoo", "theme_park", "castle", "university", "college", "hospital", "stadium", "cemetery",
    "nature_reserve", "forest", "airport", "aerodrome", "sports_centre", "campus", "station", "train_station",
    // (often an area, with its label far from its saved point)
    "bus_station", "ferry_terminal",
)

private fun isLarge(tapped: Place): Boolean {
    val kind = tapped.category?.substringAfter('=', "") ?: return false
    return kind in LARGE_KINDS
}

fun withoutSaved(saved: List<SavedPlace>, id: String): List<SavedPlace> = saved.filterNot { it.place.id == id }

/**
 * Makes the place home or work (saving it if needed), or takes the label away again when it
 * already has it. Only one place has each label. Null when there is no room to save it.
 */
fun withLabel(saved: List<SavedPlace>, place: Place, label: PlaceLabel): List<SavedPlace>? {
    val next = withSaved(saved, place) ?: return null
    val entry = findSaved(next, place)
    if (entry?.label == label) {
        return next.map { if (it === entry) it.copy(label = null) else it }
    }
    return next.map {
        when {
            it === entry -> it.copy(label = label, ownLabel = null)
            it.label == label -> it.copy(label = null)
            else -> it
        }
    }
}

/** A place looked at or navigated to goes first in the recent ones (each once). */
fun withRecent(recent: List<Place>, place: Place): List<Place> {
    if (place.isMyLocation) return recent
    return (listOf(place.copy(facility = null)) + recent.filterNot { it.id == place.id }).take(MAX_RECENT)
}
