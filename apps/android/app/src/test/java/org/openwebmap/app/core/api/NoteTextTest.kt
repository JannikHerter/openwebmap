package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The texts of the notes we send to OpenStreetMap (web: ui/reportNote.test.ts). */
class NoteTextTest {
    @Test
    fun `takes http(s) addresses and bare domains as menu links`() {
        assertEquals("https://curry36.de/speisekarte", parseMenuLink(" https://curry36.de/speisekarte "))
        assertEquals("https://example.com/karte.pdf", parseMenuLink("example.com/karte.pdf"))
        // the same text as the web app sends (URL.href)
        assertEquals("https://example.com/", parseMenuLink("example.com"))
        assertEquals("https://xn--bckerei-mller-bfb28a.de/karte", parseMenuLink("https://bäckerei-müller.de/karte"))
    }

    @Test
    fun `refuses what isn't a web address`() {
        assertNull(parseMenuLink(""))
        assertNull(parseMenuLink("speisekarte"))
        assertNull(parseMenuLink("javascript:alert(1)"))
        assertNull(parseMenuLink("ftp://example.com/menu"))
        assertNull(parseMenuLink("see the board outside"))
        assertNull(parseMenuLink("https://example.com/" + "a".repeat(600)))
        // short as typed, too long once the umlauts are encoded
        assertNull(parseMenuLink("example.com/" + "ä".repeat(200)))
    }

    @Test
    fun `prefixes a problem with the place's name`() {
        assertEquals("Curry 36: Closed in 2026", noteText("Curry 36", " Closed in 2026 "))
        assertEquals("The path continues", noteText(null, "The path continues"))
    }

    @Test
    fun `names the tag and the object for a menu link`() {
        assertEquals(
            "Curry 36: Link zur Speisekarte: https://curry36.de/speisekarte\n" +
                "(website:menu=* https://www.openstreetmap.org/node/30022140)",
            menuNoteText("Curry 36", "node", 30022140, "curry36.de/speisekarte", "Link zur Speisekarte"),
        )
        assertEquals("link to the menu: https://a.de/m\n(website:menu=*)", menuNoteText(null, null, null, "https://a.de/m", "link to the menu"))
    }
}
