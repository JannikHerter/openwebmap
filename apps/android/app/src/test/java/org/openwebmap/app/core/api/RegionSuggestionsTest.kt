package org.openwebmap.app.core.api

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.offline.OfflineRegion

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class RegionSuggestionsTest {
    private val center = LngLat(9.0536, 48.5203)
    private val key = SuggestionKey("Stiftskirche", center, 14.0, "de", "https://one.example")
    private var regions = listOf(OfflineRegion(id = "tuebingen", built = "1"))
    private val local = Found(listOf(Place("W29274390", "Stiftskirche St. Georg", center)), fromPhone = true)
    private val server = Found(listOf(Place("W2", "Stiftskirche", center)), complete = false)

    @Test
    fun `a tap keeps its row until release then the whole server answer wins even if incomplete`() = runTest {
        val search = RegionSuggestions(this, { currentTime }, { regions }) { true }
        val reply = CompletableDeferred<Found>()
        val result = async { search.find(key, { local }) { reply.await() } }
        val shown = search.preview.filterNotNull().first()
        assertEquals(local.places, shown.places)
        shown.touched.value = true
        reply.complete(server)
        runCurrent()
        assertFalse(result.isCompleted)
        assertTrue(search.canChoose(shown))
        shown.touched.value = false
        assertSame(server, result.await())
        assertNull(search.preview.value)
        assertFalse(search.canChoose(shown))
    }

    @Test
    fun `rows that still fit stay on every key and are not replaced under a finger`() = runTest {
        val georg = local.places.first()
        val school = Place("W3", "Stiftskirche Kindergarten", center, address = "Münzgasse 4, 72070 Tübingen")
        var text = key.text
        val search = RegionSuggestions(this, { currentTime }, { regions }) { it.text == text }
        var places = listOf(georg, school)
        fun type(query: String): Job {
            search.typed(query)
            text = query
            return launch { search.find(key.copy(text = query), { Found(places, fromPhone = true) }) { delay(9000); server } }
        }
        var typing = type(key.text)
        val first = search.preview.filterNotNull().first()
        assertEquals(places, first.places)
        // a letter deleted, typed again, and a word more: never a list without rows between them
        for ((query, rows) in listOf("Stiftskirch" to places, "Stiftskirche" to places, "Stiftskirche K" to listOf(school))) {
            typing.cancel()
            typing = type(query)
            runCurrent()
            val shown = checkNotNull(search.preview.value)
            assertEquals(rows, shown.places)
            assertTrue(search.canChoose(shown))
            assertFalse(search.canChoose(first))
        }
        // the phone's own answer to the new text waits for the finger too
        typing.cancel()
        typing = type("Stiftskirche")
        val held = checkNotNull(search.preview.value)
        held.touched.value = true
        places = listOf(georg)
        advanceTimeBy(1000)
        assertSame(held, search.preview.value)
        held.touched.value = false
        runCurrent()
        assertEquals(places, search.preview.value?.places)
        // another text, and a number that only starts the postcode: gone at once
        search.typed("Stiftskirche Köln")
        assertNull(search.preview.value)
        typing.cancel()
        places = listOf(school)
        typing = type("Stiftskirche Kindergarten")
        search.preview.filterNotNull().first()
        search.typed("Stiftskirche Kindergarten 7")
        assertNull(search.preview.value)
        typing.cancel()
    }

    @Test
    fun `a server that is slow but answers gets longer before the regions are asked`() = runTest {
        val search = RegionSuggestions(this, { currentTime }, { regions }) { true }
        var reads = 0
        suspend fun ask(answerMs: Long, answer: Found = server) = search.find(key, { local.also { reads++ } }) { delay(answerMs); answer }
        ask(400)
        assertEquals(1, reads)
        repeat(3) { ask(500) }
        assertEquals(1, reads)
        // it stalls: the regions a second later at most, and as early as ever once it is down
        ask(5000, local)
        assertEquals(2, reads)
        ask(400)
        assertEquals(3, reads)
    }

    @Test
    fun `fast answers, typing and missing regions do no speculative reads`() = runTest {
        val search = RegionSuggestions(this, { currentTime }, { regions }) { true }
        var reads = 0
        suspend fun read(): Found = local.also { reads++ }
        repeat(5) {
            val prefix = async { search.find(key.copy(text = key.text.take(it + 3)), ::read) { delay(9000); server } }
            advanceTimeBy(150)
            prefix.cancel()
        }
        assertSame(server, search.find(key, ::read) { delay(120); server })
        regions = emptyList()
        assertSame(server, search.find(key, ::read) { delay(3000); server })
        assertEquals(0, reads)
    }

    @Test
    fun `empty, failed and misleading local searches leave the server search alone`() = runTest {
        val search = RegionSuggestions(this, { currentTime }, { regions }) { true }
        suspend fun checkWaiting(query: String, read: suspend () -> Found) {
            val result = search.find(key.copy(text = query), read) {
                delay(800)
                assertNull(search.preview.value)
                server
            }
            assertSame(server, result)
        }
        checkWaiting(key.text) { throw ApiException("index unavailable") }
        checkWaiting(key.text) { Found(emptyList(), fromPhone = true) }
        checkWaiting("Amsterdam") { Found(listOf(Place("1", "Amsterdamer Straße", center)), fromPhone = true) }
        checkWaiting("Münzgasse 3") { Found(listOf(Place("2", "Münzgasse 32", center)), fromPhone = true) }
    }

    @Test
    fun `a blocking index read cannot delay the server or publish after cancellation`() = runTest {
        val search = RegionSuggestions(this, { currentTime }, { regions }) { true }
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val first = async {
            search.find(key, {
                started.complete(Unit)
                withContext(NonCancellable) { release.await() }
                local
            }) { started.await(); server }
        }
        started.await()
        runCurrent()
        assertTrue(first.isCompleted)
        assertSame(server, first.await())
        release.complete(Unit)
        runCurrent()
        assertNull(search.preview.value)
    }

    @Test
    fun `a new server or a replaced region invalidates the displayed rows even before the UI updates`() = runTest {
        var current = key
        val search = RegionSuggestions(this, { currentTime }, { regions }) { it == current }
        val result = async { search.find(key, { local }) { delay(9000); server } }
        val shown = search.preview.filterNotNull().first()
        current = key.copy(server = "https://two.example")
        assertFalse(search.canChoose(shown))
        current = key
        regions = listOf(regions.single().copy(built = "2"))
        assertFalse(search.canChoose(shown))
        search.regionsChanged()
        assertNull(search.preview.value)
        result.cancel()
    }
}
