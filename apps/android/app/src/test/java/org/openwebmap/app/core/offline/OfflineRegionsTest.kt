package org.openwebmap.app.core.offline

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.io.File

class OfflineRegionsTest {
    private val nrw = OfflineRegion("nordrhein-westfalen", "Nordrhein-Westfalen", listOf(5.8, 50.3, 9.5, 52.6), 900, 800, "2026-11-28T13:00:00Z")
    private val koeln = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), 12, 240, "2026-11-28T13:06:23Z")
    private val dom = LngLat(6.9583, 50.9413)
    private val duesseldorf = LngLat(6.7735, 51.2277)
    private val berlin = LngLat(13.4, 52.52)

    @Test
    fun `reads the server's list and leaves out what is no usable region`() {
        val list = parseRegions(
            """{"regions":[
            {"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"2026-11-28T13:06:23Z","more":1},
            {"id":"../etc","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1},
            {"id":"UPPER","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1},
            {"id":"nobox","name":"x","bbox":[6.8,50.85],"mapBytes":1,"routingBytes":1},
            {"id":"flat","name":"x","bbox":[7.1,50.85,6.8,51.05],"mapBytes":1,"routingBytes":1},
            {"id":"empty","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":0,"routingBytes":1},
            {"id":"noname","name":"  ","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1}]}""",
        )
        assertEquals(listOf("koeln", "noname"), list.map { it.id })
        assertEquals(koeln, list.first())
        assertEquals("noname", list.last().name)
        assertEquals(emptyList<OfflineRegion>(), parseRegions("not json"))
        // and back: what the phone keeps of its own regions
        assertEquals(listOf(koeln, nrw), parseRegions(encodeRegions(listOf(koeln, nrw))))
        assertEquals(252L, koeln.bytes)
    }

    @Test
    fun `a region's id is a file name of ours`() {
        assertTrue(isRegionId("baden-wuerttemberg"))
        assertTrue(isRegionId("nl2"))
        assertFalse(isRegionId(""))
        assertFalse(isRegionId("-x"))
        assertFalse(isRegionId("a/b"))
        assertFalse(isRegionId("a.b"))
        assertFalse(isRegionId("a".repeat(65)))
    }

    @Test
    fun `the map is drawn from the smallest downloaded region under the view`() {
        assertEquals(koeln, regionAt(listOf(nrw, koeln), dom))
        assertEquals(nrw, regionAt(listOf(nrw, koeln), duesseldorf))
        assertNull(regionAt(listOf(nrw, koeln), berlin))
        assertNull(regionAt(emptyList(), dom))
    }

    @Test
    fun `a trip is routed by a region that holds all of it`() {
        assertEquals(koeln, regionFor(listOf(nrw, koeln), listOf(dom, LngLat(6.94, 50.936))))
        assertEquals(nrw, regionFor(listOf(nrw, koeln), listOf(dom, duesseldorf)))
        assertNull(regionFor(listOf(koeln), listOf(dom, duesseldorf)))
        assertNull(regionFor(listOf(nrw, koeln), listOf(dom, berlin)))
        assertNull(regionFor(listOf(nrw), emptyList()))
    }

    @Test
    fun `finds where a request to the router goes`() {
        val route = """{"locations":[{"lon":6.9583,"lat":50.9413,"type":"break"},{"lon":6.9,"lat":50.95},{"lon":6.7735,"lat":51.2277}],"costing":"auto"}"""
        assertEquals(listOf(dom, LngLat(6.9, 50.95), duesseldorf), requestPoints(route))
        val line = encodePolyline(listOf(dom, LngLat(6.95, 50.94), duesseldorf), 6).replace("\\", "\\\\")
        assertEquals(listOf(dom, duesseldorf), requestPoints("""{"encoded_polyline":"$line","shape_match":"edge_walk"}"""))
        assertEquals(listOf(dom, duesseldorf), requestPoints("""{"shape":[{"lon":6.9583,"lat":50.9413},{"lon":6.9,"lat":51.0},{"lon":6.7735,"lat":51.2277}]}"""))
        assertEquals(emptyList<LngLat>(), requestPoints("""{"costing":"auto"}"""))
        assertEquals(emptyList<LngLat>(), requestPoints("nonsense"))
    }

    // ---- the router's connection: the server, or the phone ----

    private val request = """{"locations":[{"lon":6.9583,"lat":50.9413},{"lon":6.94,"lat":50.936}],"costing":"auto"}"""
    private val farRequest = """{"locations":[{"lon":6.9583,"lat":50.9413},{"lon":13.4,"lat":52.52}],"costing":"auto"}"""
    private val http = FakeHttp()
    private var offlineFirst = false
    private var tiles: File? = File("koeln.routing.tar")
    private val asked = ArrayList<String>()
    private val routing = RoutingHttp(
        http,
        regions = { listOf(koeln) },
        tilesOf = { tiles },
        engine = { file, path, _ ->
            asked += "${file.name} $path"
            HttpResponse(200, "from the phone")
        },
        offlineFirst = { offlineFirst },
    )

    @Test
    fun `with a connection the server answers`() = runTest {
        http.on("/api/route/route") { ok("from the server") }
        assertEquals("from the server", routing.postJson("/api/route/route", request).body)
        assertEquals(emptyList<String>(), asked)
    }

    @Test
    fun `without an answer from the server the phone routes, if it has the region`() = runTest {
        http.on("/api/route/route") { throw ApiException("no connection") }
        http.on("/api/route/trace_attributes") { throw ApiException("no connection") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        assertEquals("from the phone", routing.postJson("/api/route/trace_attributes", request).body)
        assertEquals(listOf("koeln.routing.tar /api/route/route", "koeln.routing.tar /api/route/trace_attributes"), asked)
        // a trip that leaves the region: the failure is the server's
        try {
            routing.postJson("/api/route/route", farRequest)
            fail("expected an ApiException")
        } catch (e: ApiException) {
            assertEquals("no connection", e.message)
        }
        // a region whose routing file is gone
        tiles = null
        try {
            routing.postJson("/api/route/route", request)
            fail("expected an ApiException")
        } catch (_: ApiException) {
        }
    }

    @Test
    fun `in offline mode the phone is asked first, the server for what it can't answer`() = runTest {
        offlineFirst = true
        http.on("/api/route/route") { ok("from the server") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        assertEquals(0, http.to("/api/route/route").size)
        assertEquals("from the server", routing.postJson("/api/route/route", farRequest).body)
    }

    @Test
    fun `only routing goes to the phone`() = runTest {
        offlineFirst = true
        http.on("/api/traffic/v1/events/along") { ok("{}") }
        http.on("/api/search/api") { ok("{}") }
        assertEquals("{}", routing.postJson("/api/traffic/v1/events/along", request).body)
        assertEquals("{}", routing.get("/api/search/api", listOf("q" to "x")).body)
        assertEquals(emptyList<String>(), asked)
    }
}
