package org.openwebmap.app.core.offline.search

/*
 * Port of engine/crates/owm-search/src/rerank.rs (Photon 1.3's QueryReranker): how much of the query a
 * result's name and address explain, 0..1 (1 = the localized name is the query).
 */

class View(
    /** name in the request language (with Photon's fallbacks), normalized */
    val name: String? = null,
    /** default, alt and short names (normalized, split at ';') */
    val secondary: List<String> = emptyList(),
    /** those of them that are short names (short_name: "KaDeWe", "TUM") */
    val short: List<String> = emptyList(),
    /** the names in the other indexed languages (normalized) */
    val others: List<String> = emptyList(),
    /** former names (old_name, normalized, split at ';') */
    val old: List<String> = emptyList(),
    val housenumber: String? = null,
    val street: String? = null,
    /** city, state, county, district names, postcode (+ without space), country: normalized */
    val terms: List<String> = emptyList(),
    val countryCode: String = "",
    val countryNames: List<String> = emptyList(),
    val importance: Double = 0.0,
    /** the default name, the one on the map (normalized) */
    val local: String? = null,
) {
    fun onStreet(street: String) =
        View(name, secondary, short, others, old, housenumber, street, terms, countryCode, countryNames, importance, local)
}

class RerankQuery private constructor(
    val norm: String,
    val multiTerm: Boolean,
    val full: Boolean,
    /** typed without small letters ("TUM") */
    val capitals: Boolean,
) {
    constructor(raw: String) : this(normPhrase(raw), raw.contains(','), raw.endsWith(' '), raw.none { it.isLowerCase() })

    /** The same query in other words (folded). */
    fun with(norm: String) = RerankQuery(norm, multiTerm, full, capitals)
}

/**
 * Up to so many letters a short name only counts as one in capitals: "tum" and "ber" are as
 * likely the start of another name.
 */
private const val SHORT_LETTERS = 4

private fun len(s: String): Double = s.codePointCount(0, s.length).toDouble()

/** Removes " term " (keeping one space) from todo if present. */
private fun take(todo: StringBuilder, term: String): Boolean {
    if (term.isEmpty()) return false
    val pat = " $term "
    val i = todo.indexOf(pat)
    if (i < 0) return false
    todo.delete(i + 1, i + pat.length)
    return true
}

private fun blank(todo: CharSequence) = todo.isBlank()

private fun matchMain(todo: StringBuilder, name: String?): Double {
    if (name == null) return 0.0
    if (take(todo, name)) return len(name)
    if (' ' !in name) return 0.0
    val words = name.split(' ').filter { it.isNotEmpty() }
    var m = 0.0
    if (words.size > 1) {
        for (w in words) if (take(todo, w)) m += len(w)
    }
    return m * 0.6
}

private fun matchCountry(todo: StringBuilder, name: String): Double {
    if (name.isEmpty()) return 0.0
    val pat = " $name "
    // A matching prefix or suffix leaves something over in UTF-8 exactly when it does in UTF-16.
    if (pat.length < todo.length) {
        if (todo.startsWith(pat)) {
            todo.delete(0, pat.length - 1)
            return len(name)
        }
        if (todo.endsWith(pat)) {
            todo.delete(todo.length - pat.length + 1, todo.length)
            return len(name)
        }
    }
    return 0.0
}

private fun matchHousenumber(todo: StringBuilder, hn: String): Double {
    if (take(todo, hn)) return len(hn)
    val sp = hn.indexOf(' ')
    if (sp >= 0) {
        val pat = " ${hn.substring(0, sp)} "
        val i = todo.indexOf(pat)
        if (i > 0) {
            todo.delete(i + 1, i + 1 + sp)
            // (Rust: the byte length of the first word)
            return 0.5 * hn.substring(0, sp).toByteArray().size
        }
    }
    return 0.0
}

/**
 * A house's number and street (0 and todo unchanged without its number): the number first,
 * then the street, as in Photon. Unlike Photon, when the street's name has the number in it
 * too ("Rue du 9 mai 1944 9", "9 Rue du 9 mai 1944") the whole name is taken first and the
 * number from what is left, if that explains more: the number first would take the name's 9.
 */
private fun matchAddress(todo: StringBuilder, hn: String?, street: String?): Double {
    if (hn == null) return 0.0
    val byHn = StringBuilder(todo)
    var m = matchHousenumber(byHn, hn)
    if (m > 0.0) m += matchMain(byHn, street)
    if (street != null) {
        val byStreet = StringBuilder(todo)
        if (take(byStreet, street)) {
            val n = matchHousenumber(byStreet, hn)
            if (n > 0.0 && len(street) + n > m) {
                todo.setLength(0)
                todo.append(byStreet)
                return len(street) + n
            }
        }
    }
    if (m > 0.0) {
        todo.setLength(0)
        todo.append(byHn)
    }
    return m
}

/** a street's other names that are in its own language */
private val OWN_LANGUAGE = setOf("alt", "loc", "reg", "short", "official")

/**
 * How much of the query a result on a street explains, by the street's name that explains the
 * most: a street has a name per language, and people type the one on the sign ("Gedimino pr. 16"
 * with the app in German, where the street is Gediminas-Prospekt). The view returned has that
 * name. (search.rs `rerank_street`)
 */
