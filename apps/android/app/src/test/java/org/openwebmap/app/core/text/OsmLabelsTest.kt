package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.filledStars

/** Pins the port to the web app's place/osmLabels.ts (and its osmLabels.test.ts). */
class OsmLabelsTest {
    @Test
    fun `names the kind of place in the app's language`() {
        assertEquals("Restaurant", kindLabel("amenity=restaurant", "en"))
        assertEquals("Apotheke", kindLabel("amenity=pharmacy", "de"))
        assertEquals("Flughafen", kindLabel("aeroway=aerodrome", "de"))
        assertNull(kindLabel(null, "en"))
    }

    @Test
    fun `lists the cuisines, unknown ones readable`() {
        assertEquals("Italian, Pizza", cuisineLabel("italian;pizza", "en"))
        assertEquals("Fusion food", cuisineLabel("fusion_food", "en"))
        assertNull(cuisineLabel(null, "en"))
    }

    @Test
    fun `languages without a column in the tables have their labels elsewhere`() {
        assertEquals("Farmacia", kindLabel("amenity=pharmacy", "es"))
        assertEquals("Aeropuerto", kindLabel("aeroway=aerodrome", "es"))
        assertEquals("Apteka", kindLabel("amenity=pharmacy", "pl"))
        // (no raw English for a kind the tables don't have)
        assertNull(kindLabel("shop=fishing_gear", "it"))
        assertEquals("Panetteria", labelIn("it", mapOf("en" to "Bakery"), "kind.bakery"))
        assertEquals("Bakery", labelIn("it", mapOf("en" to "Bakery"), "kind.no_such_kind"))
        assertEquals("Panadería", MISSING_KINDS.first { it.id == "bakery" }.name("es"))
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

    private fun keys(vararg tags: Pair<String, String>) = placeAttributes(mapOf(*tags), "en").map { it.key }

    @Test
    fun `tells recommended reservations from possible and required ones`() {
        assertEquals(listOf("reservationRecommended"), keys("reservation" to "recommended"))
        assertEquals(listOf("reservation"), keys("reservation" to "yes"))
        assertEquals(listOf("reservationRequired"), keys("reservation" to "required"))
        assertEquals(listOf("noReservation"), keys("reservation" to "no"))
        assertEquals(emptyList<String>(), keys("reservation" to "members_only"))
    }

    @Test
    fun `shows delivery for yes, only and delivery hours, takeaway only apart`() {
        assertEquals(listOf("delivery"), keys("delivery" to "yes"))
        assertEquals(listOf("delivery"), keys("delivery" to "Mo-Su 17:00-22:00"))
        assertEquals(listOf("deliveryOnly"), keys("delivery" to "only"))
        assertEquals(emptyList<String>(), keys("delivery" to "no"))
        assertEquals(listOf("takeaway"), keys("takeaway" to "yes"))
        assertEquals(listOf("takeawayOnly"), keys("takeaway" to "only"))
    }

    @Test
    fun `counts every kind of outdoor seating`() {
        for (where in listOf("yes", "sidewalk", "terrace", "garden", "pedestrian_zone")) {
            assertEquals(listOf("outdoor"), keys("outdoor_seating" to where))
        }
        assertEquals(emptyList<String>(), keys("outdoor_seating" to "no"))
    }

    @Test
    fun `finds the menu link, only web pages`() {
        assertEquals("https://a.de/karte", menuUrl(mapOf("website:menu" to "https://a.de/karte")))
        assertEquals("https://c.nl/menukaart.pdf", menuUrl(mapOf("website:menu" to "c.nl/menukaart.pdf")))
        assertNull(menuUrl(mapOf("website" to "https://a.de")))
        assertNull(webUrl("javascript:alert(1)"))
        assertNull(webUrl("ask at the bar"))
        assertNull(menuUrl(mapOf("website:menu" to "javascript:alert(1)")))
        assertEquals("https://a.de/de", webUrl("https://a.de/de; https://a.de/en"))
    }

    @Test
    fun `knows the places a menu belongs to`() {
        assertEquals(true, servesFood("amenity=restaurant"))
        assertEquals(true, servesFood("amenity=fast_food"))
        assertEquals(false, servesFood("amenity=pharmacy"))
        assertEquals(false, servesFood(null))
    }

    @Test
    fun `shows ratings as five stars`() {
        assertEquals(1, filledStars(0.0))
        assertEquals(4, filledStars(75.0))
        assertEquals(5, filledStars(100.0))
    }
}
