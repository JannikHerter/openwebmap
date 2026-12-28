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
import java.util.Locale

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
    fun `never matches across a known border even for the same brand`() {
        val pump = station("fuel:gb:a", esso.lngLat, "Esso").copy(country = "gb")
        assertNull(assignStations(listOf(esso.copy(country = "ie")), listOf(pump))[esso.id])
        assertEquals(pump, assignStations(listOf(esso.copy(country = "gb")), listOf(pump))[esso.id])
    }

    @Test
    fun `keeps conflicting forecourt brands separate even at the same point`() {
        val pump = station("fuel:is:ob_010", esso.lngLat, "ÓB").copy(country = "is")
        val place = esso.copy(name = "ÓB", tags = mapOf("brand" to "Olís"))
        assertNull(assignStations(listOf(place), listOf(pump))[place.id])
        assertEquals(pump, assignStations(listOf(place.copy(tags = mapOf("brand" to "OB"))), listOf(pump))[place.id])
        val italian = station("fuel:it:1", esso.lngLat, "Agip Eni").copy(country = "it")
        val eni = esso.copy(name = "Eni", tags = mapOf("brand" to "Eni"))
        assertEquals(italian, assignStations(listOf(eni), listOf(italian))[eni.id])
    }

    @Test
    fun `formats the station's currency including UK pence`() {
        assertEquals("134.9p", formatFuelPrice(1.349, Locale.UK, "GBP"))
        assertEquals("232,10 ISK", formatFuelPrice(232.1, Locale.GERMAN, "ISK"))
        assertEquals("10.19 RON", formatFuelPrice(10.19, Locale.ENGLISH, "RON"))
        assertEquals("1.789 €", formatFuelPrice(1.789, Locale.ENGLISH))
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
            "en",
        )
        assertEquals(
            Place(id = "mtsk:d", name = "Freie Tankstelle Hornstraße", lngLat = LngLat(13.38072, 52.49668), address = "Hornstraße 3, 10963 Berlin", category = "amenity=fuel", country = "de"),
            p,
        )
        // France's have no name, and are in France
        val french = placeFromStation(station("fuel:fr:1", LngLat(7.6, 48.6)).copy(name = "", country = "fr"), "en")
        assertEquals("Gas station" to "fr", french.name to french.country)
    }

    @Test
    fun `reaches 100 m for a feed that names no stations (France)`() {
        fun at(m: Int) = station("fuel:fr:1", LngLat(13.39037, 52.49275 + m / 111_200.0)).copy(name = "", source = "fr")
        assertEquals(1, assignStations(listOf(esso), listOf(at(95))).size)
        assertEquals(0, assignStations(listOf(esso), listOf(at(105))).size)
    }

    @Test
    fun `names a fuel and a price's time as at the station`() {
        val source = FuelSource("MIMIT", names = mapOf("e5" to "Benzina"), served = "servito")
        val s = station("fuel:it:1", LngLat(12.5, 41.9))
            .copy(updated = "2026-12-22T07:51+01:00", times = mapOf("lpg" to "2026-07-01T23:05+02:00"), served = listOf("lpg"))
        assertEquals("Benzina", fuelLabel("e5", s, source))
        assertEquals("LPG (servito)", fuelLabel("lpg", s, source))
        assertEquals("Super E5", fuelLabel("e5", s))
        assertEquals("22 Dec, 07:51", reportedAt(s, "e5", Locale.ENGLISH))
        assertEquals("1 Jul, 23:05", reportedAt(s, "lpg", Locale.ENGLISH))
        assertEquals("1. Juli, 23:05", reportedAt(s, "lpg", Locale.GERMAN))
        assertNull(reportedAt(station("mtsk:a", LngLat(0.0, 0.0)), "e5", Locale.ENGLISH))
    }

    @Test
    fun `asks for the publishers, and keeps both halves' of a wide area`() = runTest {
        http.on("/api/places/v1/fuel") { req ->
            val (feed, lon) = if (req.param("bbox")!!.startsWith("7.")) "it" to 7.2 else "fr" to 6.9
            ok("""{"stations":[{"id":"fuel:$feed:1","lngLat":[$lon,43.8],"country":"$feed","prices":{"e5":1.8},"source":"$feed"}],
                "sources":{"$feed":{"name":"Publisher $feed","url":"https://example.org","names":{"e5":"x"}}},"max":[]}""")
        }
        val res = api.inBox(BBox(6.6, 43.6, 7.4, 44.0))!!
        assertEquals(listOf("1", "1"), http.to("/api/places/v1/fuel").map { it.param("credits") })
        assertEquals(listOf("1", "1"), http.to("/api/places/v1/fuel").map { it.param("currencies") })
        assertEquals(setOf("fr", "it"), res.sources.keys)
        assertEquals("Publisher it", res.sources[res.stations.last().source]?.name)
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
