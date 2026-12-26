package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import java.time.YearMonth

/** Ports apps/web/src/place/cardFacts.test.ts. */
class CardFactsTest {
    private fun floor(level: String) = floorsToName(Place("N1", "Shop", LngLat(13.4, 52.5), tags = mapOf("level" to level)))

    @Test
    fun `names the floors to look on`() {
        assertEquals("1", floor("1"))
        assertEquals("-1", floor("-1"))
        assertEquals("0 / 1", floor("0;1"))
    }

    @Test
    fun `says nothing for the ground floor, a whole building or an unreadable value`() {
        for (level in listOf("0", "-1;0;1;2", "0-3", "EG", "")) assertNull(level, floor(level))
    }

    private fun checked(date: String) = hoursChecked(mapOf("check_date:opening_hours" to date), YearMonth.of(2026, 12))?.toString()

    @Test
    fun `tells of a check of the last year, or one three years ago or more`() {
        assertEquals("2026-12", checked("2026-12-24"))
        assertEquals("2025-12", checked("2025-12-01"))
        assertNull(checked("2025-11-30"))
        assertNull(checked("2024-01-01"))
        assertEquals("2023-12", checked("2023-12-31"))
        assertEquals("2019-05", checked("2019-05"))
    }

    @Test
    fun `ignores what is no date, and one still to come`() {
        for (date in listOf("2027-01-01", "2026-13-01", "2026", "yes", "24.12.2026")) assertNull(date, checked(date))
        assertNull(hoursChecked(emptyMap(), YearMonth.of(2026, 12)))
    }

    private fun instagram(value: String) = socialLinks(mapOf("contact:instagram" to value)).firstOrNull()?.url
    private fun facebook(value: String) = socialLinks(mapOf("contact:facebook" to value)).firstOrNull()?.url

    @Test
    fun `takes a link or a user name, without what shared links carry along`() {
        for (value in listOf(
            "cafe.krone",
            "@cafe.krone",
            "instagram.com/cafe.krone",
            "http://www.instagram.com/cafe.krone/?igsh=abc#top",
            "cafe.krone;cafe.krone.berlin",
        )) assertEquals(value, "https://instagram.com/cafe.krone", instagram(value))
        assertEquals("https://de-de.facebook.com/profile.php?id=100", facebook("https://de-de.facebook.com/profile.php?id=100&fbclid=x"))
        assertEquals("https://facebook.com/Kele-K%C3%B6nyv-V%C3%A1r-247622268620922", facebook("Kele-Könyv-Vár-247622268620922"))
    }

    @Test
    fun `never leads to another site under the network's name`() {
        for (value in listOf(
            "https://example.org/cafe.krone",
            "https://instagram.com.example.org/cafe",
            "https://instagram.com@example.org/cafe",
            "https://notinstagram.com/cafe",
            "javascript:alert(1)//instagram.com",
            "https://www.instagram.com/",
            "yes, ask at the bar",
            "",
        )) assertNull(value, instagram(value))
    }

    @Test
    fun `lists both networks, but not the page the website already is`() {
        val tags = mapOf("contact:facebook" to "cafekrone", "contact:instagram" to "cafekrone")
        assertEquals(listOf("Instagram", "Facebook"), socialLinks(tags).map { it.name })
        val website = "https://www.facebook.com/cafekrone/"
        assertEquals(listOf("Instagram"), socialLinks(tags + ("website" to website)).map { it.name })
    }
}
