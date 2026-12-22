package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class AccessibilityTest {
    private fun place(id: String, category: String, vararg tags: Pair<String, String>) =
        Place(id, id, LngLat(13.34, 52.51), category = category, tags = mapOf(*tags))

    @Test
    fun keepsTheZoosLimitedAccessSeparateFromToiletsInside() {
        val zoo = place("Zoo", "tourism=zoo", "wheelchair" to "limited")
        val aquarium = place("Aquarium", "tourism=aquarium", "toilets:wheelchair" to "yes")
        val restroom = place("Elephant House", "amenity=toilets", "wheelchair" to "yes")
        val inside = listOf(
            aquarium, place("Restaurant", "amenity=restaurant", "wheelchair" to "yes"),
            place("Other WC", "amenity=toilets", "wheelchair" to "no"),
            place("Shop", "shop=gift", "toilets:wheelchair" to "limited"), restroom, aquarium,
        )
        val access = placeAccessibility(zoo, inside)!!
        assertEquals(WheelchairAccess.LIMITED, access.wheelchair)
        assertNull(access.toilets)
        assertEquals(listOf(restroom, aquarium), access.accessibleToiletsInside)
    }

    @Test
    fun reportsOnlyExplicitDetailsEvenWithoutAGeneralRating() {
        val cafe = place("Cafe", "amenity=cafe", "wheelchair" to "unknown", "toilets" to "yes", "outdoor_seating" to "yes")
        assertNull(placeAccessibility(cafe, emptyList()))
        val wc = place("WC", "amenity=toilets", "wheelchair" to "designated")
        val access = placeAccessibility(cafe, listOf(wc))!!
        assertNull(access.wheelchair)
        assertEquals(listOf(wc), access.accessibleToiletsInside)
        val conflict = place("WC", "amenity=toilets", "wheelchair" to "yes", "toilets:wheelchair" to "no")
        assertNull(placeAccessibility(cafe, listOf(conflict)))
    }

    @Test
    fun distinguishesLimitedAndNegativeToiletAccessAndKeepsTheMappersNote() {
        val bar = place("Bar", "amenity=bar", "wheelchair" to "yes", "toilets:wheelchair" to "limited", "wheelchair:description" to "Side entrance")
        assertEquals(
            PlaceAccessibility(WheelchairAccess.YES, WheelchairAccess.LIMITED, "Side entrance", emptyList()),
            placeAccessibility(bar, emptyList()),
        )
        val wc = place("WC", "amenity=toilets", "wheelchair" to "no")
        assertEquals(PlaceAccessibility(null, WheelchairAccess.NO, null, emptyList()), placeAccessibility(wc, emptyList()))
    }
}
