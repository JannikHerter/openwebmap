package org.openwebmap.app.core.api

import kotlinx.coroutines.delay
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class PhoneSuggestionsTest {
    private val center = LngLat(6.96, 50.94)
    private val key = SuggestionKey("Köl", center, 12.0, "de", "https://example.org")
    private val dom = Place("1", "Kölner Dom", center, address = "Domkloster 4, 50667 Köln")

    @Test
    fun `one local request survives typing and the complete search still sets the final order`() = runTest {
        val query = "Kölner Dom"
        val http = FakeHttp()
        val local = ok(fixture("search/koelner-dom-native.json"))
        http.on("/api/search/api") {
            delay(220)
            if (it.param("osm_tag") == null) local else ok("""{"features":[]}""")
        }
        http.on("/api/search/brand") { ok("""{"features":[]}""") }
        val geocoder = Geocoder(http) { "de" }
        suspend fun find(k: SuggestionKey) = geocoder.find(k.text, k.center, k.zoom, brands = true)
        val expected = find(key.copy(text = query))
        val full = http.requests.map { it.toString() }
        for (pace in listOf(110L, 150L, 200L)) {
            http.requests.clear()
            var shown = emptyList<Place>()
            var final: Found? = null
            val phone = PhoneSuggestions(this, { currentTime }, { key.copy(text = it) }, { true }, geocoder::preview) { shown = it }
            for (i in 1..query.length) {
                if (i > 1) advanceTimeBy(pace)
                phone.search(query.take(i), false, true, ::find, { final = it }, { error("search failed") })
                if (i >= 6) assertTrue(shown.any { it.id == "W4532022" })
            }
            assertEquals(null, final)
            advanceUntilIdle()
            assertEquals("Köl", http.requests.first().param("q"))
            assertEquals(full, http.requests.drop(1).map { it.toString() })
            assertEquals(expected.places, final?.places)
        }
    }

    @Test
    fun `discard a late prefix on edits or changed context and never preview offline`() = runTest {
        var context = key
        var online = true
        var shown = emptyList<Place>()
        var starts = 0
        val phone = PhoneSuggestions(this, { currentTime }, { context.copy(text = it) }, { online }, {
            starts++
            delay(80)
            listOf(dom)
        }) { shown = it }
        fun type(text: String) = phone.search(text, false, true, { delay(500); Found(emptyList()) }, {}, { error("failed") })
        fun begin() {
            type("Kö")
            type("Köl")
            runCurrent()
        }
        for (changed in listOf(key.copy(language = "nl"), key.copy(center = null), key.copy(server = "other"))) {
            begin()
            context = changed
            advanceTimeBy(100)
            assertTrue(shown.isEmpty())
            advanceUntilIdle()
        }
        begin()
        type("Koln")
        advanceTimeBy(100)
        assertTrue(shown.isEmpty())
        advanceUntilIdle()
        begin()
        advanceTimeBy(100)
        assertEquals(listOf(dom), shown)
        type("Kölner Domkloster 5")
        assertTrue(shown.isEmpty())
        type("Köl")
        assertTrue(shown.isEmpty())
        advanceUntilIdle()
        online = false
        begin()
        advanceUntilIdle()
        assertEquals(5, starts)
    }

    @Test
    fun `all words must still fit including addresses native names and station abbreviations`() {
        val station = dom.copy(name = "Cologne Central", tags = mapOf("name" to "Köln Hauptbahnhof"), address = "Trankgasse 11")
        assertEquals(listOf(station), stillMatching(listOf(dom, station), "Koln Hbf Trank"))
        assertTrue(stillMatching(listOf(station), "Köln Hbf 2").isEmpty())
    }
}
