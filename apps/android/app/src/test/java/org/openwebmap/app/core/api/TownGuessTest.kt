package org.openwebmap.app.core.api

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

/** What the web app tests in search/nearbyWords.app.test.ts. */
class TownGuessTest {
    private fun place(name: String, kind: String, localName: String? = null) =
        Place(id = name, name = name, localName = localName, kind = kind, lngLat = LngLat(0.0, 0.0))

    private val koeln = place("Cologne", "city", "Köln")

    @Test
    fun `the rest of the query is a town by its name here or there, whatever its accents`() {
        assertTrue(isTownOf(koeln, "Köln", "Köln Apotheke", emptyList()))
        assertTrue(isTownOf(koeln, "cologne", "pharmacy cologne", emptyList()))
        assertFalse(isTownOf(null, "Müller", "Müller Apotheke", emptyList()))
        // a street, and a town the geocoder only found something like
        assertFalse(isTownOf(place("Köln", "street"), "Köln", "Köln Apotheke", emptyList()))
        assertFalse(isTownOf(koeln, "Kölner", "Kölner Apotheke", emptyList()))
    }

    @Test
    fun `a place with that very name wins, whichever way round`() {
        assertFalse(isTownOf(koeln, "Köln", "Köln Café", listOf(place("Café Köln", "house"))))
        assertTrue(isTownOf(koeln, "Köln", "Köln Café", listOf(place("Café Köln Süd", "house"))))
    }
}
