package org.openwebmap.app.core.model

import java.text.Normalizer
import java.util.Locale

/**
 * Query understanding: "pizza near me", "Apotheke mit Notdienst", "vegan restaurant open now",
 * "café met terras in Utrecht" → a nearby category, filters on its places' OSM tags and where to
 * look; everything else falls back to the normal search. The web app's search/intent.ts, rule
 * for rule (its word lists in QueryIntentWords.kt); both are tested against the same eval set,
 * apps/web/src/search/intent-cases.json.
 */

/** Filters on a place's OSM tags (the search index has them in `extra`); `id` as on the web. */
enum class Filter(val id: String) {
    OPEN("open"),
    ALL_DAY("allDay"),
    VEGAN("vegan"),
    VEGETARIAN("vegetarian"),
    GLUTEN_FREE("glutenFree"),
    OUTDOOR("outdoor"),
    WHEELCHAIR("wheelchair"),
    TAKEAWAY("takeaway"),
    DELIVERY("delivery"),
    WIFI("wifi"),
    CARDS("cards");
}

/** Words we understand but OpenStreetMap has no data for: said so instead of ignored silently. */
enum class Note(val id: String) {
    PRICE("price"),
    RATING("rating"),
    DUTY("duty");
}

/** OSM `cuisine` values of each cuisine, and how places serving it tend to be named. */
enum class Cuisine(val id: String, val values: List<String>, val names: List<String>) {
    PIZZA("pizza", listOf("pizza"), listOf("pizza", "pizzeria")),
    ITALIAN("italian", listOf("italian", "pizza", "italian_pizza"), listOf("pizzeria", "trattoria", "osteria", "ristorante")),
    CHINESE("chinese", listOf("chinese", "cantonese", "sichuan"), listOf("china")),
    JAPANESE("japanese", listOf("japanese", "sushi", "ramen"), listOf("sushi", "ramen")),
    SUSHI("sushi", listOf("sushi"), listOf("sushi")),
    INDIAN("indian", listOf("indian"), listOf("india")),
    THAI("thai", listOf("thai"), listOf("thai")),
    VIETNAMESE("vietnamese", listOf("vietnamese"), listOf("vietnam")),
    TURKISH("turkish", listOf("turkish", "kebab"), emptyList()),
    KEBAB("kebab", listOf("kebab", "doner", "shawarma"), listOf("kebab", "kebap", "döner", "doner", "shoarma")),
    GREEK("greek", listOf("greek"), listOf("gyros", "taverna")),
    MEXICAN("mexican", listOf("mexican", "tex-mex", "burrito", "tacos"), listOf("taco", "tacos", "burrito")),
    BURGER("burger", listOf("burger"), listOf("burger")),
    ASIAN("asian", listOf("asian", "chinese", "japanese", "thai", "vietnamese", "korean", "sushi"), listOf("asia", "wok")),
    FRENCH("french", listOf("french"), listOf("brasserie")),
    SPANISH("spanish", listOf("spanish", "tapas"), listOf("tapas", "bodega")),
    GERMAN("german", listOf("german", "regional"), emptyList()),
    KOREAN("korean", listOf("korean"), emptyList()),
    LEBANESE("lebanese", listOf("lebanese"), emptyList()),
    SEAFOOD("seafood", listOf("seafood", "fish", "fish_and_chips"), listOf("fisch", "vis")),
    STEAK_HOUSE("steak_house", listOf("steak_house"), listOf("steak"));
}

data class QueryIntent(
    /** Usually one; "Bäckerei oder Café" asks for two. */
    val categories: List<ListedKind>,
    val cuisine: Cuisine? = null,
    val filters: List<Filter> = emptyList(),
    /** "near me", "in der Nähe": around the user rather than the map. */
    val nearMe: Boolean = false,
    /** "nearest", "nächste": the list nearest first, not notable places first. */
    val nearest: Boolean = false,
    /** "in Köln", "bij het Vondelpark": a place to look around, as typed. */
    val location: String? = null,
    val notes: List<Note> = emptyList(),
)

data class ParsedQuery(
    /** Only when the whole query was understood and names a category. */
    val intent: QueryIntent?,
    /** What to send to the name search ("pizza" for "pizza near me", "Ikea" for "Ikea in der Nähe"). */
    val searchText: String,
    /**
     * "Köln Apotheke": what it asks for if its `location`, the words we don't know, is a town
     * (`isTownOf`). The caller looks that up; until then it is a name.
     */
    val guess: QueryIntent? = null,
)

