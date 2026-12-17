package org.openwebmap.app.core.api

import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class SuggestionSessionTest {
    private val center = LngLat(6.96, 50.94)
    private val key = SuggestionKey("Rudolf", center, 12.0, "de", "https://example.org")
    private val results = listOf(Place("1", "Rudolfplatz", center))

    @Test
    fun `a cancelled pause costs nothing and requests stay a quarter second apart`() = runTest {
        val session = SuggestionSession { testScheduler.currentTime }
        val first = launch { session.waitForPause("Ru") }
        advanceTimeBy(100)
        first.cancel()
        session.waitForPause("Rud")
        assertEquals(220L, testScheduler.currentTime)
        session.waitForPause("Rudolf")
        assertEquals(470L, testScheduler.currentTime)
        advanceTimeBy(300)
        session.waitForPause("Ru")
        assertEquals(1_020L, testScheduler.currentTime)
    }

    @Test
    fun `reuses a successful spelling only in exactly the same search context for one minute`() {
        var now = 0L
        val session = SuggestionSession { now }
        assertNull(session.cached("R") { error("no need to read location") })
        session.remember(key, Found(results))
        assertSame(results, session.cached(key.text) { key })
        assertNull(session.cached(key.text) { null }) // offline
        assertNull(session.cached(key.text) { key.copy(center = null) })
        assertNull(session.cached(key.text) { key.copy(zoom = 13.0) })
        assertNull(session.cached(key.text) { key.copy(language = "nl") })
        assertNull(session.cached(key.text) { key.copy(server = "https://other.example") })
        assertNull(session.cached(key.text) { key.copy(limit = 6) })
        now = 60_000
        assertNull(session.cached(key.text) { key })
    }

    @Test
    fun `discards empty and on-device answers and bounds memory even for a long session`() {
        val session = SuggestionSession { 0L }
        session.remember(key, Found(emptyList()))
        assertNull(session.cached(key.text) { key })
        session.remember(key, Found(results, fromPhone = true))
        assertNull(session.cached(key.text) { key })
        session.remember(key, Found(results))
        repeat(12) { session.remember(key.copy(text = "R$it"), Found(results)) }
        assertNull(session.cached(key.text) { key })
    }
}
