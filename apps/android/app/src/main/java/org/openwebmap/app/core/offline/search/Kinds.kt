package org.openwebmap.app.core.offline.search

import org.openwebmap.app.core.model.KIND_ALSO_NAMES
import org.openwebmap.app.core.model.KIND_ROWS
import org.openwebmap.app.core.model.normalizeQuery

/** Shorter words are as likely the start of a name, and "Bar" and "Spa" are towns. */
private const val MIN_LETTERS = 4

/**
 * The words for a kind of place in every language of the table, without those that are a town's
 * name too: a port of the engine's kinds.rs, whose list (kinds.txt) scripts/data/place-kinds.ts
 * makes from the same table.
 */
internal val KIND_PHRASES: Set<String> by lazy {
    val names = KIND_ALSO_NAMES.map(::normalizeQuery).toSet()
    KIND_ROWS.asSequence()
        .flatMap { row -> row.split('\t').drop(4) }
        .flatMap { it.split('|') }
        .filter { word -> normalizeQuery(word).let { it.codePointCount(0, it.length) >= MIN_LETTERS && it !in names } }
        .map(::normPhrase)
        .toSet()
}

/** The whole query (`normPhrase`) is the word for a kind of place. */
internal fun isKind(norm: String): Boolean = norm in KIND_PHRASES
