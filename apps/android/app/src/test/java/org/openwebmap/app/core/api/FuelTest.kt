package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp

import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.text

/** A port of the web app's fuel/fuel.test.ts, plus the requests. */
class FuelTest {
    private fun station(id: String, at: LngLat, brand: String? = null, prices: FuelPrices = mapOf("e10" to 1.7)) =
        FuelStation(id = id, name = id, brand = brand, lngLat = listOf(at.lon, at.lat), prices = prices)

    // OSM's Esso in Gneisenaustraße and the MTS-K station ~35 m away (by its address)
    private val esso = Place(id = "osm:1", name = "Esso", lngLat = LngLat(13.39037, 52.49275))
    private val jet = Place(id = "osm:2", name = "JET", lngLat = LngLat(13.37447, 52.48929))

    @Test
    fun `pairs each OSM station with the feed station at it`() {
        val a = station("mtsk:a", LngLat(13.39012, 52.49287), "ESSO")
        val b = station("mtsk:b", LngLat(13.37462, 52.48941), "JET")
        val pairs = assignStations(listOf(esso, jet), listOf(b, a))
        assertEquals("mtsk:a", pairs["osm:1"]?.id)
        assertEquals("mtsk:b", pairs["osm:2"]?.id)
    }

    @Test
    fun `reaches further for the same brand, not for another one`() {
        // ~110 m away
        val far = LngLat(13.39037, 52.49374)
        assertEquals(1, assignStations(listOf(esso), listOf(station("mtsk:a", far, "ESSO"))).size)
        assertEquals(0, assignStations(listOf(esso), listOf(station("mtsk:a", far, "Shell"))).size)
    }

    @Test
    fun `gives a feed station to one OSM station only (two forecourts of one station)`() {
        val twin = esso.copy(id = "osm:3", lngLat = LngLat(13.39047, 52.49278))
        val pairs = assignStations(listOf(esso, twin), listOf(station("mtsk:a", LngLat(13.39037, 52.49276))))
        assertEquals(1, pairs.size)
        assertEquals("mtsk:a", pairs["osm:1"]?.id)
    }

    @Test
    fun `picks the country's caps`() {
        val max = listOf(
            FuelMaxPrices("be", mapOf("e10" to 1.825), "2026-12-05", "statbel"),
            FuelMaxPrices("lu", mapOf("e10" to 1.604), "2026-12-04", "statec"),
        )
        fun at(lon: Double, lat: Double, country: String? = null) = Place(id = "p", name = "Station", lngLat = LngLat(lon, lat), country = country)
        assertEquals("be", maxPricesAt(at(4.3517, 50.8503), max)?.country) // Brussels
        assertEquals("lu", maxPricesAt(at(6.1296, 49.6116), max)?.country) // Luxembourg City
        assertNull(maxPricesAt(at(13.4, 52.5), max)) // Berlin
        assertNull(maxPricesAt(at(4.9, 52.37), max)) // Amsterdam
        // Martelange's strip is in Luxembourg, our outline puts it in Belgium: the index's country wins
        assertEquals("be", maxPricesAt(at(5.7395, 49.8335), max)?.country)
        assertEquals("lu", maxPricesAt(at(5.7395, 49.8335, "lu"), max)?.country)
        // a German MTS-K station by Aachen never gets the Belgian caps
        assertNull(maxPricesAt(at(6.02, 50.75, "de"), max))
    }

    @Test
    fun `lists a feed station the index doesn't know`() {
        val p = placeFromStation(
            station("mtsk:d", LngLat(13.38072, 52.49668)).copy(name = "Freie Tankstelle Hornstraße", address = "Hornstraße 3, 10963 Berlin"),
        )
        assertEquals(
            Place(id = "mtsk:d", name = "Freie Tankstelle Hornstraße", lngLat = LngLat(13.38072, 52.49668), address = "Hornstraße 3, 10963 Berlin", category = "amenity=fuel", country = "de"),
            p,
        )
    }

    @Test
    fun `shows E10 in the list when anything has it, else the first fuel something has`() {
        assertEquals("e10", listFuelKind(listOf(mapOf("diesel" to 1.6), mapOf("e10" to 1.7))))
        assertEquals("diesel", listFuelKind(listOf(mapOf("diesel" to 1.6, "lpg" to 0.9))))
        assertNull(listFuelKind(emptyList()))
    }

    @Test
    fun `reads a pump price typed with a comma or a point`() {
        assertEquals(1.639, parsePumpPrice("1,639")!!, 1e-9)
        assertEquals(1.7, parsePumpPrice(" 1.7 ")!!, 1e-9)
        assertNull(parsePumpPrice(""))
        assertNull(parsePumpPrice("16,39"))
    }

    private val http = FakeHttp()
    private var now = 0L
    private val api = FuelApi(http) { now }
    private val answer = """{"stations":[{"id":"mtsk:a","name":"Esso","lngLat":[13.39,52.49],"prices":{"e10":1.729},"source":"example"},
        {"id":"mtsk:b","name":"JET","lngLat":[13.37,52.49],"prices":{"diesel":1.619},"source":"example"}],
        "max":[{"country":"be","prices":{"e10":1.825},"validFrom":"2026-12-05","source":"statbel"}]}"""

    @Test
    fun `asks for a box, reuses the answer for a box inside it for a minute`() = runTest {
        http.on("/api/places/v1/fuel") { ok(answer) }
        val res = api.inBox(BBox(13.3, 52.4, 13.5, 52.6))!!
        assertEquals(listOf("mtsk:a", "mtsk:b"), res.stations.map { it.id })
        assertEquals(1.825, res.max.single().prices["e10"]!!, 1e-9)
        assertEquals("13.30000,52.40000,13.50000,52.60000", http.to("/api/places/v1/fuel").single().param("bbox"))
        // a card's small box inside the list's: from the answer, only what lies in it
        assertEquals(listOf("mtsk:a"), api.inBox(BBox(13.385, 52.48, 13.395, 52.5))!!.stations.map { it.id })
        assertEquals(1, http.to("/api/places/v1/fuel").size)
        now += 61_000
        api.inBox(BBox(13.385, 52.48, 13.395, 52.5))
        assertEquals(2, http.to("/api/places/v1/fuel").size)
    }

    @Test
    fun `a failing service is no answer, not an error`() = runTest {
        http.on("/api/places/v1/fuel") { throw ApiException("no connection") }
        assertNull(api.inBox(BBox(13.3, 52.4, 13.5, 52.6)))
    }

    @Test
    fun `sends a report with the price, and says when there were too many`() = runTest {
        http.on("/api/places/v1/fuel/complaints") { ok("""{"ok":true}""") }
        assertEquals(ComplaintResult.SENT, api.complain("mtsk:a", "wrongPriceDiesel", price = 1.639))
        val body = http.to("/api/places/v1/fuel/complaints").single().json
        assertEquals("mtsk:a", body["station"].text)
        assertEquals("wrongPriceDiesel", body["type"].text)
        assertEquals("1.639", body["price"].text)
        assertNull(body["text"])
        http.on("/api/places/v1/fuel/complaints") { HttpResponse(429, "") }
        assertEquals(ComplaintResult.TOO_MANY, api.complain("mtsk:a", "wrongPetrolStationName", text = "Esso Mehringdamm"))
    }
}
