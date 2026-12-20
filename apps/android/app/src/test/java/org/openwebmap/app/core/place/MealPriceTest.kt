package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import java.time.LocalDate

class MealPriceTest {
    private val today = LocalDate.parse("2026-12-20")
    private val restaurant = Place(
        "N1855614678", "La Torre da Angelo / Turm 33", LngLat(8.445044, 49.4813423),
        category = "amenity=restaurant", osmType = "node", osmId = 1855614678,
    )

    @Test
    fun nearbyItalianRestaurantsHaveTheirOwnDatedEstimates() {
        val price = requireNotNull(mealPrice(restaurant, today))
        assertEquals(20..30, price.euros)
        assertEquals(LocalDate.parse("2026-04-25"), price.checked)
        assertEquals("https://en.wikivoyage.org/wiki/Special:PermanentLink/5430805#Eat", price.sourceUrl)
        val other = restaurant.copy(name = "Ristorante della Bona", osmId = 1783242596)
        assertEquals(20..50, mealPrice(other, today)?.euros)
        assertNull(mealPrice(restaurant, price.checked.plusYears(2).plusDays(1)))
        assertNull(mealPrice(restaurant, price.checked.minusDays(1)))
    }

    @Test
    fun aRestaurantAlsoListedAsAHotelKeepsItsMealEstimateInNameSearch() {
        val hotel = Place(
            "N409812366", "Zum Kranz", LngLat(7.6598434, 47.606307),
            category = "tourism=hotel", osmType = "node", osmId = 409812366,
        )
        assertEquals(25..45, mealPrice(hotel, today)?.euros)
    }

    @Test
    fun noEstimateForANamesakeNewTenantOrUnlistedPizzeria() {
        assertNull(mealPrice(restaurant.copy(osmType = "way"), today))
        assertNull(mealPrice(restaurant.copy(name = "New restaurant"), today))
        assertNull(mealPrice(restaurant.copy(name = "Piazza Rossa", osmId = 437190321, tags = mapOf("cuisine" to "italian", "fee" to "yes")), today))
    }
}