private sealed interface Meaning {
    /** [table]: by a word of the table ([KindWords]), which a name has more often than ours. */
    data class Cat(val id: ListedKind, val table: Boolean = false) : Meaning
    data class Cuis(val id: Cuisine) : Meaning
    data class Filt(val id: Filter, val note: Note? = null) : Meaning
    data class Near(val nearest: Boolean = false) : Meaning
    /** A preposition before a place ("in", "bei", "près de"); `near`: alone it means near me. */
    data class Loc(val near: Boolean) : Meaning
    data class Remark(val id: Note) : Meaning
    data object Join : Meaning
    data object Stop : Meaning
}

private val MARKS = Regex("\\p{Mn}+")
private val SPACES = Regex("\\s+")
private val DASHES = Regex("[-–]")

fun normalizeQuery(text: String): String = normalizeLower(text.lowercase(Locale.ROOT))

/** Letters with a stroke of their own, which NFD doesn't take apart: "møbler", "żłobek". */
private val STROKES = mapOf('ß' to "ss", 'ø' to "o", 'ł' to "l", 'đ' to "d", 'ı' to "i", 'æ' to "ae")

private fun normalizeLower(text: String): String {
    // The dictionary is mostly printable ASCII, including multiword phrases. Skip
    // Unicode normalization and three regex passes when only hyphens need changing.
    if (text.all { it in ' '..'~' }) {
        val plain = text.replace('-', ' ').trim()
        if ("  " !in plain) return plain
    }
    val letters = buildString(text.length) { for (c in text) STROKES[c]?.let(::append) ?: append(c) }
    return Normalizer.normalize(letters, Normalizer.Form.NFD)
        .replace(MARKS, "")
        .replace(DASHES, " ")
        .replace(SPACES, " ")
        .trim()
}

/** Normalized phrase → meaning; the first meaning wins (specific lists before generic ones). */
private val PHRASES: Map<String, Meaning> = LinkedHashMap<String, Meaning>().apply {
    fun add(words: List<String>, m: Meaning) {
        for (w in words) putIfAbsent(normalizeQuery(w), m)
    }
    add(DUTY_WORDS, Meaning.Filt(Filter.OPEN, Note.DUTY))
    add(NEAREST_WORDS, Meaning.Near(nearest = true))
    add(NEAR_WORDS, Meaning.Near())
    for ((id, words) in FILTER_WORDS) add(words, Meaning.Filt(id))
    for ((id, words) in CUISINE_WORDS) add(words, Meaning.Cuis(id))
    for ((id, words) in CATEGORY_TERMS) add(words, Meaning.Cat(id))
    for ((id, words) in NOTE_WORDS) add(words, Meaning.Remark(id))
    for (w in LOC_WORDS) add(listOf(w), Meaning.Loc(w in LOC_ALSO_NEAR))
    add(STOP_WORDS, Meaning.Stop)
}

/** First word → maximum phrase length. A single word needs no joining. */
internal fun phraseLengths(phrases: Set<String>): Map<String, Int> = buildMap {
    for (phrase in phrases) {
        if (' ' !in phrase) continue
        val first = phrase.substringBefore(' ')
        put(first, maxOf(get(first) ?: 1, 1 + phrase.count { it == ' ' }))
    }
}

private val PHRASE_LENGTHS = phraseLengths(PHRASES.keys)

/** Prefix completion starts at three characters. Keep the dictionary's precedence within each group. */
private val COMPLETIONS = PHRASES.entries.groupBy { it.key.take(3) }

private val STEMS: List<Pair<String, Meaning>> =
    FILTER_STEMS.map { (s, id) -> s to Meaning.Filt(id) } + CUISINE_STEMS.map { (s, id) -> s to Meaning.Cuis(id) }

/** `norm`: normalized, without punctuation around it; `raw`: as typed, in lower case. */
private class Token(val norm: String, val raw: String, val start: Int, val end: Int)

/** [localKind]: a whole category word, excluding completions and words only in other languages' tables. */
private class Item(val from: Int, val to: Int, var meaning: Meaning?, val localKind: Boolean = false)

private val WORD = Regex("[^\\s,;!?()–-]+")
private val EDGES = Regex("^[^\\p{L}\\p{N}]+|[^\\p{L}\\p{N}]+$")

