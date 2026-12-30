package org.openwebmap.app.core.model

/*
 * The user's own lists of saved places, a port of the web app's place/lists.ts. A list is its name
 * and nothing else: it exists as long as a place carries the name, so there is no second record to
 * keep in step with the places, and the name is all that a file, a link or an older version of the
 * app has to know about it. Its icon is the emoji the name starts with ("🏖️ Holiday 2027").
 *
 * A place has its first list in `list` (all that the versions before December 2026 know) and any
 * further ones in `moreLists`. Read them with `lists`, write them with `withLists`.
 */

const val MAX_LIST_NAME = 60

/** More lists than anyone puts a place on: a crafted file can't make one place huge. */
private const val MAX_LISTS = 50

/** A name as it is kept: one space between words, no longer than `max`; empty for none. */
fun cleanName(text: String, max: Int = MAX_LIST_NAME): String = text.replace(Regex("\\s+"), " ").trim().take(max).trim()

private const val PICTURE =
    """(?:[\x{1F000}-\x{1FAFF}\x{2600}-\x{27BF}\x{231A}\x{231B}\x{23E9}-\x{23F3}\x{2B1B}\x{2B1C}\x{2B50}\x{2B55}]|[\x{2190}-\x{2BFF}](?=\x{FE0F}))"""
private const val SHAPE = """$PICTURE[\x{FE0F}\x{1F3FB}-\x{1F3FF}]{0,2}[\x{E0020}-\x{E007F}]*"""

/** A flag, a keycap, or a picture with its skin tone, joined to others (a family). */
private val EMOJI = Regex("""^(?:[\x{1F1E6}-\x{1F1FF}]{2}|[#*0-9]\x{FE0F}?\x{20E3}|$SHAPE(?:\x{200D}$SHAPE)*)""")

/** A list's name (or a label): the emoji it starts with, and the words after it. */
data class NameParts(val emoji: String?, val text: String)

fun splitEmoji(name: String): NameParts {
    val emoji = EMOJI.find(name)?.value ?: return NameParts(null, name)
    return NameParts(emoji, name.substring(emoji.length).trim())
}

/** The lists a place is on; none: it is only among the saved places. */
val SavedPlace.lists: List<String> get() = if (moreLists.isEmpty()) listOfNotNull(list) else (listOfNotNull(list) + moreLists).distinct()

/** The review and the saved place must agree on which lists one place can carry. */
internal fun listsForPlace(lists: List<String>): List<String> = lists.distinct().take(MAX_LISTS)

/** The place on exactly these lists. */
fun SavedPlace.withLists(lists: List<String>): SavedPlace {
    val all = listsForPlace(lists)
    return copy(list = all.firstOrNull(), moreLists = all.drop(1))
}

/** The user's list names, in the order they first appear. */
fun listNames(saved: List<SavedPlace>): List<String> = saved.flatMap { it.lists }.distinct()

/** A list of saved places: `list` null for the places on none. */
data class SavedGroup(val list: String?, val places: List<SavedPlace>)

/** Saved places by list: those on no list first, then the named ones. A place can be in several. */
fun groupByList(saved: List<SavedPlace>): List<SavedGroup> {
    val groups = linkedMapOf<String?, MutableList<SavedPlace>>(null to mutableListOf())
    for (p in saved) for (list in p.lists.ifEmpty { listOf(null) }) groups.getOrPut(list) { mutableListOf() }.add(p)
    return groups.mapNotNull { (list, places) -> if (places.isEmpty()) null else SavedGroup(list, places) }
}

/** Compare saved names the same on every device. Lowercasing İ leaves an extra dot above i. */
private fun String.savedNameKey(): String = lowercase().replace("i\u0307", "i")

/**
 * The list a typed or imported name means: the one of `names` with the same words, whatever the
 * case ("holiday" is "🏖️ Holiday", but "🎿 Holiday" is another list), else a new one of that name.
 * Null for an empty name.
 */
fun listNamed(names: List<String>, typed: String): String? = ListFinder(names).find(typed)

/** `listNamed` for the names of a whole file: each new one is known to the next. */
class ListFinder(names: List<String>) {
    private val known = HashSet<String>()
    private val byText = HashMap<String, MutableList<Pair<String?, String>>>()

    init {
        names.forEach(::add)
    }

    private fun add(name: String) {
        if (!known.add(name)) return
        val (emoji, text) = splitEmoji(name)
        byText.getOrPut(text.savedNameKey()) { mutableListOf() } += emoji to name
    }

    fun find(typed: String): String? {
        val name = cleanName(typed)
        if (name.isEmpty()) return null
        if (name in known) return name
        val (emoji, text) = splitEmoji(name)
        val same = if (text.isEmpty()) null else byText[text.savedNameKey()]?.firstOrNull { (other) -> emoji == null || other == null || emoji == other }
        if (same == null) add(name)
        return same?.second ?: name
    }
}

/** So many of the user's places with a label like what is typed. */
private const val CALLED_MAX = 3

/**
 * The places the user calls that, for the search: all on the list of that name (with or without
 * its emoji), else some whose own label has it (web: PlaceInput's `ownMatches`).
 */
