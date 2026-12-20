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
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.offline.search.AreaSearch
import org.openwebmap.app.core.offline.search.GeocoderAnswer
import org.openwebmap.app.core.offline.search.OfflineGeocoder
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import java.util.Base64

class AreaSearchTest {
    @get:Rule val folder = TemporaryFolder()
    private val square = LngLat(11.575433, 48.136988)
    private val area = OfflineRegion(id = "area", cells = listOf(cellAt(square)))
    private var installed = listOf(area)
    private val server = FakeHttp()
    private val map by lazy {
        folder.newFile().apply { writeBytes(Base64.getMimeDecoder().decode(fixture("offline/munich.pmtiles.base64"))) }
    }

    private fun search(regional: String? = null): SearchHttp = SearchHttp(
        server,
        engine = if (regional == null) SearchEngine(OfflineGeocoder { emptyList() }::answer)
        else SearchEngine { _, _ -> GeocoderAnswer(200, regional) },
        hasIndex = { regional != null },
        offlineFirst = { true },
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
        installed = emptyList()
        assertFalse(search.answersOnPhone())
        assertTrue(server.requests.isEmpty())
    }

    @Test
    fun `regional results survive and an area only contributes points inside its cells`() = runTest {
        val answer = """{"features":[{"properties":{"name":"Tübingen Hauptbahnhof"},"geometry":{"coordinates":[9.05,48.51]}}]}"""
        val search = search(answer)
        val geocoder = Geocoder(search, search::answersOnPhone, server) { "de" }
        val names = geocoder.find("Hauptbahnhof", square).places.map { it.name }
        assertEquals(listOf("München Hauptbahnhof", "Tübingen Hauptbahnhof"), names)
        assertEquals("München Hauptbahnhof", geocoder.find("Hauptbahnhof", square, limit = 1).places.single().name)
        installed = listOf(area.copy(id = "gap", cells = listOf(cellAt(square) - 1, cellAt(square) + 1)))
        assertEquals("Tübingen Hauptbahnhof", geocoder.find("Hauptbahnhof", square).places.single().name)
        assertEquals(answer, search.get("/api/search/reverse").body)
        assertTrue(server.requests.isEmpty())
    }
}
