package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class DetailTextTest {
    @Test
    fun `addresses abbreviate only the current country in the displayed language`() {
        assertEquals("Köln", shortAddress("Köln, Deutschland", Locale.GERMAN, "DE"))
        assertEquals("Köln", shortAddress("Köln, Germany", Locale.ENGLISH, "DE"))
        assertEquals("Köln, Germany", shortAddress("Köln, Germany", Locale.ENGLISH, "NL"))
        assertEquals("Köln, Germany", shortAddress("Köln, Germany", Locale.ENGLISH, ""))
    }

    @Test
    fun `opening hours read one rule a line, the days in the app's language`() {
        assertEquals(
            "Mo-Fr 06:30-18:00\nSa 06:30-13:00",
            displayHours("Mo-Fr 06:30-18:00; Sa 06:30-13:00", Locale.GERMAN, "Feiertage", "geschlossen"),
        )
        assertEquals(
            "Mo, Di 09:00-12:00\nSo, Feiertage geschlossen",
            displayHours("Mo,Tu 09:00-12:00;Su,PH off", Locale.GERMAN, "Feiertage", "geschlossen"),
        )
        // the map's own words stay where there is nothing to translate
        assertEquals("24/7", displayHours("24/7", Locale.GERMAN, "Feiertage", "geschlossen"))
    }
}
