package org.openwebmap.app.core.offline

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.offline.search.AreaSearch
import org.openwebmap.app.core.offline.search.GeocoderAnswer
import org.openwebmap.app.core.offline.search.OfflineGeocoder
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import java.util.Base64

class AreaSearchTest {
    @get:Rule val folder = TemporaryFolder()
    private val square = LngLat(11.575433, 48.136988)
    private val area = OfflineRegion(id = "area", cells = listOf(cellAt(square), cellAt(LngLat(8.68, 50.11))).sorted())
    private var installed = listOf(area)
    private val server = FakeHttp()
    private val map by lazy {
        folder.newFile().apply { writeBytes(Base64.getMimeDecoder().decode(fixture("offline/route.pmtiles.base64"))) }
    }

    private fun search(regional: String? = null, connected: Boolean = false): SearchHttp = SearchHttp(
        server,
        engine = if (regional == null) SearchEngine(OfflineGeocoder { emptyList() }::answer)
        else SearchEngine { _, _ -> GeocoderAnswer(200, regional) },
        hasIndex = { regional != null },
        offlineFirst = { !connected },
        connected = { connected },
        phoneContext = Dispatchers.Unconfined,
        areaSearch = AreaSearch({ installed }, { map }),
    )

    @Test
    fun `a route map alone answers name searches near and far without the network`() = runTest {
        val search = search()
        val geocoder = Geocoder(search, search::answersOnPhone, server) { "en" }
        for (center in listOf(square, LngLat(11.08, 49.45))) {
            val found = geocoder.find("Marienplatz München", center)
            assertTrue(found.fromPhone)
            assertEquals("Marienplatz", found.places.single().name)
            assertTrue(distanceM(square, found.places.first().lngLat) < 100)
            val station = geocoder.find("München Hauptbahnhof", center).places.first()
            assertEquals("München Hauptbahnhof", station.name)
            assertEquals("railway=station", station.category)
            assertTrue(distanceM(LngLat(11.557, 48.141), station.lngLat) < 100)
        }
        assertEquals("Marienplatz", geocoder.find("Marienpl", square).places.single().name)
        assertEquals("München Hauptbahnhof", geocoder.find("Muenchen Hbf", square).places.single().name)
        // A short form of Frankfurt am Main, ahead of the hotel named after the station.
        assertEquals("Frankfurt (Main) Hauptbahnhof", geocoder.find("Frankfurt Hauptbahnhof", square).places.first().name)
        val stations = listOf("q" to "Munich", "osm_tag" to "railway:station", "osm_tag" to "place:city")
        assertEquals(503, search.get("/api/search/api", stations).status)
        assertEquals(503, search.get("/api/search/api", listOf("q" to "Unknown")).status)
        installed = emptyList()
        assertFalse(search.answersOnPhone())
        assertTrue(server.requests.isEmpty())
    }

    @Test
    fun `a translated town name locates only places around that town`() = runTest {
        val search = search()
        val geocoder = Geocoder(search, search::answersOnPhone, server) { "en" }
        val frankfurt = LngLat(8.68, 50.11)
        for (query in listOf("Marienplatz Munich", "Marienplatz Monaco di Baviera")) {
            val place = geocoder.find(query, frankfurt).places.single()
            assertEquals("Marienplatz", place.name)
            assertTrue(distanceM(square, place.lngLat) < 100)
        }
        assertEquals("München", geocoder.find("Munich", frankfurt).places.single().name)
        // A regional result can already have the translated name and the same local name.
        val indexed = search("""{"features":[{"properties":{"name":"Munich","local_name":"München"},"geometry":{"coordinates":[11.5753,48.1371]}}]}""")
        val both = Geocoder(indexed, indexed::answersOnPhone, server) { "en" }
        assertEquals("Munich", both.find("Munich", frankfurt).places.single().name)
        // The hotel near the map centre is in Frankfurt, not Munich.
        assertTrue(geocoder.find("IntercityHotel", frankfurt).places.single().name.startsWith("IntercityHotel"))
        val query = listOf("q" to "IntercityHotel Munich", "lon" to "8.68", "lat" to "50.11")
        assertEquals(503, search.get("/api/search/api", query).status)
        assertTrue(server.requests.isEmpty())
    }

    @Test
    fun `a failed server cannot delay a short local match or hide an address once back`() = runTest {
        val search = search(connected = true)
        val path = "/api/search/api"
        server.on(path) { HttpResponse(503, "") }
        assertTrue(search.get(path, listOf("q" to "Marienplatz München")).ok)
        val geocoder = Geocoder(search, search::answersOnPhone, server) { "de" }
        assertEquals("München Hauptbahnhof", geocoder.find("Hbf", square).places.single().name)
        assertEquals(1, server.requests.size)
        server.on(path) { ok("""{"type":"FeatureCollection","features":[]}""") }
        assertFalse(geocoder.namedNearby(square, "pizza", listOf("amenity:restaurant")).fromPhone)
        assertFalse(search.get(path, listOf("q" to "Kirchgasse 15")).local)
        assertFalse(search.get("/api/search/reverse").local)
    }

    @Test
    fun `regional results survive and an area only contributes points inside its cells`() = runTest {
        val answer = """{"features":[{"properties":{"name":"Tübingen Hauptbahnhof"},"geometry":{"coordinates":[9.05,48.51]}}]}"""
        val search = search(answer)
        val geocoder = Geocoder(search, search::answersOnPhone, server) { "de" }
        val names = geocoder.find("Hauptbahnhof", square).places.map { it.name }
        assertEquals(listOf("München Hauptbahnhof", "Tübingen Hauptbahnhof"), names)
        assertEquals("München Hauptbahnhof", geocoder.find("Hauptbahnhof", square, limit = 1).places.single().name)
        // what the region's answer says about the query stays in it
        suspend fun kindWord(regional: String) = "\"kind_word\":true" in
            search(regional).get("/api/search/api", listOf("q" to "Hauptbahnhof", "lon" to "11.57", "lat" to "48.13")).body
        assertTrue(kindWord(answer.replace("]}}]}", "]}}],\"kind_word\":true}")))
        assertFalse(kindWord(answer))
        installed = listOf(area.copy(id = "gap", cells = listOf(cellAt(square) - 1, cellAt(square) + 1)))
        assertEquals("Tübingen Hauptbahnhof", geocoder.find("Hauptbahnhof", square).places.single().name)
        assertEquals(answer, search.get("/api/search/reverse").body)
        assertTrue(server.requests.isEmpty())
    }
}