/** Words of the query with their place in it, so parts of it can be cut out as typed. */
private fun tokenize(query: String): List<Token> =
    WORD.findAll(query).mapNotNull { m ->
        val raw = m.value.lowercase(Locale.ROOT)
        val text = normalizeLower(raw)
        val norm = if (text.isNotEmpty() && text.first().isLetterOrDigit() && text.last().isLetterOrDigit()) text else text.replace(EDGES, "")
        if (norm.isEmpty()) null else Token(norm, raw, m.range.first, m.range.last + 1)
    }.toList()

/** Our own words first, then the table's. */
private fun meaningOf(phrase: String, kinds: KindWords?): Meaning? {
    val own = PHRASES[phrase]
    // Let the table distinguish Dutch parks from German parking. Keep the
    // category rules for "wo parken" and the table's name rules for "De Parken".
    if (own != null && (phrase != "parken" || kinds?.phrases?.get(phrase) == Category.PARKING)) return own
    return kinds?.phrases?.get(phrase)?.let { Meaning.Cat(it, table = true) }
}

/** Longest known phrase at each position, left to right; unknown words get no meaning. */
private fun scan(tokens: List<Token>, kinds: KindWords?): List<Item> {
    val items = mutableListOf<Item>()
    var i = 0
    outer@ while (i < tokens.size) {
        val word = tokens[i].norm
        val longest = maxOf(PHRASE_LENGTHS[word] ?: 1, kinds?.lengths?.get(word) ?: 1)
        for (len in minOf(longest, tokens.size - i) downTo 1) {
            val key = if (len == 1) word else tokens.subList(i, i + len).joinToString(" ") { it.norm }
            // the French "à" is a place's preposition ("pizza à Lyon"), the English "a" an article
            // ("café with a view"): the same once normalized
            val meaning = if (key == "a" && tokens[i].raw != "à") Meaning.Stop else meaningOf(key, kinds)
            if (meaning != null) {
                val localKind = meaning is Meaning.Cat && (!meaning.table || kinds != null && key in kinds.own)
                items += Item(i, i + len, meaning, localKind)
                i += len
                continue@outer
            }
        }
        val stem = STEMS.firstOrNull { word.startsWith(it.first) }
        items += Item(i, i + 1, stem?.second)
        i++
    }
    return items
}

/**
 * While typing: the last word(s) begun ("pizza near m", "café geöf", "tanks") count as the phrase
 * they begin. From 3 letters, and 5 for a category word (with 4 the town of Metz was a butcher).
 * A word of the table only when it is nearly typed: it has thousands, and a name begins like
 * one of them easily.
 */
private fun complete(tokens: List<Token>, items: List<Item>, kinds: KindWords?): List<Item> {
    val last = items.lastOrNull() ?: return items
    if (last.meaning != null) return items
    for (n in minOf(3, tokens.size) downTo 1) {
        val from = tokens.size - n
        val firstItem = items.indexOfFirst { it.from == from }
        if (firstItem < 0) continue
        // after "in", "bei" … it is a place being typed ("laadpaal bij het station")
        if (items.subList(0, firstItem).any { it.meaning is Meaning.Loc }) break
        val tail = if (n == 1) tokens[from].norm else tokens.subList(from, tokens.size).joinToString(" ") { it.norm }
        if (tail.length < 3) continue
        for ((key, meaning) in COMPLETIONS[tail.take(3)].orEmpty()) {
            if (key.length <= tail.length || !key.startsWith(tail)) continue
            if (meaning is Meaning.Stop || meaning is Meaning.Loc) continue
            if ((meaning is Meaning.Cat || meaning is Meaning.Cuis) && tail.length < 5) continue
            return items.subList(0, firstItem) + Item(from, tokens.size, meaning)
        }
        if (kinds == null || tail.length < KIND_LETTERS_TYPED || tail in kinds.alsoNames) continue
        for ((key, kind) in kinds.completions[tail.take(KIND_LETTERS_TYPED)].orEmpty()) {
            if (key.length > tail.length + KIND_LETTERS_LEFT || !key.startsWith(tail)) continue
            return items.subList(0, firstItem) + Item(from, tokens.size, Meaning.Cat(kind, table = true))
        }
    }
    return items
}

/** Letters that may be missing of a word of the table: "Spielpla", "dentis". */
private const val KIND_LETTERS_LEFT = 3

/** Between two kinds of place they ask for both: "Kino oder Theater". */
private val JOINING = setOf("or", "oder", "ou", "and", "und", "et", "en")

private val DIET = setOf(Filter.VEGAN, Filter.VEGETARIAN, Filter.GLUTEN_FREE)

