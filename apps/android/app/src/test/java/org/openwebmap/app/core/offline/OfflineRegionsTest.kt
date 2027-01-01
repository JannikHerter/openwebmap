package org.openwebmap.app.core.offline

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.BackgroundSearch
import org.openwebmap.app.core.api.ExcludedSpot
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.ModeTime
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.ValidatedRouteResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.offline.search.SEARCH_INDEX_FORMAT
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.routeFixture
import java.io.File

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class OfflineRegionsTest {
    private val nrw = OfflineRegion("nordrhein-westfalen", "Nordrhein-Westfalen", listOf(5.8, 50.3, 9.5, 52.6), 900, 800, "20261128T130000Z")
    private val koeln = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), 12, 240, "20261128T130623Z")
    private val dom = LngLat(6.9583, 50.9413)
    private val duesseldorf = LngLat(6.7735, 51.2277)
    private val berlin = LngLat(13.4, 52.52)

    @Test
    fun `country downloads follow the app language even for a saved list or just a partial file`() {
        val belgium = koeln.copy(id = "belgie", name = "België / Belgique")
        val saved = parseRegions(encodeRegions(listOf(belgium))).single()
        assertEquals("Belgien", saved.displayName("de"))
        assertEquals("Belgium", saved.displayName("en"))
        assertEquals("België", saved.displayName("nl"))
        assertEquals("Belgique", saved.displayName("fr"))
        assertEquals("Niederlande", offlineRegionName("nederland", "de"))
        assertEquals("Luxemburg", offlineRegionName("luxembourg", "de"))
        assertEquals("Österreich", offlineRegionName("oesterreich", "de"))
        assertEquals("Schweiz & Liechtenstein", offlineRegionName("schweiz-liechtenstein", "de"))
        assertEquals("Dänemark", offlineRegionName("danmark", "de"))
        assertEquals("Slowenien", offlineRegionName("slovenija", "de"))
        assertEquals("Köln", koeln.displayName("fr"))
        // a country this app knows no id of: the server says which it is
        assertEquals("Italien & San Marino", koeln.copy(id = "italia", country = "it,sm").displayName("de"))
        assertEquals("koeln", offlineRegionName("koeln", "de"))
    }

    @Test
    fun `reads the server's list and leaves out what is no usable region`() {
        val list = parseRegions(
            """{"regions":[
            {"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z","more":1},
            {"id":"../etc","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1},
            {"id":"UPPER","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1},
            {"id":"nobox","name":"x","bbox":[6.8,50.85],"mapBytes":1,"routingBytes":1},
            {"id":"flat","name":"x","bbox":[7.1,50.85,6.8,51.05],"mapBytes":1,"routingBytes":1},
            {"id":"empty","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":0,"routingBytes":1},
            {"id":"nobuild","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1},
            {"id":"oddbuild","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1,"built":"../x"},
            {"id":"noname","name":"  ","bbox":[6.8,50.85,7.1,51.05],"mapBytes":1,"routingBytes":1,"built":"1"}]}""",
        )
        assertEquals(listOf("koeln", "noname"), list.map { it.id })
        assertEquals(koeln, list.first())
        assertEquals("noname", list.last().name)
        assertEquals(emptyList<OfflineRegion>(), parseRegions("not json"))
        // the server's list: "it has none" is not "this is no list" (a Wi-Fi's login page)
        assertEquals(emptyList<OfflineRegion>(), parseRegionList("""{"regions":[]}"""))
        assertEquals(listOf("koeln"), parseRegionList("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z"}]}""")?.map { it.id })
        assertNull(parseRegionList("<html>Please log in</html>"))
        assertNull(parseRegionList("{}"))
        assertNull(parseRegionList("""{"regions":"none"}"""))
        assertNull(parseRegionList("[]"))
        // an id listed twice: one region (the first entry)
        val twice = parseRegionList(
            """{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z3f9a1c0b"},
            {"id":"koeln","name":"Köln 2","bbox":[6.8,50.85,7.1,51.05],"mapBytes":13,"routingBytes":241,"built":"20261128T130624Z0a0a0a0a"}]}""",
        )
        assertEquals(listOf("Köln"), twice?.map { it.name })
        // one entry that is no region at all: not a list to delete anything by
        assertNull(parseRegionList("""{"regions":[null]}"""))
        assertNull(parseRegionList("""{"regions":[{}]}"""))
        assertNull(parseRegionList(encodeRegions(listOf(koeln.copy(poisBytes = -1)))))
        assertNull(parseRegionList(encodeRegions(listOf(koeln.copy(routingBytes = Long.MAX_VALUE)))))
        assertNull(parseRegionList("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z"},{"id":"../x"}]}"""))
        assertNull(parseRegionList("""{"regions":[{"id":"koeln","bbox":"here"}]}"""))
        // and back: what the phone keeps of its own regions
        assertEquals(listOf(koeln, nrw), parseRegions(encodeRegions(listOf(koeln, nrw))))
        val named = koeln.copy(localName = "Weekend")
        val manifest = encodeRegions(listOf(named))
        assertEquals(listOf(named), parseRegions(manifest))
        // The same JSON from a server cannot set the user's label.
        assertEquals(listOf(koeln), parseRegionList(manifest))
        assertEquals(252L, koeln.bytes)
    }

    @Test
    fun `a region's search index is downloaded when this app reads its format`() {
        val list = parseRegions(
            """{"regions":[
            {"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z","searchBytes":30,"searchFormat":$SEARCH_INDEX_FORMAT},
            {"id":"newer","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z","searchBytes":30,"searchFormat":${SEARCH_INDEX_FORMAT + 1}},
            {"id":"older","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z"},
            {"id":"odd","name":"x","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"routingBytes":240,"built":"20261128T130623Z","searchBytes":-1,"searchFormat":1}]}""",
        )
        assertEquals(listOf("koeln", "newer", "older"), list.map { it.id })
        val (withSearch, newer, older) = list
        assertTrue(withSearch.searchReadable)
        assertEquals(12L + 240 + 30, withSearch.bytes)
        // a format only a newer app reads: map and routing without it, and the app says so
        assertFalse(newer.searchReadable)
        assertTrue(newer.searchTooNew)
        assertEquals(12L + 240, newer.bytes)
        // a build from before search indexes
        assertFalse(older.searchReadable)
        assertFalse(older.searchTooNew)
        // on the phone without an index: the same build with one is worth the download ("Update")
        assertTrue(koeln.updatedBy(koeln.copy(searchBytes = 30, searchFormat = SEARCH_INDEX_FORMAT)))
        assertFalse(koeln.updatedBy(koeln.copy(searchBytes = 30, searchFormat = SEARCH_INDEX_FORMAT + 1)))
        assertFalse(koeln.updatedBy(koeln))
        assertTrue(koeln.updatedBy(koeln.copy(built = "20261205T100000Z")))
        assertFalse(withSearch.updatedBy(withSearch))
        // … and the row says what that downloads: of the same build only the index, of a new one all
        assertEquals(30L, koeln.updateBytes(koeln.copy(searchBytes = 30, searchFormat = SEARCH_INDEX_FORMAT)))
        val rebuilt = withSearch.copy(built = "20261205T100000Z")
        assertEquals(rebuilt.bytes, withSearch.updateBytes(rebuilt))
        assertEquals(rebuilt.mapBytes + rebuilt.routingBytes + rebuilt.searchBytes, withSearch.updateBytes(rebuilt))
        // stored without its extra POIs (by an app before them, or the file got lost): the same
        // build with them is an update of just that file, and with the index both
        assertTrue(koeln.updatedBy(koeln.copy(poisBytes = 3)))
        assertEquals(3L, koeln.updateBytes(koeln.copy(poisBytes = 3)))
        assertEquals(33L, koeln.updateBytes(koeln.copy(poisBytes = 3, searchBytes = 30, searchFormat = SEARCH_INDEX_FORMAT)))
        assertFalse(koeln.copy(poisBytes = 3).updatedBy(koeln.copy(poisBytes = 3)))
        // the app says why search is missing: also when the server added an index of a newer
        // format to the build on the phone
        assertTrue(newer.searchNeedsApp(null))
        assertTrue(koeln.searchNeedsApp(listOf(koeln.copy(searchBytes = 30, searchFormat = SEARCH_INDEX_FORMAT + 1))))
        assertFalse(koeln.searchNeedsApp(listOf(koeln.copy(built = "20261205T100000Z", searchBytes = 30, searchFormat = SEARCH_INDEX_FORMAT + 1))))
        assertFalse(koeln.searchNeedsApp(listOf(koeln.copy(searchBytes = 30, searchFormat = SEARCH_INDEX_FORMAT))))
        assertFalse(withSearch.searchNeedsApp(list))
    }

    @Test
    fun `a region's extra POIs are part of its download, in a file beside its map`() {
        val list = parseRegions(
            """{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":12,"poisBytes":3,"routingBytes":240,"built":"20261128T130623Z"}]}""",
        )
        assertEquals(3L, list.single().poisBytes)
        assertEquals(12L + 3 + 240, list.single().bytes)
        assertEquals("/files/koeln.20261128T130623Z.pois.pmtiles", poisOf("/files/koeln.20261128T130623Z.pmtiles"))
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
        // … and so is its build, which names the files of one version
        assertTrue(isBuildStamp("20261128T130623Z"))
        // (as build-offline.sh names them now: the time and a random part)
        assertTrue(isBuildStamp("20261128T130623Z3f9a1c0b"))
        assertFalse(isBuildStamp("a".repeat(33)))
        assertFalse(isBuildStamp(""))
        assertFalse(isBuildStamp("2026-11-28T13:06:23Z"))
        assertFalse(isBuildStamp("../x"))
        assertEquals("koeln.20261128T130623Z", koeln.files)
    }

    @Test
    fun `beyond every region the map is the nearest region's`() {
        val luxembourg = OfflineRegion("letzebuerg", "Lëtzebuerg", listOf(5.7, 49.4, 6.6, 50.2), 90, 80, "20261128T130000Z")
        // in one: that one, as before
        assertEquals(koeln, regionNear(listOf(nrw, koeln), dom))
        // a little east of Köln's box: still Köln's map (the server's would show nothing)
        assertEquals(koeln, regionNear(listOf(koeln, luxembourg), LngLat(7.15, 50.94)))
        // far away: whichever is nearer
        assertEquals(koeln, regionNear(listOf(koeln, luxembourg), berlin))
        assertEquals(luxembourg, regionNear(listOf(koeln, luxembourg), LngLat(6.1, 48.0)))
        assertNull(regionNear(emptyList(), dom))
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
        // the smallest first: its graph is the quickest to load; the larger one after it
        assertEquals(listOf(koeln, nrw), regionsFor(listOf(nrw, koeln), listOf(dom, LngLat(6.94, 50.936))))
        assertEquals(listOf(nrw), regionsFor(listOf(nrw, koeln), listOf(dom, duesseldorf)))
        assertEquals(emptyList<OfflineRegion>(), regionsFor(listOf(koeln), listOf(dom, duesseldorf)))
        assertEquals(emptyList<OfflineRegion>(), regionsFor(listOf(nrw, koeln), listOf(dom, berlin)))
        assertEquals(emptyList<OfflineRegion>(), regionsFor(listOf(nrw), emptyList()))
    }

    @Test
    fun `finds where a request to the router goes`() {
        val route = """{"locations":[{"lon":6.9583,"lat":50.9413,"type":"break"},{"lon":6.9,"lat":50.95},{"lon":6.7735,"lat":51.2277}],"costing":"auto"}"""
        assertEquals(listOf(dom, LngLat(6.9, 50.95), duesseldorf), requestPoints(route))
        val line = encodePolyline(listOf(dom, LngLat(6.95, 50.94), duesseldorf), 6).replace("\\", "\\\\")
        assertEquals(listOf(dom, LngLat(6.95, 50.94), duesseldorf), requestPoints("""{"encoded_polyline":"$line","shape_match":"edge_walk"}"""))
        // a line: all of its points (it may leave a region between its ends)
        assertEquals(listOf(dom, LngLat(6.9, 51.0), duesseldorf), requestPoints("""{"shape":[{"lon":6.9583,"lat":50.9413},{"lon":6.9,"lat":51.0},{"lon":6.7735,"lat":51.2277}]}"""))
        assertEquals(emptyList<OfflineRegion>(), regionsFor(listOf(koeln), requestPoints("""{"shape":[{"lon":6.9583,"lat":50.9413},{"lon":6.7735,"lat":51.2277},{"lon":6.94,"lat":50.936}]}""")))
        assertEquals(emptyList<LngLat>(), requestPoints("""{"costing":"auto"}"""))
        assertEquals(emptyList<LngLat>(), requestPoints("nonsense"))
    }

    // ---- the router's connection: the server, or the phone ----

    /** A route's line as Valhalla sends it (escaped for JSON). */
    private val line = encodePolyline(listOf(LngLat(6.9583, 50.9413), LngLat(6.94, 50.936)), 6).replace("\\", "\\\\")
    /** A route as the server's router sends it: its line, its turns and its length. */
    private val serverRoute
        get() = """{"trip":{"legs":[{"shape":"$line","maneuvers":[{"type":1,"instruction":"Go.","length":0.1,"time":10,"begin_shape_index":0,"end_shape_index":1}]}],"summary":{"length":0.1,"time":10}}}"""

    private val serverSummary
        get() = """{"trip":{"legs":[{"shape":"$line"}],"summary":{"length":0.1,"time":10}}}"""
    private val request = """{"locations":[{"lon":6.9583,"lat":50.9413},{"lon":6.94,"lat":50.936}],"costing":"auto"}"""
    private val farRequest = """{"locations":[{"lon":6.9583,"lat":50.9413},{"lon":13.4,"lat":52.52}],"costing":"auto"}"""
    private val http = FakeHttp()
    private var offlineFirst = false
    private var installed = listOf(koeln)
    private var tiles: File? = File("koeln.routing.tar")
    private val asked = ArrayList<String>()
    private val routing = RoutingHttp(
        http,
        regions = { installed },
        tilesOf = { tiles },
        engine = { file, path, _ ->
            asked += "${file.name} $path"
            HttpResponse(200, "from the phone")
        },
        offlineFirst = { offlineFirst },
        nowMs = { now },
        serverOf = { serverUrl },
    )
    private var now = 1_000_000L
    private var serverUrl = "http://one"

    @Test
    fun `a bike estimate stays small when the trip has a region or a recently driven area`() {
        val points = listOf(dom, duesseldorf)
        assertTrue(routing.onlineWithoutFallback(points))
        installed = listOf(nrw)
        assertFalse(routing.onlineWithoutFallback(points))
        installed = listOf(nrw.copy(cells = cellsAlong(points)))
        assertFalse(routing.onlineWithoutFallback(points))
        installed = emptyList()
        offlineFirst = true
        assertFalse(routing.onlineWithoutFallback(points))
        assertTrue(asked.isEmpty() && http.requests.isEmpty())
    }

    @Test
    fun `with a connection the server answers`() = runTest {
        http.on("/api/route/route") { ok("""$serverRoute""") }
        val response = routing.postJson("/api/route/route", request)
        assertEquals("""$serverRoute""", response.body)
        assertEquals(dom, (response as ValidatedRouteResponse).decoded.trip!!.legs.single().points.first())
        assertEquals(emptyList<String>(), asked)
        assertFalse(routing.postJson("/api/route/route", request).local)
        // "no route" is an answer too: not one to ask the phone about
        http.on("/api/route/route") { HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""") }
        assertEquals(400, routing.postJson("/api/route/route", request).status)
        assertEquals(emptyList<String>(), asked)
    }

    @Test
    fun `a gateway without its router, a login page and a server that takes too long are no answer`() = runTest {
        // Caddy is there, Valhalla is not
        http.on("/api/route/route") { HttpResponse(502, "") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        // … and says who answered: a route without live traffic is told as one
        assertTrue(routing.postJson("/api/route/route", request).local)
        // … and for the next minute the phone is asked first
        http.on("/api/route/route") { ok("""$serverRoute""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        assertEquals(1, http.to("/api/route/route").size)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        assertEquals("""$serverRoute""", routing.postJson("/api/route/route", request).body)

        // a Wi-Fi that answers everything with its login page
        http.on("/api/route/route") { ok("<html>Please log in</html>") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // … or a box in between with JSON of its own: no route in it, and no router's "no"
        http.on("/api/route/route") { ok("{}") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on("/api/route/route") { HttpResponse(403, """{"message":"blocked"}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // … or a "route" that is none, or one without its line
        http.on("/api/route/route") { ok("""{"trip":null}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on("/api/route/route") { ok("""{"trip":{}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // two legs of one point each: one point once put together (the second leg's first is
        // the first's end)
        val point = encodePolyline(listOf(LngLat(6.9583, 50.9413)), 6).replace("\\", "\\\\")
        http.on("/api/route/route") { ok("""{"trip":{"legs":[{"shape":"$point"},{"shape":"$point"}]}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // a route to where one stands (a length of 0, with its turns): the server's word
        val here = """{"trip":{"legs":[{"shape":"$line","maneuvers":[{"type":1,"instruction":"Go.","length":0.0,"time":0,"begin_shape_index":0,"end_shape_index":1}]}],"summary":{"length":0.0,"time":0}}}"""
        http.on("/api/route/route") { ok(here) }
        assertEquals(here, routing.postJson("/api/route/route", request).body)
        // a line and nothing else (no length, no turns): nothing to navigate
        http.on("/api/route/route") { ok("""{"trip":{"legs":[{"shape":"$line"}]}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        // … nor a line with an empty summary and a turn of nothing (all filled in by defaults)
        http.on("/api/route/route") { ok("""{"trip":{"legs":[{"shape":"$line","maneuvers":[{}]}],"summary":{}}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // a line, and a part the app can't read
        http.on("/api/route/route") { ok("""{"trip":{"legs":[{"shape":"$line","maneuvers":"none"}]}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on("/api/route/route") { ok("""{"trip":{"legs":[{"shape":"_"}]}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on("/api/route/route") { ok("""{"trip":{"legs":[{"shape":""}]}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // an error without a router's code
        http.on("/api/route/route") { HttpResponse(400, """{"error_code":null,"error":"bad gateway"}""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // the time of a stretch: a trip with its time
        http.on("/api/route/trace_route") { ok("""{"trip":{"summary":{}}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/trace_route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // … not one whose time is somewhere else in it, nor edges that are not the answer's
        http.on("/api/route/trace_route") { ok("""{"trip":{"summary":{}},"meta":{"time":400}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/trace_route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on("/api/route/trace_attributes") { ok("""{"meta":{"edges":[]}}""") }
        assertEquals("from the phone", routing.postJson("/api/route/trace_attributes", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on("/api/route/trace_route") { ok("""{"trip":{"summary":{"time":400.5}}}""") }
        assertEquals("""{"trip":{"summary":{"time":400.5}}}""", routing.postJson("/api/route/trace_route", request).body)
        // the edges of a route are a router's answer too
        http.on("/api/route/trace_attributes") { ok("""{"edges":[]}""") }
        assertEquals("""{"edges":[]}""", routing.postJson("/api/route/trace_attributes", request).body)

        // a dead zone: connected by name, no answer in time
        http.on("/api/route/route") {
            delay(RoutingHttp.PATIENCE_MS + 1)
            ok("""$serverRoute""")
        }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        // without a region for the trip the server gets all the time it needs, and its errors are its own
        assertEquals("""$serverRoute""", routing.postJson("/api/route/route", farRequest).body)
        http.on("/api/route/route") { HttpResponse(502, "") }
        assertEquals(502, routing.postJson("/api/route/route", farRequest).status)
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
    fun `a way the small region has no roads for is asked of the larger one around it`() = runTest {
        // both contain the trip; near the city region's edge the way needs roads beyond it
        val seen = ArrayList<String>()
        val both = RoutingHttp(
            http,
            regions = { listOf(nrw, koeln) },
            tilesOf = { File("${it.id}.routing.tar") },
            engine = { file, _, _ ->
                seen += file.name
                if (file.name.startsWith("koeln")) HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""")
                else HttpResponse(200, """{"trip":"through the state"}""")
            },
            offlineFirst = { true },
        )
        val answer = both.postJson("/api/route/route", request)
        assertEquals("""{"trip":"through the state"}""", answer.body)
        assertTrue(answer.local)
        assertEquals(listOf("koeln.routing.tar", "nordrhein-westfalen.routing.tar"), seen)

        // no region has a way: the first one's "no" is the answer
        val none = RoutingHttp(
            http,
            regions = { listOf(nrw, koeln) },
            tilesOf = { File("${it.id}.routing.tar") },
            engine = { file, _, _ -> HttpResponse(400, """{"error_code":442,"error":"none in ${file.name}"}""") },
            offlineFirst = { true },
        )
        val no = none.postJson("/api/route/route", request)
        assertEquals(400, no.status)
        assertTrue(no.body.contains("none in koeln.routing.tar"))
    }

    @Test
    fun `what the phone has no way for is asked of the server again, also right after it gave no answer`() = runTest {
        var phoneHasAWay = true
        val routing = RoutingHttp(
            http,
            regions = { listOf(koeln) },
            tilesOf = { File("koeln.routing.tar") },
            engine = { _, _, _ ->
                if (phoneHasAWay) HttpResponse(200, """{"trip":{"on":"the phone"}}""")
                else HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""")
            },
            offlineFirst = { false },
            nowMs = { now },
        )
        // the server gives no answer: the phone's, and the phone first for a minute
        http.on("/api/route/route") { HttpResponse(502, "") }
        assertTrue(routing.postJson("/api/route/route", request).local)
        // it is back, and the phone has no way for the next trip: the server's route
        http.on("/api/route/route") { ok("""$serverRoute""") }
        phoneHasAWay = false
        val answer = routing.postJson("/api/route/route", request)
        assertEquals("""$serverRoute""", answer.body)
        assertFalse(answer.local)
        // … and it is asked first again from then on
        phoneHasAWay = true
        assertFalse(routing.postJson("/api/route/route", request).local)
        // neither has one: the phone's "no path" is the answer
        http.on("/api/route/route") { HttpResponse(502, "") }
        phoneHasAWay = false
        assertEquals(442, Regex("\"error_code\":(\\d+)").find(routing.postJson("/api/route/route", request).body)?.groupValues?.get(1)?.toInt())
        val again = routing.postJson("/api/route/route", request)
        assertEquals(400, again.status)
        assertTrue(again.local)
    }

    @Test
    fun `another server set is asked at once, whatever the one before did`() = runTest {
        http.on("/api/route/route") { throw ApiException("no connection") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        assertTrue(routing.prefersPhone())
        // the server that is set now answers: asked before the phone, not a minute later
        serverUrl = "https://maps.example.org"
        assertFalse(routing.prefersPhone())
        http.on("/api/route/route") { ok(serverRoute) }
        assertEquals(serverRoute, routing.postJson("/api/route/route", request).body)
        assertEquals(listOf("koeln.routing.tar /api/route/route"), asked)
    }

    @Test
    fun `a failed lookup of a route's roads leaves routing with the server`() = runTest {
        http.on("/api/route/route") { ok("""$serverRoute""") }
        http.on("/api/route/trace_attributes") { HttpResponse(502, "") }
        // the road names: from the phone, the server's answer being no answer
        assertTrue(routing.postJson("/api/route/trace_attributes", request).local)
        assertTrue(routing.prefersPhone())
        // the next route: the server's, its router being fine
        assertFalse(routing.postJson("/api/route/route", request).local)
        assertEquals(1, http.to("/api/route/route").size)
        now += RoutingHttp.SERVER_DOWN_MS
        assertFalse(routing.prefersPhone())
    }

    @Test
    fun `a covered estimate needs a line and real metrics while a route to drive also needs turns`() = runTest {
        val path = "/api/route/route"
        val estimate = request.dropLast(1) + ""","directions_type":"none"}"""
        http.on(path) { ok(serverSummary) }
        val response = routing.postJson(path, estimate) as ValidatedRouteResponse
        assertEquals(10.0, response.decoded.trip!!.summary.time, 0.0)
        assertTrue(routing.postJsonToServer(path, estimate) is ValidatedRouteResponse)
        assertTrue(asked.isEmpty())
        assertTrue(routing.postJson(path, request).local)

        for (invalid in listOf(
            serverSummary.replace(line, "??"),
            serverSummary.replace("0.1", "\"0.1\""),
            serverSummary.replace("\"time\":10", "\"time\":-1"),
            serverSummary.replace("\"time\":10", "\"time\":null"),
        )) {
            now += RoutingHttp.SERVER_DOWN_MS + 1
            http.on(path) { ok(invalid) }
            assertTrue(routing.postJson(path, estimate).local)
        }
    }

    @Test
    fun `a late failure on one mode tab cannot take the next drive offline after another tab got an answer`() = runTest {
        val points = listOf(dom, LngLat(6.94, 50.936))
        val connection = RoutingHttp(
            http, regions = { listOf(koeln) }, tilesOf = { tiles },
            engine = { _, path, _ ->
                asked += path
                ok(if (path.endsWith("/route")) serverRoute else """{"edges":[]}""")
            },
            offlineFirst = { false },
        )
        val router = Router(connection, { "en" }) { "" }
        val answered = CompletableDeferred<Unit>()
        val path = "/api/route/route"
        http.on(path) {
            if (http.to(path).size == 1) {
                answered.await()
                HttpResponse(503, "")
            } else ok(serverRoute)
        }
        http.on("/api/route/trace_attributes") { ok("""{"edges":[]}""") }
        val times = router.modeDurations(points, RouteOptions(), skip = TravelMode.WALK) { _, _ ->
            answered.complete(Unit)
        }
        assertEquals(mapOf(TravelMode.CAR to ModeTime(10.0), TravelMode.BIKE to ModeTime(10.0)), times)
        assertEquals(listOf(path), asked)
        assertFalse(router.routes(points, TravelMode.CAR, RouteOptions()).single().onPhone)
    }

    @Test
    fun `mode estimates can come from an offline region without spoken instructions`() = runTest {
        val engine = RoutingHttp(
            http, regions = { listOf(koeln) }, tilesOf = { tiles },
            engine = { _, _, body ->
                assertTrue("\"directions_type\":\"none\"" in body)
                ok(serverSummary)
            },
            offlineFirst = { true },
        )
        val router = Router(engine, { "en" }) { "" }
        val times = router.modeDurations(listOf(dom, LngLat(6.94, 50.936)), RouteOptions(), skip = TravelMode.CAR)
        assertEquals(mapOf(TravelMode.WALK to ModeTime(10.0), TravelMode.BIKE to ModeTime(10.0)), times)
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `a covered comparison keeps validation and the deadline without failing over or marking the server down`() = runTest {
        val path = "/api/route/route"
        for (slow in listOf(false, true)) {
            http.on(path) {
                if (slow) delay(RoutingHttp.PATIENCE_MS + 1)
                ok(if (slow) serverRoute else """{"trip":{}}""")
            }
            try {
                routing.postJsonToServer(path, request)
                fail("expected the comparison to be unavailable")
            } catch (_: ApiException) {
                assertEquals(if (slow) RoutingHttp.PATIENCE_MS else 0L, testScheduler.currentTime)
            }
            http.on(path) { ok(serverRoute) }
            assertTrue(routing.postJson(path, request) is ValidatedRouteResponse)
            assertTrue(asked.isEmpty())
        }
    }

    @Test
    fun `a long search waiting for its turn at the gateway keeps the server's answer and says nothing of the server`() = runTest {
        val path = "/api/route/route"
        val turn = 20_000L
        http.on(path) {
            if (it.background) delay(turn)
            ok(serverRoute)
        }
        // a tab's time, and an extra alternative: when their turn comes, never the phone's
        val late = async(BackgroundSearch.LONG) { listOf(routing.postJson(path, request), routing.postJsonToServer(path, request)) }
        delay(RoutingHttp.PATIENCE_MS + 1)
        // meanwhile the next route is still the server's, with live traffic
        assertFalse(routing.postJson(path, request).local)
        assertTrue(late.await().none { it.local })
        assertTrue(asked.isEmpty())
        assertEquals(2 * turn, testScheduler.currentTime)
    }

    @Test
    fun `in a dead zone a long search goes to the phone as soon as the route finds the server gone`() = runTest {
        val path = "/api/route/route"
        http.on(path) { awaitCancellation() }
        val tab = async(BackgroundSearch.LONG) { routing.postJson(path, request) }
        assertTrue(routing.postJson(path, request).local)
        // (a server that never answers: without the look at the route's failure this waits forever)
        assertTrue(tab.await().local)
    }

    @Test
    fun `a long search keeps its place at a slow server when the phone has no way for it`() = runTest {
        val path = "/api/route/route"
        // for the route, and then for the tab's time
        val phoneAskedTwice = CompletableDeferred<Unit>()
        var phoneAsks = 0
        val routing = RoutingHttp(
            http,
            regions = { listOf(koeln) },
            tilesOf = { File("koeln.routing.tar") },
            engine = { _, _, _ ->
                if (++phoneAsks == 2) phoneAskedTwice.complete(Unit)
                HttpResponse(400, """{"error_code":442,"error":"No path could be found for input"}""")
            },
            offlineFirst = { false },
            nowMs = { now },
        )
        var asks = 0
        http.on(path) {
            if (!it.background) awaitCancellation()
            asks++
            phoneAskedTwice.await()
            ok(serverRoute)
        }
        val tab = async(BackgroundSearch.LONG) { routing.postJson(path, request) }
        // the route somebody waits for takes too long: the server counts as down now
        assertFalse(routing.postJson(path, request).ok)
        assertFalse(tab.await().local)
        assertEquals(1, asks)
    }

    @Test
    fun `a failed motorway speed match cannot mix graphs or queue a comparison on the phone`() = runTest {
        val end = LngLat(6.94, 50.936)
        val km = distanceM(dom, end) / 1000
        val options = RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0))
        val router = Router(routing, { "en" }) { "" }
        http.on("/api/route/route") { ok(serverRoute.replace("\"summary\":{", "\"summary\":{\"has_highway\":true,")) }
        val path = "/api/route/trace_attributes"
        for (retry in listOf(false, true)) {
            var attempts = 0
            http.on(path) {
                val body = it.body.orEmpty()
                if ("edge.road_class" !in body || "date_time" in body) return@on ok("""{"edges":[{"length":$km}]}""")
                attempts++
                if (retry && "walk_or_snap" in body) HttpResponse(400, """{"error_code":443}""")
                else HttpResponse(503, "")
            }
            val route = router.routes(listOf(dom, end), TravelMode.CAR, options).single()
            assertEquals(if (retry) 2 else 1, attempts)
            assertFalse(route.speedIncomplete)
            assertNull(route.baselineTimeS)
            // A failed comparison must not make the next real match skip the server.
            assertFalse(routing.postJson(path, """{"encoded_polyline":"$line"}""").local)
            assertTrue(asked.isEmpty())
        }
    }

    private fun laneTrace(intersection: String, code: String = "Ok") =
        """{"code":"$code","matchings":[{"legs":[{"steps":[{"intersections":[$intersection]}]}]}]}"""

    @Test
    fun `a covered route keeps the server's lanes and can still ask it for a live time`() = runTest {
        val path = "/api/route/trace_route"
        val router = Router(routing, { "en" }) { "" }
        val route = routeFixture("route/koeln-car.json")
        val lanes = fixture("trace/koeln-car-lanes.json")
        http.on(path) { ok(lanes) }
        assertEquals(setOf(3, 4, 5, 7), router.lanes(route).keys)

        // A matched road without lane guidance is also an answer.
        http.on(path) { ok(laneTrace("""{"location":[6.94,50.936]}""")) }
        assertTrue(router.lanes(route).isEmpty())
        now += 20_000
        http.on(path) { ok(serverRoute) }
        assertEquals(10.0, router.liveTimeS(route.shape, TravelMode.CAR, RouteOptions()))
        assertEquals(3, http.to(path).size)
        assertTrue(asked.isEmpty())

        // The very same match must be rejected for the time request.
        val timeRequest = http.to(path).last().body!!
        http.on(path) { ok(lanes) }
        assertTrue(runCatching { routing.postJsonToServer(path, timeRequest) }.exceptionOrNull() is ApiException)
    }

    @Test
    fun `a lane trace with no matching road tries the phone without delaying live times`() = runTest {
        val path = "/api/route/trace_route"
        val route = routeFixture("route/koeln-car.json")
        val lanes = fixture("trace/koeln-car-lanes.json")
        val connection = RoutingHttp(
            http, regions = { listOf(koeln) }, tilesOf = { tiles },
            engine = { _, _, _ -> ok(lanes) }, offlineFirst = { false }, nowMs = { now },
        )
        val router = Router(connection, { "en" }) { "" }
        val noSegment = """{"code":"NoSegment","message":"One of the supplied input coordinates could not snap to street segment."}"""
        http.on(path) { HttpResponse(400, noSegment) }
        assertEquals(setOf(3, 4, 5, 7), router.lanes(route).keys)
        http.on(path) { ok(serverRoute) }
        assertEquals(10.0, router.liveTimeS(route.shape, TravelMode.CAR, RouteOptions()))
        assertEquals(2, http.to(path).size)

        // A server failure still pauses both kinds of trace, even with the same body.
        http.on(path) { HttpResponse(503, noSegment) }
        assertEquals(setOf(3, 4, 5, 7), router.lanes(route).keys)
        http.on(path) { ok(serverRoute) }
        assertNull(router.liveTimeS(route.shape, TravelMode.CAR, RouteOptions()))
        assertEquals(3, http.to(path).size)
        now += RoutingHttp.SERVER_DOWN_MS
        assertEquals(10.0, router.liveTimeS(route.shape, TravelMode.CAR, RouteOptions()))
    }

    @Test
    fun `unusable lane replies and offline mode still get lanes from the phone`() = runTest {
        val path = "/api/route/trace_route"
        val route = routeFixture("route/koeln-car.json")
        val lanes = fixture("trace/koeln-car-lanes.json")
        val connection = RoutingHttp(
            http, regions = { listOf(koeln) }, tilesOf = { tiles },
            engine = { _, _, _ -> ok(lanes) }, offlineFirst = { offlineFirst }, nowMs = { now },
        )
        val router = Router(connection, { "en" }) { "" }
        val bad = listOf(
            ok(serverRoute), // a time is no substitute for the requested OSRM trace
            ok("""{"code":"Ok","matchings":[{}]}"""),
            ok(laneTrace("""{"location":[6.94,50.936]}""", code = "NoMatch")),
            ok(laneTrace("""{"location":["6.94",50.936]}""")),
            ok(laneTrace("""{"location":[6.94,50.936],"lanes":[{"valid":"false","indications":[]}]}""")),
            HttpResponse(503, "{}"),
        )
        for (answer in bad) {
            http.on(path) { answer }
            assertEquals(answer.body, setOf(3, 4, 5, 7), router.lanes(route).keys)
            now += RoutingHttp.SERVER_DOWN_MS + 1
        }
        offlineFirst = true
        assertEquals(setOf(3, 4, 5, 7), router.lanes(route).keys)
        assertEquals(bad.size, http.to(path).size)
    }

    @Test
    fun `a malformed step loses its own lanes and no others, with a region or without`() = runTest {
        val path = "/api/route/trace_route"
        val route = routeFixture("route/koeln-car.json")
        val lanes = fixture("trace/koeln-car-lanes.json")
        fun broken(part: Regex, by: String): String {
            assertEquals(1, part.findAll(lanes).count())
            return part.replace(lanes, by)
        }
        val fourth = Regex(""""location": \[6.935082, 50.950439]""")
        val malformed = listOf(
            broken(fourth, """"location": ["6.935082", 50.950439]"""),
            broken(fourth, """"location": [6.935082]"""),
            // the turn's other two lanes must not show without the malformed one
            broken(Regex("""(Innere Kanalstra[^\[]*\[\s*\{\s*"lanes": \[[^]]*][^}]*"valid": )true"""), "$1\"true\""),
        )
        val all = setOf(3, 4, 5, 7)
        val without = Router(http, { "en" }) { "" }
        http.on(path) { ok(lanes) }
        assertEquals(all, without.lanes(route).keys)
        for (router in listOf(without, Router(routing, { "en" }) { "" })) {
            for (answer in malformed) {
                http.on(path) { ok(answer) }
                assertEquals(all - 4, router.lanes(route).keys)
            }
            // a step without intersections says nothing of the others
            http.on(path) { ok(broken(Regex(""""steps": \["""), """"steps": [{}, {"intersections": []},""")) }
            assertEquals(all, router.lanes(route).keys)
        }
        assertTrue(asked.isEmpty())
    }

    @Test
    fun `a live ETA that only the server can give never queues behind offline routing`() = runTest {
        val path = "/api/route/trace_route"
        val shape = listOf(dom, LngLat(6.94, 50.936))
        val router = Router(routing, { "en" }) { "" }
        http.on(path) { HttpResponse(503, "") }
        assertNull(router.liveTimeS(shape, TravelMode.CAR, RouteOptions()))
        http.on(path) { ok(serverRoute) }
        assertEquals(10.0, router.liveTimeS(shape, TravelMode.CAR, RouteOptions()))
        assertTrue(asked.isEmpty())
    }

    @Test
    fun `the phone computes an offline route once and still supplies road labels without a traffic comparison`() = runTest {
        val engine = RoutingHttp(
            http,
            regions = { listOf(koeln) },
            tilesOf = { tiles },
            engine = { _, path, _ ->
                asked += path
                ok(if (path.endsWith("/route")) serverRoute else """{"edges":[{"names":["B 55"],"length":0.1}]}""")
            },
            offlineFirst = { true },
        )
        val route = Router(engine, { "en" }) { "" }
            .routes(listOf(dom, LngLat(6.94, 50.936)), TravelMode.CAR, RouteOptions()).single()
        assertTrue(route.onPhone)
        assertNull(route.baselineTimeS)
        assertEquals(listOf("B55"), route.via)
        assertEquals(listOf("/api/route/route", "/api/route/trace_attributes"), asked)
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `in offline mode the phone is asked first, the server for what it can't answer`() = runTest {
        offlineFirst = true
        http.on("/api/route/route") { ok("""$serverRoute""") }
        assertEquals("from the phone", routing.postJson("/api/route/route", request).body)
        assertEquals(0, http.to("/api/route/route").size)
        assertEquals("""$serverRoute""", routing.postJson("/api/route/route", farRequest).body)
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

    /** The phone's router, which writes down the bodies it was asked with and answers as `answer` says. */
    private fun phoneWith(avoid: List<ExcludedSpot>, answer: (String) -> HttpResponse): Pair<RoutingHttp, List<String>> {
        val bodies = ArrayList<String>()
        val routing = RoutingHttp(
            http,
            regions = { listOf(koeln) },
            tilesOf = { File("koeln.routing.tar") },
            engine = { _, _, body ->
                bodies += body
                answer(body)
            },
            offlineFirst = { true },
            avoid = { from ->
                // asked from where the route starts
                assertEquals(dom, from)
                avoid.map { listOf(it) }
            },
        )
        return routing to bodies
    }

    private fun excluded(body: String): List<LngLat> =
        (kotlinx.serialization.json.Json.parseToJsonElement(body).let { it as kotlinx.serialization.json.JsonObject }["exclude_locations"] as? kotlinx.serialization.json.JsonArray)
            .orEmpty().map { e ->
                val o = e as kotlinx.serialization.json.JsonObject
                LngLat(o["lon"].toString().toDouble(), o["lat"].toString().toDouble())
            }

    private val closed = listOf(ExcludedSpot(6.95, 50.94), ExcludedSpot(6.951, 50.941))

    @Test
    fun `the phone's router avoids the closures known of, beside a request's own spots`() = runTest {
        val (routing, bodies) = phoneWith(closed) { HttpResponse(200, "round") }
        val own = """{"locations":[{"lon":6.9583,"lat":50.9413},{"lon":6.94,"lat":50.936}],"costing":"auto","exclude_locations":[{"lon":6.9,"lat":50.9}]}"""
        assertEquals("round", routing.postJson("/api/route/route", own).body)
        assertEquals(listOf(LngLat(6.9, 50.9), LngLat(6.95, 50.94), LngLat(6.951, 50.941)), excluded(bodies.single()))
    }

    @Test
    fun `the phone keeps the other closure and the request's own exclusions on the way through`() = runTest {
        val own = LngLat(6.9, 50.9)
        val blocked = LngLat(6.95, 50.9389)
        val other = LngLat(6.951, 50.9392)
        // These two are nearer the stops, but the way through takes neither.
        val nearby = listOf(LngLat(6.958, 50.943), LngLat(6.94, 50.937))
        val (routing, bodies) = phoneWith((nearby + blocked + other).map { ExcludedSpot(it.lon, it.lat) }) { body ->
            val spots = excluded(body)
            when {
                blocked in spots -> HttpResponse(400, """{"error_code":442}""")
                other in spots -> ok("detour")
                else -> ok(serverRoute)
            }
        }
        val body = request.dropLast(1) + ""","exclude_locations":[{"lon":6.9,"lat":50.9}]}"""
        val response = routing.postJson("/api/route/route", body)
        assertTrue(response.retriedWithoutClosures)
        assertEquals("detour", response.body)
        assertEquals(listOf(own) + nearby + other, excluded(bodies.last()))
        assertEquals(4, bodies.size)
    }

    @Test
    fun `the phone bounds retries even when there is no way round any closure`() = runTest {
        val reports = List(40) { ExcludedSpot(6.95 + it * 0.00001, 50.9389) }
        for (reachable in listOf(false, true)) {
            val (routing, bodies) = phoneWith(reports) { body ->
                if (reachable && "exclude_locations" !in body) ok(serverRoute) else HttpResponse(400, """{"error_code":442}""")
            }
            val response = routing.postJson("/api/route/route", request)
            assertEquals(reachable, response.ok)
            assertTrue(response.local)
            assertEquals(if (reachable) 4 else 2, bodies.size)
        }
    }

    @Test
    fun `closures for cars are no matter for bikes, walkers and traces`() = runTest {
        val (routing, bodies) = phoneWith(closed) { HttpResponse(200, "ok") }
        routing.postJson("/api/route/route", request.replace("\"auto\"", "\"bicycle\""))
        routing.postJson("/api/route/route", request.replace("\"auto\"", "\"pedestrian\""))
        routing.postJson("/api/route/trace_route", """{"shape":[{"lon":6.9583,"lat":50.9413},{"lon":6.94,"lat":50.936}],"costing":"auto"}""")
        assertEquals(3, bodies.size)
        assertTrue(bodies.none { "exclude_locations" in it })
        // a truck and a motorcycle: as a car
        routing.postJson("/api/route/route", request.replace("\"auto\"", "\"truck\""))
        routing.postJson("/api/route/route", request.replace("\"auto\"", "\"motorcycle\""))
        assertEquals(2, bodies.drop(3).count { "exclude_locations" in it })
    }
}