fun calledBy(saved: List<SavedPlace>, query: String): List<SavedPlace> {
    val typed = cleanName(query).savedNameKey()
    if (typed.isEmpty()) return emptyList()
    val lists = listNames(saved).filter { it.savedNameKey() == typed || splitEmoji(it).text.savedNameKey() == typed }
    if (lists.isNotEmpty()) return saved.filter { p -> p.lists.any { it in lists } }
    return saved.filter { it.ownLabel?.savedNameKey()?.contains(typed) == true }.take(CALLED_MAX)
}

/** Puts a saved place on a list, or takes it off. */
fun withOnList(saved: List<SavedPlace>, id: String, list: String, on: Boolean): List<SavedPlace> = saved.map { p ->
    if (p.place.id != id) return@map p
    val others = p.lists - list
    p.withLists(if (on) others + list else others)
}

/**
 * Takes a place off a list (null: the places on none). On no other list and without a label it
 * isn't saved any more.
 */
fun withoutPlace(saved: List<SavedPlace>, id: String, list: String?): List<SavedPlace> =
    saved.mapNotNull { if (it.place.id == id) offList(it, list, andPlace = true) else it }

private fun offList(p: SavedPlace, list: String?, andPlace: Boolean): SavedPlace? {
    val lists = if (list == null) p.lists else p.lists - list
    if (andPlace && lists.isEmpty() && (list == null || (p.label == null && p.ownLabel == null))) return null
    return p.withLists(lists)
}

/** The places after a list was renamed, and what it is called now. */
data class RenamedList(val saved: List<SavedPlace>, val name: String)

/** Renames a list (its emoji is part of the name). The name of another list: the two become one. */
fun withRenamedList(saved: List<SavedPlace>, from: String, to: String): RenamedList {
    val name = listNamed(listNames(saved) - from, to)
    if (name == null || name == from) return RenamedList(saved, from)
    return RenamedList(saved.map { p -> if (from in p.lists) p.withLists(p.lists.map { if (it == from) name else it }) else p }, name)
}

/**
 * Deletes a list. Its places stay saved, or go with it (`andPlaces`), except those that are on
 * another list or have a label.
 */
fun withoutList(saved: List<SavedPlace>, list: String, andPlaces: Boolean): List<SavedPlace> =
    saved.mapNotNull { if (list in it.lists) offList(it, list, andPlaces) else it }

/** A deletion or merge takes one name off a place that stays saved. Only a merge can add one. */
private fun undoLists(now: List<String>, before: List<String>, after: List<String>): List<String> {
    val added = after.firstOrNull { it !in before }
    val lists = now.filterTo(mutableListOf()) { it != added }
    val removed = before.firstOrNull { it !in after } ?: return lists
    if (removed in lists || lists.size >= MAX_LISTS) return lists

    // A merge can move a list the place was already on. Restore the order too if all that
    // happened since was adding more lists. Otherwise keep any renames and removals in place.
    if (now.take(after.size) == after) return before + now.drop(after.size)
    lists.add(before.indexOf(removed).coerceAtMost(lists.size), removed)
    return lists
}

/**
 * Takes back what a change made of the places (`before` → `after`), and only that: what was saved
 * or changed since (`now`) stays. A removed place goes back where it was. A place that stayed
 * saved gets back just the list it lost. One saved again gets back what it lacks now. A Home or
 * Work given to another place meanwhile stays there.
 */
fun withUndone(now: List<SavedPlace>, before: List<SavedPlace>, after: List<SavedPlace>): List<SavedPlace> {
    val kept = after.associateBy { it.place.id }
    val was = before.associateBy { it.place.id }
    val labels = now.mapNotNull { it.label }.toSet()
    val here = now.mapTo(HashSet()) { it.place.id }
    // Saved again from a link instead of search ("w1" for "W1"). Only a new id can be
    // a re-save: if both spellings existed before, Undo must bring back the missing one.
    val removed = before.filter {
        it.place.id !in kept && it.place.id !in here && it.place.osmType != null && it.place.osmId != null
    }.associateByTo(HashMap()) { it.place.osmType to it.place.osmId }
    val places = now.mapTo(ArrayList(now.size)) { p ->
        val old = was[p.place.id]
            ?: removed.remove(p.place.osmType to p.place.osmId)?.also { here.add(it.place.id) }
        val changed = kept[p.place.id]
        when {
            old == null || changed == old -> p
            changed != null -> p.withLists(undoLists(p.lists, old.lists, changed.lists))
            else -> {
                val labelled = p.label != null || p.ownLabel != null
                p.copy(
                    label = if (labelled) p.label else old.label?.takeIf { it !in labels },
                    ownLabel = if (labelled) p.ownLabel else old.ownLabel,
                    note = p.note ?: old.note,
                ).withLists(p.lists.ifEmpty { old.lists })
            }
        }
    }
    before.forEachIndexed { at, p ->
        if (p.place.id in here || p.place.id in kept) return@forEachIndexed
        places.add(at.coerceAtMost(places.size), if (p.label != null && p.label in labels) p.copy(label = null) else p)
    }
    return places
}