private fun related(a: Cuisine, b: Cuisine) = a == b || b.id in a.values || a.id in b.values

/** Understands a search query; see `QueryIntent`. `kinds`: the shared table's words (`kindWords`). Pure. */
fun parseQuery(query: String, kinds: KindWords? = null): ParsedQuery {
    val tokens = tokenize(query)
    val items = complete(tokens, scan(tokens, kinds), kinds)
    fun text(a: Int, b: Int) = if (a < b) query.substring(tokens[a].start, tokens[b - 1].end).trim() else ""
    fun capitalized(item: Item) = query.getOrNull(tokens[item.from].start)?.isUpperCase() == true
    fun isThing(m: Meaning?) = m is Meaning.Cat || m is Meaning.Cuis

    val categories = mutableListOf<ListedKind>()
    val filters = mutableListOf<Filter>()
    val notes = mutableListOf<Note>()
    var cuisine: Cuisine? = null
    var nearMe = false
    var nearest = false
    var location: String? = null
    var outsideLocation = items
    var unknown = false
    var fromTable = false
    val naming = mutableListOf<String>()

    // "vegan" alone means vegan places to eat; a cuisine is a restaurant's; "Notdienst" a pharmacy's
    fun implied(): Category? = when {
        cuisine != null || filters.any { it in DIET } -> Category.RESTAURANT
        Note.DUTY in notes -> Category.PHARMACY
        else -> null
    }

    fun apply(it: Item) {
        when (val m = it.meaning) {
            is Meaning.Cat -> {
                if (m.id !in categories) categories += m.id
                if (m.table) fromTable = true
                naming += text(it.from, it.to)
            }
            is Meaning.Cuis -> {
                // "pizza or kebab": two cuisines can't be asked for at once, a name search instead
                // (but "italian pizza": one is a kind of the other)
                cuisine?.let { c -> if (!related(c, m.id)) unknown = true }
                // "pizza or Italian": the wider of the two
                if (cuisine.let { c -> c == null || c.id in m.id.values }) cuisine = m.id
                naming += text(it.from, it.to)
            }
            is Meaning.Filt -> {
                if (m.id !in filters) filters += m.id
                if (m.note != null && m.note !in notes) notes += m.note
            }
            is Meaning.Remark -> if (m.id !in notes) notes += m.id
            is Meaning.Near -> {
                nearMe = true
                if (m.nearest) nearest = true
            }
            else -> {}
        }
    }

    for ((k, it) in items.withIndex()) {
        // "of" is also English, "en" French. Only join two whole category words before
        // the location. In "Museum of Chocolate", "Chocolate" would complete to "chocolaterie".
        if (kinds?.language == "nl" && it.to == it.from + 1) {
            val word = tokens[it.from].norm
            if ((word == "en" || word == "of") && items.getOrNull(k - 1)?.localKind == true && items.getOrNull(k + 1)?.localKind == true)
                it.meaning = Meaning.Join
        }
        val m = it.meaning
        if (m == null) {
            unknown = true
            continue
        }
        if (m !is Meaning.Loc) {
            apply(it)
            continue
        }
        val after = items.subList(k + 1, items.size)
        var first = 0
        while (first < after.size && after[first].meaning is Meaning.Stop && !capitalized(after[first])) first++
        // a word we know, written as a name right after the preposition, is one ("in Essen", "in
        // Best"), and so is a word of the table ("laadpaal bij het station")
        fun named(i: Int): Boolean {
            val a = after.getOrNull(i) ?: return false
            if ((a.meaning as? Meaning.Cat)?.table == true) return true
            return a.meaning == null || (i == first && capitalized(a) && a.meaning !is Meaning.Near)
        }
        val thing = categories.isNotEmpty() || implied() != null
        if (after.indices.none { named(it) } || !thing) {
            // nothing unknown follows ("pizza near", "café met terras"), or nothing asked for yet
            if (m.near && after.isEmpty()) nearMe = true
            continue
        }
        // "in Köln", "in der Altstadt geöffnet": the place up to the last unknown word, the
        // modifiers after it still count; a category word after it is the name's ("near Van Gogh
        // Museum"), and so is an article written as a name ("in Den Haag", not "bij het station")
        var last = after.size - 1
        while (!named(last)) last--
        while (isThing(after.getOrNull(last + 1)?.meaning)) last++
        location = text(after[first].from, after[last].to)
        val rest = after.subList(last + 1, after.size)
        for (a in rest) apply(a)
        // When checking for a name, "Park" in "cinema or theatre near Hyde Park" isn't a third kind.
        if (fromTable && (first..last).any { after[it].meaning is Meaning.Cat }) {
            outsideLocation = items.subList(0, k + 1) + rest
        }
        break
    }

    implied()?.let { if (categories.isEmpty()) categories += it }
    // "sushi bar", "pizza bar": a restaurant (bars and pubs are tagged as such, not by cuisine)
    if (cuisine != null && categories == listOf(Category.BAR)) categories[0] = Category.RESTAURANT
    if (fromTable && isName(outsideLocation, tokens, categories, cuisine)) unknown = true

    if (!unknown && categories.isNotEmpty()) {
        val intent = QueryIntent(categories, cuisine, filters, nearMe, nearest, location, notes)
        return ParsedQuery(intent, naming.joinToString(" ").ifEmpty { query.trim() })
    }
    // (not "Flughafen Köln", "Berlin Zoo": the one they mean is among the results)
    val several = categories.isNotEmpty() && categories.none { kinds != null && it in kinds.onePerTown }
    val town = if (several && location == null) townOf(items, tokens) else null
    val guess = town?.let { (start, end) ->
        parseQuery("${query.substring(0, start)} ${query.substring(end)}".trim(), kinds).intent
            ?.takeIf { it.location == null }?.copy(nearMe = false, location = query.substring(start, end))
    }
    return ParsedQuery(null, withoutTrailingModifiers(query, tokens, items), guess)
}

