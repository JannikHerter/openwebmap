package org.openwebmap.app.core.api

import kotlinx.coroutines.delay
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
                phone.search(query.take(i), false, true, ::find, { final = it }, { e, _ -> throw e })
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
    fun `discard a late preview on edits or changed context and never preview offline`() = runTest {
        var context = key
        var online = true
        var shown = emptyList<Place>()
        var starts = 0
        val phone = PhoneSuggestions(this, { currentTime }, { context.copy(text = it) }, { online }, {
            starts++
            delay(80)
            listOf(dom)
        }) { shown = it }
        fun type(text: String) = phone.search(text, false, true, { delay(500); Found(emptyList()) }, {}, { e, _ -> throw e })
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
        online = false
        begin()
        advanceUntilIdle()
        assertEquals(4, starts)
    }

    @Test
    fun `rows stay through every edit until better ones or the answer arrive`() = runTest {
        val zoo = Place("2", "Kölner Zoo", center, address = "Riehler Straße 173, 50735 Köln")
        for (fromPhone in listOf(false, true)) {
            var fails = false
            val lists = ArrayList<List<Place>>()
            var failures = 0
            val phone = PhoneSuggestions(this, { currentTime }, { key.copy(text = it) }, { !fromPhone }, { emptyList() }) { lists += it }
            fun type(text: String, submit: Boolean = false) = phone.search(text, submit, true, {
                delay(500)
                if (fails) throw ApiException("down")
                Found(if (it.text == "Kölner Q") emptyList() else listOf(dom, zoo), fromPhone)
            }, { lists += it.places }, { _, places -> failures++; lists += places })
            type("Kölner")
            advanceUntilIdle()
            assertEquals(listOf(dom, zoo), lists.last())
            lists.clear()
            // a letter deleted, a house number, a word that fits no row, another word
            for (text in listOf("Kölne", "Kölner Domkloster 5", "Kölner", "Kölner X", "Kölner Xy", "Bonn")) {
                type(text)
                advanceTimeBy(100)
            }
            assertEquals(List(6) { listOf(dom, zoo) }, lists)
            // a word that fits one of them
            type("Kölner")
            type("Kölner Z")
            assertEquals(listOf(zoo), lists.last())
            // the search failed: typed text or the keyboard's search key
            fails = true
            type("Kölner Zo")
            advanceUntilIdle()
            type("Kölner Zo", submit = true)
            advanceUntilIdle()
            assertEquals(2, failures)
            assertEquals(listOf(zoo), lists.last())
            // A different destination failed. The old row must go and stay gone on retry.
            type("Bonn")
            assertEquals(listOf(zoo), lists.last())
            advanceUntilIdle()
            assertTrue(lists.last().isEmpty())
            type("Bonn", submit = true)
            assertTrue(lists.last().isEmpty())
            advanceUntilIdle()
            // the answer is that there is nothing
            fails = false
            type("Kölner")
            advanceUntilIdle()
            type("Kölner Q")
            assertEquals(listOf(dom, zoo), lists.last())
            advanceUntilIdle()
            assertTrue(lists.last().isEmpty())
        }
    }

    @Test
    fun `a preview survives the position moving while it is on its way`() = runTest {
        var at = center
        var shown = emptyList<Place>()
        var starts = 0
        var asked: LngLat? = null
        val phone = PhoneSuggestions(this, { currentTime }, { key.copy(text = it, center = at) }, { true }, {
            starts++
            delay(250)
            listOf(dom)
        }) { shown = it }
        // a new fix with every key: 35 m apart, as on a motorway
        for (text in listOf("Kö", "Köl", "Köln", "Kölne", "Kölner")) {
            at = LngLat(at.lon + 0.0005, at.lat)
            phone.search(text, false, true, { asked = it.center; Found(listOf(dom)) }, {}, { e, _ -> throw e })
            advanceTimeBy(100)
        }
        assertEquals(listOf(dom), shown)
        assertEquals(1, starts)
        advanceUntilIdle()
        assertEquals(at, asked)
    }

    @Test
    fun `a preview serves a search nearby at about the same zoom, language and server`() {
        assertTrue(key.stillServes(key.copy(center = LngLat(6.961, 50.941), zoom = 12.4)))
        assertTrue(key.copy(center = null).stillServes(key.copy(center = null)))
        for (other in listOf(
            key.copy(center = LngLat(6.97, 50.94)), key.copy(center = null), key.copy(zoom = 14.0),
            key.copy(language = "nl"), key.copy(server = "other"), key.copy(text = "Kö"),
        )) assertFalse(key.stillServes(other))
    }

    @Test
    fun `all words must still fit including addresses native names and station abbreviations`() {
        val station = dom.copy(name = "Cologne Central", tags = mapOf("name" to "Köln Hauptbahnhof"), address = "Trankgasse 11")
        assertEquals(listOf(station), stillMatching(listOf(dom, station), "Koln Hbf Trank"))
        assertTrue(stillMatching(listOf(station), "Köln Hbf 2").isEmpty())
        val hbf = Place("2", "Dresden Hbf", center, category = "railway=station")
        for (typed in listOf("Dresden Hauptb", "Dresden Hb", "Dresden Hbf")) {
            assertEquals(listOf(hbf), stillMatching(listOf(hbf), typed))
        }
    }
}
