package org.openwebmap.app.map

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

/** The traffic of a map's view, shared by the phone's map and the car's (web: traffic/TrafficLayer.tsx). */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class TrafficFeedTest {
    private val http = FakeHttp()
    private val utrecht = BBox(4.9219, 52.0313, 5.2734, 52.2070)

    private fun TestScope.feed() = TrafficFeed(this, TrafficApi(http), StandardTestDispatcher(testScheduler)) { testScheduler.currentTime }

    private fun serve() {
        http.on("/api/traffic/v1/flow/shapes") { ok(fixture("traffic/flow-shapes-utrecht.json")) }
        http.on("/api/traffic/v1/flow/speeds") { ok(fixture("traffic/flow-speeds-utrecht.json")) }
        http.on("/api/traffic/v1/events") { ok(fixture("traffic/events-brief-utrecht.json")) }
    }

    @Test
    fun `asks for the speeds and reports of a view once it rests, the shapes once`() = runTest {
        serve()
        val feed = feed()
        feed.onView(utrecht, 11.0)
        runCurrent()
        // a moving map asks once it rests
        assertEquals(0, http.requests.size)
        advanceTimeBy(301)
        assertEquals(7, feed.flow.value.size)
        assertTrue(feed.events.value.isNotEmpty())
        // the same view a moment later: nothing asked
        feed.onView(utrecht, 11.4)
        advanceTimeBy(1_000)
        assertEquals(3, http.requests.size)
        // a minute on, the speeds again but not the shapes
        feed.refresh(force = true)
        runCurrent()
        assertEquals(listOf("/api/traffic/v1/events", "/api/traffic/v1/flow/speeds"), http.requests.drop(3).map { it.path })
    }

    @Test
    fun `returning to the same car map reuses the roads and keeps traffic if the refresh fails`() = runTest {
        serve()
        val feed = feed()
        feed.onView(utrecht, 11.0)
        advanceTimeBy(300)
        val reports = feed.events.value
        val flow = feed.flow.value
        assertTrue(reports.isNotEmpty() && flow.isNotEmpty())
        feed.setPaused(true)
        feed.setPaused(false)
        advanceTimeBy(300)
        assertEquals(3, http.requests.size)
        feed.setPaused(true)
        http.on("/api/traffic/v1/flow/speeds") { throw ApiException("offline") }
        http.on("/api/traffic/v1/events") { throw ApiException("offline") }
        advanceTimeBy(TRAFFIC_REFRESH_MS)
        feed.refresh(force = true)
        runCurrent()
        assertEquals(3, http.requests.size)
        feed.setPaused(false)
        advanceTimeBy(300)
        assertEquals(5, http.requests.size)
        assertEquals(1, http.to("/api/traffic/v1/flow/shapes").size)
        assertEquals(reports, feed.events.value)
        assertEquals(flow, feed.flow.value)
    }

    @Test
    fun `one settled view requests all three parts together and can show flow before reports`() = runTest {
        serve()
        val reports = CompletableDeferred<Unit>()
        val roads = CompletableDeferred<Unit>()
        http.on("/api/traffic/v1/events") { reports.await(); null }
        http.on("/api/traffic/v1/flow/shapes") { roads.await(); null }
        val feed = feed()
        feed.onView(utrecht, 11.0)
        advanceTimeBy(50)
        feed.onView(utrecht, 12.0)
        advanceTimeBy(100)
        assertEquals(3, http.requests.size)
        assertTrue(http.requests.all { it.param("zoom") == "12" })
        roads.complete(Unit)
        runCurrent()
        assertEquals(7, feed.flow.value.size)
        assertTrue(feed.events.value.isEmpty())
        reports.complete(Unit)
        runCurrent()
        assertTrue(feed.events.value.isNotEmpty())
    }

    @Test
    fun `a speed failure does not discard successfully loaded road shapes`() = runTest {
        serve()
        var fail = true
        http.on("/api/traffic/v1/flow/speeds") { if (fail) throw ApiException("offline") else null }
        val feed = feed()
        feed.onView(utrecht, 11.0)
        advanceTimeBy(101)
        assertTrue(feed.flow.value.isEmpty())
        assertTrue(feed.events.value.isNotEmpty())
        fail = false
        feed.refresh(force = true)
        runCurrent()
        assertEquals(1, http.to("/api/traffic/v1/flow/shapes").size)
        assertEquals(2, http.to("/api/traffic/v1/flow/speeds").size)
        assertEquals(7, feed.flow.value.size)
    }

    @Test
    fun `changing service epochs retries one pair and ignores a late answer after turning off`() = runTest {
        serve()
        var answers = 0
        http.on("/api/traffic/v1/flow/shapes") {
            if (answers++ == 0) ok("""{"epoch":"old"}""") else null
        }
        val feed = feed()
        feed.onView(utrecht, 11.0)
        advanceTimeBy(101)
        assertEquals(2, answers)
        assertEquals(2, http.to("/api/traffic/v1/flow/speeds").size)
        assertEquals(7, feed.flow.value.size)
        val pending = CompletableDeferred<Unit>()
        http.on("/api/traffic/v1/flow/speeds") { pending.await(); null }
        feed.refresh(force = true)
        runCurrent()
        feed.setEnabled(false)
        pending.complete(Unit)
        runCurrent()
        assertTrue(feed.flow.value.isEmpty())
        assertTrue(feed.events.value.isEmpty())
    }

    @Test
    fun `late concurrent replies cannot repopulate the new server's map or geometry cache`() = runTest {
        serve()
        val late = CompletableDeferred<Unit>()
        val paths = listOf("/api/traffic/v1/events", "/api/traffic/v1/flow/shapes", "/api/traffic/v1/flow/speeds")
        var old = true
        for (path in paths) http.on(path) {
            if (!old) throw ApiException("new server offline")
            withContext(NonCancellable) { late.await() }
            null
        }
        val feed = feed()
        feed.onView(utrecht, 11.0)
        advanceTimeBy(101)
        for (path in paths) assertEquals(1, http.to(path).size)
        old = false
        feed.reset(serverChanged = true)
        runCurrent()
        late.complete(Unit)
        runCurrent()
        assertTrue(feed.events.value.isEmpty() && feed.flow.value.isEmpty())
        serve()
        feed.refresh(force = true)
        runCurrent()
        for (path in paths) assertEquals(3, http.to(path).size)
        assertTrue(feed.events.value.isNotEmpty() && feed.flow.value.isNotEmpty())
    }

    @Test
    fun `reports from zoom 9, speeds at every zoom`() = runTest {
        serve()
        val feed = feed()
        feed.onView(utrecht, 8.0)
        advanceTimeBy(301)
        assertEquals(0, http.to("/api/traffic/v1/events").size)
        assertEquals(7, feed.flow.value.size)
        feed.onView(utrecht, 4.5)
        advanceTimeBy(301)
        assertEquals("4", http.to("/api/traffic/v1/flow/speeds").last().param("zoom"))
        assertEquals(7, feed.flow.value.size)
    }

    @Test
    fun `a failed refresh keeps what is shown, switched off nothing is kept or asked`() = runTest {
        serve()
        val feed = feed()
        feed.onView(utrecht, 11.0)
        advanceTimeBy(301)
        http.on("/api/traffic/v1/flow/speeds") { throw ApiException("no connection") }
        http.on("/api/traffic/v1/events") { throw ApiException("no connection") }
        feed.refresh(force = true)
        runCurrent()
        assertEquals(7, feed.flow.value.size)
        assertTrue(feed.events.value.isNotEmpty())

        feed.setEnabled(false)
        assertEquals(emptyList<Any>(), feed.flow.value)
        assertEquals(emptyList<Any>(), feed.events.value)
        val asked = http.requests.size
        feed.onView(utrecht, 12.0)
        advanceTimeBy(1_000)
        assertEquals(asked, http.requests.size)
        serve()
        feed.setEnabled(true)
        runCurrent()
        assertEquals(7, feed.flow.value.size)
    }
}