fun rerankStreet(q: RerankQuery, vw: View, names: Map<String, String>): Pair<Double, View> {
    var best = rerank(q, vw) to vw
    if (names.size < 2 && names.values.none { ';' in it }) return best
    // (a street's other names in its own language count less, as a place's do: "Via Garibaldi" for
    // Via Giuseppe Garibaldi isn't quite the street that is just called that)
    val others = sortedMapOf<String, Double>()
    for ((k, n) in names) {
        if (k == "old") continue
        val share = if (k in OWN_LANGUAGE) 0.9 else 1.0
        for (name in n.split(';').map(::normPhrase)) {
            if (name.isNotEmpty() && name != vw.street) others.merge(name, share, ::maxOf)
        }
    }
    for ((name, share) in others) {
        val other = vw.onStreet(name)
        val rr = share * rerank(q, other)
        if (rr > best.first) best = rr to other
    }
    return best
}

/**
 * Without `parts` of names in other languages: they say which place is the better one, not that the
 * place searched for is found, which must not end the search.
 */
fun rerank(q: RerankQuery, r: View, parts: Boolean = true): Double {
    val query = q.norm
    if (query.isEmpty()) return 0.0
    // one of the place's other names, whole
    fun otherExact(): Double? = when {
        query !in r.secondary && query !in r.others -> null
        !q.capitals && len(query) <= SHORT_LETTERS && query in r.short -> W.SHORT_START
        else -> 0.95
    }
    r.name?.let { name ->
        if (!q.multiTerm) {
            if (query == name) return 1.0
            // the query is the place's own name, the one on the map ("Museumsinsel" for
            // "Museum Island" in English, "Hofbräuhaus" for "Hofbräuhaus am Platzl"): as exact
            // as the name in the request language, or a station named only "Museumsinsel"
            // would be a better match
            if (r.local != null && r.local == query) return W.LOCAL_EXACT
            // … or one of its other names, whole ("Avenue Clemenceau" for "Avenue Clemenceau -
            // Clemenceaulaan", its name in French), before the start of this one (but "burg" is
            // the start of "Burg (Spreewald)" more than its short name)
            otherExact()?.takeIf { it >= 0.95 }?.let { return it }
            if (name.startsWith(query)) {
                if (name.getOrNull(query.length) == ' ') return 0.9
                if (!q.full) return 0.8
            }
        }
    }
    // the query is the name in another language or an alternative name; exactly before the
    // start of another one ("BER", the airport's code, before its English name "Berlin Brandenburg …")
    if (!q.multiTerm) {
        val exact = otherExact() ?: 0.0
        if (exact >= 0.95) return exact
        // a name the place no longer has: not an exact match, or a well-known place far away
        // once called "Löwen" comes before the hotel "Löwen" next to the map
        if (query in r.old) return W.OLD_EXACT
        fun prefix(names: List<String>): Double? {
            for (n in names) {
                if (!n.startsWith(query) || n == query) continue
                if (n.getOrNull(query.length) == ' ') return 0.85
                if (!q.full) return 0.75
            }
            return null
        }
        (prefix(r.secondary) ?: prefix(r.others) ?: prefix(r.old))?.let { return maxOf(exact, it) }
        if (exact > 0.0) return exact
    }
    val qlen = len(query)
    var matches = 0.0
    val todo = StringBuilder(" $query ")
    var cc = matchCountry(todo, r.countryCode)
    for (c in r.countryNames) {
        if (cc > 0.0) break
        cc = matchCountry(todo, c)
    }
    matches += 0.85 * cc
    fun score(matches: Double) = if (matches == 0.0) 0.5 * r.importance else 0.8 * matches / qlen
    val hn = matchAddress(todo, r.housenumber, r.street)
    if (hn > 0.0) return score(matches + hn + matchTerms(todo, listOfNotNull(r.name) + r.secondary + r.terms))
    val terms = listOfNotNull(r.street) + r.terms
    val before = todo.toString()
    var main = matchMain(todo, r.name)
    for (n in r.secondary) {
        if (main > 0.0) break
        main = matchMain(todo, n) * 0.9
    }
    var best = score(matches + main + matchTerms(todo, terms))
    // part of its name in another language, if that explains more of the query: "Rustaveli
    // Avenue" for Shota Rustaveli Avenue, which is Rustaweli-Allee in German
    for (n in if (parts) r.others else emptyList()) {
        val rest = StringBuilder(before)
        val other = matchMain(rest, n) * 0.9
        if (other > 0.0) best = maxOf(best, score(matches + other + matchTerms(rest, terms)))
    }
    return best
}

/**
 * What the words left of the query are worth that are in the place's address: a whole part of it,
 * or a word of one.
 */
private fun matchTerms(todo: StringBuilder, terms: List<String>): Double {
    var matches = 0.0
    val rematch = ArrayList<String>()
    for (term in terms) {
        if (blank(todo)) return matches
        if (term.isEmpty()) continue
        if (take(todo, term)) {
            matches += 0.8 * len(term)
            continue
        }
        if (' ' in term) rematch.addAll(term.split(' ').filter { it.isNotEmpty() }) else rematch += term
    }
    for (w in todo.split(' ').filter { it.isNotEmpty() }) {
        if (rematch.any { it.startsWith(w) }) matches += 0.4 * len(w)
    }
    return matches
}
