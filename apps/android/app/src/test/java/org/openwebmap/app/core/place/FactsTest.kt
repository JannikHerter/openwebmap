package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.api.PlaceFact
import org.openwebmap.app.core.api.PlaceFacts
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.DistanceUnits
import java.util.Locale

/** The same cases as the web app's place/facts.test.ts. */
class FactsTest {
    private fun text(fact: PlaceFact, units: DistanceUnits = DistanceUnits.KILOMETRES) =
        factValue(fact, units, Locale.US, { "${it}s" }, { "${it}th century" })

    @Test
    fun `a fact's value in the user's units, a year as exact as it is known`() {
        for ((fact, metric, imperial) in listOf(
            Triple(PlaceFact("population", 1024621.0, year = 2024), "1,024,621 (2024)", null),
            Triple(PlaceFact("elevation", 2962.06), "2,962 m", "9,718 ft"),
            Triple(PlaceFact("height", 4.52), "4.5 m", "15 ft"),
            Triple(PlaceFact("length", 144.5), "145 m", "474 ft"),
            Triple(PlaceFact("length", 7845.0), "7.8 km", "4.9 mi"),
            Triple(PlaceFact("length", 1_233_000.0), "1,233 km", "766 mi"),
            Triple(PlaceFact("area", 405.01e6), "405 km²", "156 mi²"),
            Triple(PlaceFact("area", 3.4e6), "3.4 km²", "1.3 mi²"),
            Triple(PlaceFact("area", 250_000.0), "25 ha", "61.8 ac"),
            Triple(PlaceFact("area", 800.0), "800 m²", "0.2 ac"),
            Triple(PlaceFact("opened", 1889.0), "1889", "1889"),
            Triple(PlaceFact("began", 1870.0, precision = "decade"), "1870s", null),
            Triple(PlaceFact("began", 1.0, precision = "century"), "1st century", null),
            Triple(PlaceFact("began", 12.0, precision = "century"), "12th century", null),
            Triple(PlaceFact("began", 13.0, precision = "century"), "13th century", null),
            Triple(PlaceFact("began", 21.0, precision = "century"), "21st century", null),
            Triple(PlaceFact("architect", text = "Stephen Sauvestre"), "Stephen Sauvestre", "Stephen Sauvestre"),
        )) {
            assertEquals(metric, text(fact))
            if (imperial != null) assertEquals(imperial, text(fact, DistanceUnits.MILES))
        }
    }

    @Test
    fun `the elevation of what people climb to comes from OpenStreetMap`() {
        fun place(category: String, ele: String) = Place("x", "x", LngLat(0.0, 0.0), category = category, tags = mapOf("ele" to ele))
        val known = PlaceFacts(listOf(PlaceFact("elevation", 2960.0), PlaceFact("prominence", 1746.0), PlaceFact("colour", text = "grey")))
        fun values(place: Place) = cardFacts(place, known).map { it.value }
        assertEquals(listOf(2962.1, 1746.0), values(place("natural=peak", "2962.1 m")))
        assertEquals(listOf(2962.1, 1746.0), values(place("natural=peak", "2962,1")))
        // no number, two numbers: Wikidata's
        for (ele in listOf("high", "12;13", "")) assertEquals(listOf(2960.0, 1746.0), values(place("natural=peak", ele)))
        // a bus stop's elevation is nobody's question
        assertEquals(emptyList<PlaceFact>(), cardFacts(place("highway=bus_stop", "50"), null))
    }
}
