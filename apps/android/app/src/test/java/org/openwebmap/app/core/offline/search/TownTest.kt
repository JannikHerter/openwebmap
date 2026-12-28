package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The rules of town.rs that need no index. */
class TownTest {
    @Test
    fun `a town is typed by its first word`() {
        fun town(name: String, typed: String) = typed.lowercase() in townWords(mapOf("default" to name), listOf(words(typed)))
        assertTrue(town("Frankfurt am Main", "Frankfurt") && town("Donostia / San Sebastián", "San"))
        assertFalse(town("Cortes de Baza", "Baza") || town("Nielles-lès-Calais", "Calais"))
    }

    @Test
    fun `the numbers a street may have`() {
        assertTrue(mayHave(0, "17") && mayHave(16, "17") && mayHave(12, "32a") && mayHave(200, "290"))
        assertFalse(mayHave(12, "88") || mayHave(200, "301"))
    }
}
