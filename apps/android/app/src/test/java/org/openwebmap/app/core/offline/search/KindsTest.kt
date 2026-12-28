package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Port of engine/crates/owm-search/src/kinds.rs's tests. */
class KindsTest {
    @Test
    fun `the words for kinds of place are the server's`() {
        val server = File("../../../engine/crates/owm-search/src/kinds.txt").readLines().map(::normPhrase).toSet()
        assertEquals(server, KIND_PHRASES)
    }

    @Test
    fun `tells the word for a kind of place from a name`() {
        for (word in listOf("Kino", "hastane", "Krankenhaus", "Apteka", "çeşme", "Café", "swimming pool", "مستشفى", "أطباء"))
            assertTrue(word, isKind(normPhrase(word)))
        for (word in listOf("Burg", "Strand", "bar", "kin", "kino saulgau", "")) assertFalse(word, isKind(normPhrase(word)))
    }
}
