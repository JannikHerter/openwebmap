package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class CardMenuTest {
    private val berlin = Place(
        "node/437190321", "Piazza Rossa", LngLat(13.409291, 52.5190043),
        category = "amenity=restaurant", osmType = "node", osmId = 437190321, country = "de",
        tags = mapOf("contact:website" to "http://www.piazza-rossa.com/"),
    )

    @Test
    fun `the Berlin PDF index belongs only to that venue and edition`() {
        val menu = requireNotNull(cardMenu(berlin))
        assertEquals("Speisekarte-Piazza-Rossa-02.03.26.pdf", menu.url.substringAfterLast('/'))
        assertEquals(4, menu.pdfPages["Pizza"])
        assertNull(cardMenu(berlin.copy(osmType = "way")))
        assertNull(cardMenu(berlin.copy(name = "New tenant")))
        val updated = berlin.copy(tags = berlin.tags + ("website:menu" to "piazzarossa.de/new.pdf"))
        assertEquals(CardMenu("https://piazzarossa.de/new.pdf"), cardMenu(updated))
    }

    @Test
    fun `a national menu needs the right country and host and yields to a branch menu`() {
        val branch = berlin.copy(
            name = "L'Osteria", osmId = 5534476038, id = "node/5534476038",
            tags = mapOf("contact:website" to "https://losteria.net/de/restaurants/restaurant/berlin-memhardstrasse/"),
        )
        assertEquals(CardMenu("https://losteria.net/de/speisekarte/", chain = true), cardMenu(branch))
        assertNull(cardMenu(branch.copy(country = "at")))
        assertNull(cardMenu(branch.copy(tags = mapOf("website" to "https://losteria.net.example.org/"))))
        val local = branch.copy(tags = branch.tags + ("website:menu" to "https://example.org/local"))
        assertEquals(CardMenu("https://example.org/local"), cardMenu(local))
    }
}
