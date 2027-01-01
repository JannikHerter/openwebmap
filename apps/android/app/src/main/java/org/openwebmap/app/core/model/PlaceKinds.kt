package org.openwebmap.app.core.model

/** What a "nearby" list can show: a category with its chip, or a kind of place only the search knows. */
sealed interface ListedKind {
    /** OSM key:value filters for the search index (`osm_tag`). */
    val osmTags: List<String>

    /** Only asked for by a word in the search ("Metzger"): no chip of its own. */
    val searchOnly: Boolean

    /** Places people choose between: notable ones first (NearbyRank.kt); else nearest first. */
    val ranked: Boolean
}

/**
 * A kind of place without a category ("Spielplatz", "dentist"), from the table shared with the
 * web app (KindData.kt, packages/shared/src/place-kinds.ts). This file is a port of
 * search/placeKinds.ts.
 */
class PlaceKind(
    /** The OSM tag that names it: "leisure=playground". */
    val id: String,
    override val osmTags: List<String>,
    override val ranked: Boolean,
    /** Language → its words, the name to show first. */
    private val words: Map<String, List<String>>,
) : ListedKind {
    override val searchOnly get() = true

    fun name(language: String): String = (words[language] ?: words["en"])?.firstOrNull() ?: id

    override fun equals(other: Any?) = other is PlaceKind && other.id == id
    override fun hashCode() = id.hashCode()
    override fun toString() = id
}

/** The words of the table for one app language: what `parseQuery` looks up after its own. */
class KindWords internal constructor(
    internal val language: String,
    internal val phrases: Map<String, ListedKind>,
    /** Names of towns too: they never complete to a longer word ("Massa" to "massage"). */
    internal val alsoNames: Set<String>,
    /** Kinds a town has one of, or few: an airport, a zoo. */
    internal val onePerTown: Set<ListedKind>,
    /** The words of the app's language: only these are completed ("Reserved" to no "reservedele"). */
    internal val own: Map<String, ListedKind>,
) {
    /** First word → words of the longest phrase. */
    internal val lengths: Map<String, Int> = phraseLengths(phrases.keys)

    /** By their first letters: a completion needs five. */
    internal val completions = own.entries.groupBy { it.key.take(KIND_LETTERS_TYPED) }
}

/** Letters of a word of the table before it is completed. */
internal const val KIND_LETTERS_TYPED = 5

/** Shorter words count in the app's own language only: "bed", "sko", "eis". */
private const val MIN_LETTERS = 4

private var built: Pair<String, KindWords>? = null

/** The table with the words of the app's language first (some 10 ms once, then kept). */
@Synchronized
fun kindWords(language: String): KindWords =
    built?.takeIf { it.first == language }?.second ?: buildKindWords(language).also { built = language to it }

private fun buildKindWords(language: String): KindWords {
    class Row(val kind: ListedKind, val onePerTown: Boolean, val words: Map<String, List<String>>)
    val rows = KIND_ROWS.map { row ->
        val cells = row.split('\t')
        val (id, category, tags, marks) = cells
        val words = KIND_LANGUAGES.zip(cells.drop(4)).filter { it.second.isNotEmpty() }.associate { (lang, list) -> lang to list.split('|') }
        val kind = if (category.isNotEmpty()) Category.valueOf(category.uppercase())
        else PlaceKind(id, tags.ifEmpty { id.replace('=', ':') }.split(','), "ranked" in marks, words)
        Row(kind, "onePerTown" in marks, words)
    }
    val alsoNames = KIND_ALSO_NAMES.map(::normalizeQuery).toSet()
    val phrases = LinkedHashMap<String, ListedKind>(rows.size * 50)
    var own: Map<String, ListedKind> = phrases
    for (lang in listOf(language) + (KIND_LANGUAGES - language)) {
        for (row in rows) for (word in row.words[lang].orEmpty()) {
            val phrase = normalizeQuery(word)
            val foreign = lang != language && (phrase.length < MIN_LETTERS || phrase in alsoNames)
            if (!foreign) phrases.putIfAbsent(phrase, row.kind)
        }
        if (lang == language) own = phrases.toMap()
    }
    return KindWords(language, phrases, alsoNames, rows.filter { it.onePerTown }.map { it.kind }.toSet(), own)
}
