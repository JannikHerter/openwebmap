package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Port of engine/crates/owm-search/src/kinds.rs's tests. */
class KindsTest {
    @Test
    fun `the words for kinds of place and their tags are the server's`() {
        val server = HashMap<String, Set<String>>()
        for (line in File("../../../engine/crates/owm-search/src/kinds.txt").readLines()) {
            val (tags, words) = line.split('\t')
            for (word in words.split('|')) server.merge(normPhrase(word), tags.split(',').toSet()) { a, b -> a + b }
        }
        assertEquals(server, KIND_TAGS)
    }

    @Test
    fun `tells the word for a kind of place from a name`() {
        for (word in listOf("Kino", "hastane", "Krankenhaus", "Apteka", "çeşme", "Café", "swimming pool", "مستشفى", "أطباء", "Kirche", "church"))
            assertTrue(word, isKind(normPhrase(word)))
        // short ones and names of towns only if the ranking is to know them
        for (word in listOf("Burg", "Strand", "zoo", "Kapelle", "Hafen")) assertTrue(word, isKind(normPhrase(word)))
        for (word in listOf("Porto", "Berg", "Kirchen", "bar", "kin", "kino saulgau", "")) assertFalse(word, isKind(normPhrase(word)))
    }

    @Test
    fun `tells what every town has from sights`() {
        for ((k, v) in listOf("shop" to "bakery", "amenity" to "hospital", "building" to "civic", "tourism" to "hotel")) assertTrue("$k=$v", everyday(k, v))
        for ((k, v) in listOf("tourism" to "museum", "historic" to "castle", "building" to "church", "aeroway" to "aerodrome")) assertFalse("$k=$v", everyday(k, v))
    }
}