/**
 * With a word of the table, kinds of place side by side are a name or something at another: "Hotel
 * Bahnhof", "Restaurant Strandbad", "Super-Pharm". With "oder" between them they ask for both. The categories' own words may stand
 * side by side ("bakery café"). (web: `named`)
 */
private fun isName(items: List<Item>, tokens: List<Token>, categories: List<ListedKind>, cuisine: Cuisine?): Boolean {
    if (cuisine != null) return true
    // "Le Parc", "The Beach": with an article and nothing else a name, too
    if (items.size == 2 && items[0].meaning is Meaning.Stop) return true
    if (categories.size == 1) return false
    val at = items.indices.filter { items[it].meaning is Meaning.Cat }
    return at.zipWithNext().any { (from, to) ->
        items.subList(from + 1, to).none {
            it.meaning is Meaning.Join || it.to == it.from + 1 && tokens[it.from].norm in JOINING
        }
    }
}

/** Words of a town's name at most, as in "Freiburg im Breisgau". */
private const val TOWN_WORDS = 3

/**
 * "Köln Apotheke", "Apotheke Bad Homburg": the only words we don't know, before or after the
 * others, may be a town: where they are in the query. Not after a little word: "Café de Paris"
 * is a name.
 */
private fun townOf(items: List<Item>, tokens: List<Token>): Pair<Int, Int>? {
    fun isThing(it: Item) = it.meaning is Meaning.Cat || it.meaning is Meaning.Cuis
    var first = items.indexOfFirst { it.meaning == null }
    val last = items.indexOfLast { it.meaning == null }
    if (first < 0) return null
    fun afterStop() = items.getOrNull(first - 1)?.meaning is Meaning.Stop
    if (items.subList(0, first).any(::isThing)) {
        if (afterStop() || items.subList(last + 1, items.size).any(::isThing)) return null
    } else {
        // "Den Haag apotheek"
        while (afterStop()) first--
    }
    val between = items.subList(first, last + 1)
    if (between.any { it.meaning != null && it.meaning !is Meaning.Stop && it.meaning !is Meaning.Loc }) return null
    val start = tokens[between.first().from].start
    val end = tokens[between.last().to - 1].end
    return if (end - start < 3 || between.size > TOWN_WORDS) null else start to end
}

/** "Ikea in der Nähe" → "Ikea", "Starbucks open now" → "Starbucks": the rest is a name. */
private fun withoutTrailingModifiers(query: String, tokens: List<Token>, items: List<Item>): String {
    var end = items.size
    fun trailing(m: Meaning?) = m is Meaning.Near || (m is Meaning.Loc && m.near) ||
        (m is Meaning.Filt && (m.id == Filter.OPEN || m.id == Filter.ALL_DAY) && m.note == null)
    while (end > 0 && trailing(items[end - 1].meaning)) end--
    // "jetzt geöffnet": the stop word before it too, but keep at least one word
    while (end > 1 && items[end - 1].meaning is Meaning.Stop && end < items.size) end--
    if (end == 0 || end == items.size) return query.trim()
    return query.substring(0, tokens[items[end - 1].to - 1].end).trim()
}

