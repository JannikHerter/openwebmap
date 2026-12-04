package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.ui.editUrl
import org.openwebmap.app.ui.osmUrl
import org.openwebmap.app.ui.starText

/** The web app's place/osmLabels.ts has no test of its own; these pin the port to its tables. */
class OsmLabelsTest {
    @Test
    fun `names the kind of place in the app's language`() {
        assertEquals("Restaurant", kindLabel("amenity=restaurant", "en"))
        assertEquals("Apotheke", kindLabel("amenity=pharmacy", "de"))
        assertNull(kindLabel(null, "en"))
    }

    @Test
    fun `lists the cuisines, unknown ones readable`() {
        assertEquals("Italian, Pizza", cuisineLabel("italian;pizza", "en"))
        assertEquals("Fusion food", cuisineLabel("fusion_food", "en"))
        assertNull(cuisineLabel(null, "en"))
    }

    @Test
    fun `picks out what a place offers, most useful first`() {
        val tags = mapOf(
            "diet:vegan" to "only", "outdoor_seating" to "yes", "reservation" to "required",
            "internet_access" to "wlan", "internet_access:fee" to "no", "payment:cash" to "no",
        )
        assertEquals(
            listOf("veganOnly", "outdoor", "reservationRequired", "wifiFree", "noCash"),
            placeAttributes(tags, "en").map { it.key },
        )
        // cash only: cash yes and cards no
        assertEquals(listOf("cashOnly"), placeAttributes(mapOf("payment:cash" to "yes", "payment:credit_cards" to "no"), "en").map { it.key })
    }

    @Test
    fun `links to the object on OpenStreetMap, or a note where there is none`() {
        val dom = Place("w1", "Kölner Dom", LngLat(6.9583, 50.9413), osmType = "way", osmId = 4532022)
        assertEquals("https://www.openstreetmap.org/edit?way=4532022", editUrl(dom))
        assertEquals("https://www.openstreetmap.org/way/4532022", osmUrl(dom))
        val pin = Place("pin", "", LngLat(6.95, 50.94), isPin = true)
        assertEquals("https://www.openstreetmap.org/note/new#map=19/50.94/6.95", editUrl(pin))
        assertEquals("https://www.openstreetmap.org/?mlat=50.94&mlon=6.95#map=19/50.94/6.95", osmUrl(pin))
    }

    @Test
    fun `shows ratings as five stars`() {
        assertEquals("★☆☆☆☆", starText(0.0))
        assertEquals("★★★★☆", starText(75.0))
        assertEquals("★★★★★", starText(100.0))
    }
}
