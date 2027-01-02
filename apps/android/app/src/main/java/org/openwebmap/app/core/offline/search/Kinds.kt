package org.openwebmap.app.core.offline.search

import org.openwebmap.app.core.model.KIND_ALSO_NAMES
import org.openwebmap.app.core.model.KIND_ALSO_TAGGED
import org.openwebmap.app.core.model.KIND_RANKING_WORDS
import org.openwebmap.app.core.model.KIND_ROWS
import org.openwebmap.app.core.model.normalizeQuery

/** Shorter words are as likely the start of a name, and "Bar" and "Spa" are towns. */
private const val MIN_LETTERS = 4

/**
 * The words for a kind of place in every language of the table, without those that are a town's
 * name too (but the ones only the ranking knows), each with the OSM tags of its kinds ("amenity=cinema"): a port of the engine's
 * kinds.rs, whose list (kinds.txt) scripts/data/place-kinds.ts makes from the same table.
 */
internal val KIND_TAGS: Map<String, Set<String>> by lazy {
    val names = KIND_ALSO_NAMES.map(::normalizeQuery).toSet()
    val found = HashMap<String, MutableSet<String>>()
    fun add(word: String, tags: List<String>) {
        found.getOrPut(normPhrase(word), ::HashSet) += tags
    }
    fun nameOrStart(word: String): Boolean {
        val key = normalizeQuery(word)
        return key.codePointCount(0, key.length) < MIN_LETTERS || key in names
    }
    for (row in KIND_ROWS) {
        val cells = row.split('\t')
        val tags = cells[2].split(',').filter { it.isNotEmpty() }.map { it.replaceFirst(':', '=') } + cells[0] +
            KIND_ALSO_TAGGED[cells[0]]?.split(' ').orEmpty()
        for (word in cells.drop(4).flatMap { it.split('|') }) if (!nameOrStart(word)) add(word, tags)
    }
    for (row in KIND_RANKING_WORDS) {
        val (tags, words) = row.split('\t')
        for (word in words.split('|')) add(word, tags.split(','))
    }
    found
}

/** The whole query (`normPhrase`) is the word for a kind of place. */
internal fun isKind(norm: String): Boolean = norm in KIND_TAGS

/** Whether a place tagged so is of that kind: a building of it too ("building=school"; not every building because of "harbour=yes"). */
internal fun isOne(tags: Set<String>, k: String, v: String): Boolean =
    "$k=$v" in tags || (k == "building" && v != "yes" && tags.any { it.substringAfter('=') == v })

/** Something every town has, where the next one is as good as a well-known one (kinds.rs `everyday`). */
internal fun everyday(k: String, v: String): Boolean = when (k) {
    "shop", "craft", "office", "healthcare", "emergency" -> true
    "amenity", "building" -> v !in SIGHTS
    "tourism" -> v in LODGINGS
    else -> false
}

private val SIGHTS = setOf(
    "arts_centre", "casino", "castle", "cathedral", "chapel", "church", "cinema", "college", "library", "marketplace",
    "monastery", "mosque", "place_of_worship", "planetarium", "stadium", "synagogue", "theatre", "tower", "train_station",
    "transportation", "university",
)
private val LODGINGS = setOf("apartment", "camp_site", "caravan_site", "chalet", "guest_house", "hostel", "hotel", "motel")