/** The category a search query asks for ("Apotheke", "cafés in der Nähe", "tanks…"), if any. */
fun matchCategory(query: String): Category? = parseQuery(query).intent?.categories?.firstOrNull() as? Category

private val YES = listOf("yes", "only")

/**
 * Each filter as alternatives of (OSM key, accepted values) (an OSM `;` list matches if one of its
 * values does). The same test runs in the geocoder (`osm_extra`) and on what comes back.
 */
private val FILTER_TAGS: Map<Filter, List<Pair<String, List<String>>>> = mapOf(
    Filter.ALL_DAY to listOf("opening_hours" to listOf("24/7")),
    Filter.VEGAN to listOf("diet:vegan" to YES, "cuisine" to listOf("vegan")),
    Filter.VEGETARIAN to listOf("diet:vegetarian" to YES, "diet:vegan" to YES, "cuisine" to listOf("vegetarian", "vegan")),
    Filter.GLUTEN_FREE to listOf("diet:gluten_free" to YES),
    // where the seats are says yes too ("terrace", "sidewalk" …; NearbyRank.kt takes all but "no")
    Filter.OUTDOOR to listOf(
        "outdoor_seating" to listOf("yes", "terrace", "garden", "sidewalk", "pedestrian_zone", "veranda", "patio", "street", "roof"),
    ),
    Filter.WHEELCHAIR to listOf("wheelchair" to listOf("yes", "designated")),
    Filter.TAKEAWAY to listOf("takeaway" to YES),
    Filter.DELIVERY to listOf("delivery" to YES),
    Filter.WIFI to listOf("internet_access" to listOf("wlan", "yes", "wifi")),
    Filter.CARDS to listOf(
        "payment:credit_cards" to listOf("yes"),
        "payment:debit_cards" to listOf("yes"),
        "payment:contactless" to listOf("yes"),
    ),
)

private fun alternatives(cuisine: Cuisine?, filters: List<Filter>): List<List<Pair<String, List<String>>>> =
    listOfNotNull(cuisine?.let { listOf("cuisine" to it.values) }) + filters.mapNotNull { FILTER_TAGS[it] }

/** The geocoder's `osm_extra` parameters ("cuisine:pizza", …). */
fun extraParams(cuisine: Cuisine?, filters: List<Filter>): List<String> =
    alternatives(cuisine, filters).map { alts -> alts.joinToString("|") { (k, v) -> "$k:${v.joinToString(",")}" } }

private fun listHas(value: String?, wanted: List<String>): Boolean =
    value != null && value.split(';').any { it.trim().lowercase(Locale.ROOT) in wanted }

/** Whether a place's OSM tags satisfy one filter. OPEN is checked by the caller (needs the time). */
fun matchesFilter(tags: Map<String, String>, filter: Filter): Boolean = when (filter) {
    // the whole value: "24/7; Dec 25 off" is not always open
    Filter.ALL_DAY -> tags["opening_hours"]?.trim() == "24/7"
    else -> filter == Filter.OPEN || FILTER_TAGS.getValue(filter).any { (k, v) -> listHas(tags[k], v) }
}

private val NOT_WORD = Regex("[^\\p{L}\\p{N}]+")

/**
 * Whether a place serves the cuisine: by its `cuisine` tag, or by a word of its name, as written
 * with umlauts ("Bürgerhof" is no burger place). Tagged with another cuisine, the whole word
 * ("Pizza Licata" tagged italian, not "Gasthaus Fischer" tagged german); untagged, a word may
 * begin with it ("Pizzahaus"), except one of three letters ("vis", not "Visconti").
 */
fun matchesCuisine(name: String, tags: Map<String, String>, cuisine: Cuisine): Boolean {
    if (listHas(tags["cuisine"], cuisine.values)) return true
    val whole = !tags["cuisine"].isNullOrEmpty()
    val words = name.lowercase(Locale.ROOT).split(NOT_WORD)
    return cuisine.names.any { n -> words.any { if (whole || n.length < 4) it == n else it.startsWith(n) } }
}

/** Whether a found place passes the cuisine and tag filters (not OPEN). */
fun matchesIntent(name: String, tags: Map<String, String>, cuisine: Cuisine?, filters: List<Filter>): Boolean =
    (cuisine == null || matchesCuisine(name, tags, cuisine)) && filters.all { matchesFilter(tags, it) }
