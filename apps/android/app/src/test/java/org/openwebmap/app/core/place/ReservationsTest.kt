package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.placeAttributes

class ReservationsTest {
    private val restaurant = Place(
        "N1", "Testlokal", LngLat(13.4, 52.5), category = "amenity=restaurant",
        osmType = "node", osmId = 1, tags = mapOf("website" to "https://testlokal.example.org"),
    )

    @Test
    fun `takes any of the three mapped links and keeps the reservation policy`() {
        val url = "https://tables.example.org/book?id=123#restaurant"
        for (key in listOf("reservation:website", "website:reservation", "website:booking")) {
            val tags = mapOf(key to url, "reservation" to "required")
            assertEquals(url, reservationUrl(restaurant.copy(tags = tags)).toString())
            assertEquals(listOf("reservationRequired"), placeAttributes(tags, "en", hasReservationLink = true).map { it.key })
        }
        assertEquals(listOf("reservation"), placeAttributes(emptyMap(), "en", hasReservationLink = true).map { it.key })
    }

    @Test
    fun `a website or a policy alone is not a booking link`() {
        val cafe = restaurant.copy(category = "amenity=cafe")
        assertNull(reservationUrl(cafe))
        assertNull(reservationUrl(cafe.copy(tags = mapOf("reservation" to "yes", "website" to "https://cafe.example.org"))))
        assertNull(reservationUrl(cafe.copy(tags = mapOf("website:booking" to "javascript:alert(1)"))))
        val mapped = cafe.copy(tags = mapOf("website:booking" to "https://cafe.example.org/book"))
        assertNull(reservationUrl(mapped.copy(category = "tourism=hotel")))
        assertNull(reservationUrl(mapped.copy(tags = mapped.tags + ("reservation" to "no"))))
        assertEquals("cafe.example.org", reservationUrl(mapped)?.host)
    }
}
