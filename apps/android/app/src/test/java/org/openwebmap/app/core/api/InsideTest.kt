package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** "At this place" (a port of the web app's place/inside.test.ts, plus the client). */
class InsideTest {
    private fun place(id: String, level: String? = null, category: String = "shop=books") = Place(
        id = id,
        name = id,
        lngLat = LngLat(4.885, 52.36),
        category = category,
        osmType = "node",
        osmId = 1,
        tags = level?.let { mapOf("level" to it) } ?: emptyMap(),
    )

    @Test
    fun knowsTheKindsOfPlacesWithShopsInside() {
        assertTrue(isVenue(place("Alexa", category = "shop=mall")))
        assertTrue(isVenue(place("Hbf", category = "railway=station")))
        assertTrue(isVenue(place("Rijksmuseum", category = "tourism=museum")))
        assertFalse(isVenue(place("Café", category = "amenity=cafe")))
        assertFalse(isVenue(place("x", category = "shop=mall").copy(osmId = null)))
    }

    @Test
    fun splitsLevelListsAndDropsWhatIsNotANumber() {
        assertEquals(listOf("0", "1"), levelsOfPlace(place("a", "0;1")))
        assertEquals(listOf("-1"), levelsOfPlace(place("a", " -1 ")))
        assertEquals(listOf("-1", "0", "1"), levelsOfPlace(place("a", "UG;-1-1")))
        assertEquals(emptyList<String>(), levelsOfPlace(place("a", "UG")))
        assertEquals(emptyList<String>(), levelsOfPlace(place("a")))
    }

    @Test
    fun groupsLowestFloorFirstUnknownLast() {
        val groups = groupByFloor(
            listOf(place("café", "1"), place("shop", "0"), place("kiosk"), place("bakery", "-1-1"), place("books", "0"), place("x", "2.5")),
        )
        assertEquals(
            listOf("-1" to listOf("bakery"), "0" to listOf("shop", "books"), "1" to listOf("café"), "2.5" to listOf("x"), null to listOf("kiosk")),
            groups.map { g -> g.level to g.places.map { it.id } },
        )
    }

    @Test
    fun searchesTheWholeDirectoryWithinTheSelectedKindAndKeepsFloors() {
        val places = listOf(
            place("Garden", category = "tourism=artwork"),
            place("Garden café", "1", "amenity=cafe"),
            place("Bakery", "0", "shop=bakery"),
            place("Garden gifts", "0", "shop=gift"),
            place("Garden Grill", "0;1", "amenity=restaurant"),
            place("Garden Pub", category = "amenity=pub"),
        )
        val inside = Inside(BBox(4.88, 52.35, 4.89, 52.37), places)
        assertEquals(
            listOf("0" to "Garden Grill", "1" to "Garden café", null to "Garden Pub"),
            inside.filteredFloors(" GARDEN ", InsideKind.FOOD).map { it.level to it.places.single().name },
        )
        assertEquals("Garden café", inside.filteredFloors("cafe", null).single().places.single().name)
        assertTrue(inside.filteredFloors("grill", InsideKind.SHOPS).isEmpty())
        assertEquals(listOf("Bakery", "Garden Grill"), inside.filteredFloors("", InsideKind.FOOD).first().places.map { it.name })
        assertEquals(groupByFloor(places), inside.filteredFloors("", null))
    }

    @Test
    fun asksTheGeocoderForTheVenueOfThePlace() = runTest {
        val http = FakeHttp()
        http.on("/api/search/inside") {
            ok(
                """{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"osm_type":"N","osm_id":5871204176,"osm_key":"shop","osm_value":"gift","name":"Rijksshop","extra":{"level":"-1"}},"geometry":{"type":"Point","coordinates":[4.885,52.36]}}],"venue":{"osm":"W29989787","name":"Rijksmuseum","bbox":[4.883,52.358,4.886,52.36],"parts":1}}""",
            )
        }
        val geocoder = Geocoder(http) { "en" }
        val museum = place("Rijksmuseum", category = "tourism=museum").copy(osmType = "way", osmId = 29989787)
        val inside = geocoder.inside(museum)!!
        assertEquals(listOf("Rijksshop"), inside.places.map { it.name })
        assertEquals(listOf("-1"), levelsOfPlace(inside.places[0]))
        assertEquals(4.883, inside.box.west, 0.0)
        val q = http.to("/api/search/inside").single().query.toMap()
        assertEquals("W29989787", q["osm"])
        assertEquals("tourism", q["osm_key"])
        assertEquals("museum", q["osm_value"])
        // not a venue: no request; no venue found: null
        assertNull(geocoder.inside(place("Café", category = "amenity=cafe")))
        http.on("/api/search/inside") { ok("""{"type":"FeatureCollection","features":[]}""") }
        assertNull(geocoder.inside(museum))
        assertEquals(2, http.to("/api/search/inside").size)
    }
}
