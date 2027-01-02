package org.openwebmap.app.core.offline

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.api.ExcludedSpot
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.PlannedTime
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.api.VResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.api.speedLimitAt
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.routeFixture
import java.io.File

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class RouteLabelsTest {
    private val route = "/api/route/route"
    private val trace = "/api/route/trace_attributes"
    private val city = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), built = "1")
    private val state = OfflineRegion("nrw", "NRW", listOf(5.8, 50.3, 9.5, 52.6), built = "2")
    private val points = listOf(LngLat(6.9183, 50.9512), LngLat(6.9805, 50.9423))
    private val directions = ok(fixture("route/koeln-car.json"))
    private val names = ok(fixture("trace/koeln-car-names.json"))
    private val snapFailed = HttpResponse(400, fixture("route/error-443.json"))
    private val fresh = ok("""{"edges":[{"names":["B 8"],"length":7.736}]}""")
    private val http = FakeHttp()
    private var installed = listOf(city)
    private var offline = false
    private var closures = emptyList<ExcludedSpot>()
    private var now = 1_000_000L
    private val phone = ArrayList<String>()
    private var engine = RouteEngine { _, path, _ -> if (path == route) directions else names }
    private val routing = RoutingHttp(
        http, regions = { installed }, tilesOf = { File(it.files) },
        engine = { file, path, body ->
            val retry = if ("map_snap" in body) " snap" else ""
            phone += "${file.name} ${path.substringAfterLast('/')}$retry"
            engine.answer(file, path, body)
        },
        offlineFirst = { offline }, nowMs = { now }, serverOf = { http.serverUrl }, avoid = { listOf(closures) },
    )
    private val router = Router(routing, { "en" }) { "" }

    @Test
    fun `a bike preview checks the graph that routed, never the network or an overlapping download`() = runTest {
        installed = listOf(city, state)
        offline = true
        val checked = mutableListOf<String>()
        engine = RouteEngine { file, path, body ->
            when {
                path == route && file.name == city.files -> HttpResponse(400, fixture("route/error-442.json"))
                path == route -> ok(fixture("route/koeln-bike.json"))
                "edge.sac_scale" in body -> {
                    checked += file.name
                    ok("""{"edges":[{"length":1.0,"sac_scale":1},{"length":0.012,"sac_scale":5}]}""")
                }
                else -> names
            }
        }
        val ride = router.routes(points, TravelMode.BIKE, RouteOptions()).first()
        assertEquals(5, router.roadBreakdown(ride)?.hardestSac)
        val numbers = listOf(ride.shape.first(), ride.shape[ride.shape.size / 2], ride.shape.last())
        val numbered = router.junctionRoute(numbers, TravelMode.BIKE, RouteOptions())
        assertEquals(5, router.roadBreakdown(numbered)?.hardestSac)
        installed = listOf(city)
        assertNull(router.roadBreakdown(ride))
        assertNull(router.roadBreakdown(numbered))
        assertEquals(listOf(state.files, state.files), checked)
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `one deadline for the car preview and no new wait for limits after the fallback times out`() = runTest {
        http.on(route) { awaitCancellation() }
        http.on(trace) { awaitCancellation() }
        engine = RouteEngine { _, path, body ->
            when {
                path == route -> directions
                "edge.speed_limit" in body -> ok(fixture("trace/koeln-car-speed-limits.json"))
                else -> names
            }
        }
        // Move only the server clock. runTest would otherwise skip the second timeout
        // while the actual engine thread is still reading the local names.
        val clock = TestCoroutineScheduler()
        val preview = CoroutineScope(coroutineContext.job + UnconfinedTestDispatcher(clock))
        lateinit var ready: Route
        val loading = preview.async {
            router.routes(points, TravelMode.CAR, RouteOptions(), previewScope = preview) {
                assertEquals(RoutingHttp.PATIENCE_MS, clock.currentTime)
                ready = it.single()
                assertEquals(listOf("Innere Kanalstraße", "K4"), ready.via)
            }
        }
        clock.advanceTimeBy(RoutingHttp.PATIENCE_MS)
        clock.runCurrent()
        val result = loading.await()
        assertTrue(router.moreAlternatives(result, points, RouteOptions(), withinMs = 4_000).isEmpty())
        val final = result.single()
        assertEquals(RoutingHttp.PATIENCE_MS, clock.currentTime)
        assertEquals(listOf("koeln.1 route", "koeln.1 trace_attributes"), phone)
        assertTrue(final.onPhone)
        assertNull(final.baselineTimeS)
        assertSame(ready.shape, final.shape)
        assertSame(ready.maneuvers, final.maneuvers)
        assertEquals(listOf("B55a", "L100"), final.via)
        // The driver looks at the preview until 12 s from the original route request.
        clock.advanceTimeBy(7_000)
        val tap = testScheduler.currentTime
        assertEquals(50, speedLimitAt(router.speedLimits(final), 500.0).kph)
        assertEquals(tap, testScheduler.currentTime)
        assertEquals(final, router.routes(points, TravelMode.CAR, RouteOptions(), previewScope = backgroundScope).single())
        assertEquals(1, http.to(trace).size)
        assertEquals(2, http.to(route).size) // first route and its concurrent comparison only
    }

    @Test
    fun `starting during the fallback cancels it and leaves the server available for speed limits`() = runTest {
        http.on(route) { HttpResponse(503, "") }
        val started = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        http.on(trace) {
            if ("edge.speed_limit" in it.body.orEmpty()) return@on ok("""{"edges":[{"length":7.736,"speed_limit":30}]}""")
            started.complete(Unit)
            try {
                awaitCancellation()
            } finally {
                cancelled.complete(Unit)
            }
        }
        val shown = CompletableDeferred<Route>()
        val preview = backgroundScope.launch {
            router.routes(points, TravelMode.CAR, RouteOptions(), previewScope = this) { shown.complete(it.single()) }
        }
        val local = shown.await()
        started.await()
        assertFalse(cancelled.isCompleted)
        preview.cancelAndJoin()
        assertTrue(cancelled.isCompleted)
        assertEquals(30, router.speedLimits(local).single().kph)
        assertEquals(2, http.to(trace).size)
    }

    @Test
    fun `only the graph that routed gets first try and the next online route gets fresh labels`() = runTest {
        installed = listOf(city, state)
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) {
            if ("edge.speed_limit" in it.body.orEmpty()) ok("""{"edges":[{"length":7.736,"speed_limit":50}]}""") else fresh
        }
        engine = RouteEngine { file, path, _ ->
            if (file.name == city.files) HttpResponse(400, fixture("route/error-442.json"))
            else if (path == route) directions else names
        }
        val local = router.routes(points, TravelMode.CAR, RouteOptions()).single()
        assertEquals(listOf("B55a", "L100"), local.via)
        assertEquals(listOf("koeln.1 route", "nrw.2 route", "nrw.2 trace_attributes"), phone)
        assertTrue(http.to(trace).isEmpty())
        // Same endpoint, different question. A route failure says nothing about speed limits.
        assertEquals(50, router.speedLimits(local).single().kph)

        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on(route) { directions }
        val online = router.routes(points, TravelMode.CAR, RouteOptions()).single()
        assertFalse(online.onPhone)
        assertEquals(listOf("B8"), online.via)
        assertEquals(2, http.to(trace).size)
        assertEquals(3, phone.size)
    }

    @Test
    fun `the way through a closure that can't be avoided has its road names from the phone too`() = runTest {
        closures = listOf(ExcludedSpot(6.95, 50.945))
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) { awaitCancellation() }
        engine = RouteEngine { _, path, body ->
            when {
                path != route -> names
                "exclude_locations" in body -> HttpResponse(400, fixture("route/error-442.json"))
                else -> directions
            }
        }
        val found = router.routes(points, TravelMode.CAR, RouteOptions()).single()
        assertTrue(found.passesClosure)
        assertEquals(listOf("B55a", "L100"), found.via)
        assertEquals(listOf("koeln.1 route", "koeln.1 route", "koeln.1 trace_attributes"), phone)
        assertTrue(http.to(trace).isEmpty())
    }

    @Test
    fun `the phone's router doesn't send an eco car round the motorways`() = runTest {
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) { HttpResponse(503, "") }
        val asked = ArrayList<String>()
        engine = RouteEngine { _, path, body -> if (path == route) directions.also { asked += body } else names }
        router.routes(points, TravelMode.CAR, RouteOptions(eco = true))
        fun car(body: String) = Json.parseToJsonElement(body).jsonObject.getValue("costing_options").jsonObject.getValue("auto").jsonObject
        assertEquals("100", car(asked.single()).getValue("top_speed").jsonPrimitive.content)
        assertEquals("0", car(asked.single()).getValue("speed_penalty_factor").jsonPrimitive.content)
        // to the server without it: long routes need the options its lower bounds were made for
        assertFalse("speed_penalty_factor" in http.to(route).first().json.toString())
    }

    @Test
    fun `an answer adjusted or asked for another way keeps the graph that found it`() = runTest {
        installed = listOf(city, state)
        val closed = routeFixture("route/koeln-car.json").shape.subList(10, 15).joinToString(",") { "[${it.lon},${it.lat}]" }
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) { HttpResponse(503, "") }
        http.on("/api/traffic/v1/events/along") {
            ok(
                """{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"LineString","coordinates":[$closed]},
                "properties":{"id":"w1","source":"autobahn","kind":"closure","title":"","active":false,"startsAt":"2026-06-09T10:00:00Z","blocking":true,"routable":true}}]}""",
            )
        }
        val planning = Router(routing, { "en" }, TrafficApi(http)) { "" }
        val ways = mapOf(
            "motorway speed" to RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0)),
            "outside the hours" to RouteOptions(),
            "truck's stops nearby" to RouteOptions(vehicle = Vehicle.TRUCK),
            "planned detour" to RouteOptions(avoidPlanned = true),
        )
        for ((way, options) in ways) {
            val named = ArrayList<String>()
            engine = RouteEngine { file, path, body ->
                val missing = file.name == city.files || (way == "outside the hours" && "date_time" in body) ||
                    (way == "truck's stops nearby" && "radius" !in body)
                when {
                    path == route && missing -> HttpResponse(400, fixture("route/error-442.json"))
                    path == route -> ok(directions.body.replaceFirst("\"has_highway\": false", "\"has_highway\": true"))
                    "edge.names" !in body -> ok("""{"edges":[{"length":7.736}]}""")
                    else -> {
                        named += file.name
                        // the smaller region covers the line too, but it isn't the graph of this route
                        if (file.name == city.files) ok("""{"edges":[{"names":["Wrong"],"length":7.736}]}""") else names
                    }
                }
            }
            val planned = PlannedTime(1_781_000_000_000).takeIf { options.avoidPlanned }
            val found = planning.routes(points, TravelMode.CAR, options, planned).single()
            assertTrue(way, found.onPhone)
            assertEquals(way, way == "outside the hours", found.timeRestricted)
            assertEquals(way, if (planned == null) null else 1, found.plannedAvoided)
            assertEquals(way, listOf("B55a", "L100"), found.via)
            assertEquals(way, listOf("nrw.2"), named)
        }
    }

    @Test
    fun `a missing or unusable match still asks the server without rerouting`() = runTest {
        http.on(route) { HttpResponse(502, "") }
        http.on(trace) { fresh }
        for (bad in listOf(
            "garbage", "{}", """{"edges":[]}""", """{"edges":[{"length":7.736}]}""",
            """{"edges":[{"names":[" "],"length":7.736}]}""", """{"edges":[{"names":["A 1"]}]}""",
            """{"edges":[{"names":["A 1"],"length":0.1}]}""",
        )) {
            engine = RouteEngine { _, path, _ -> if (path == route) directions else ok(bad) }
            val found = router.routes(points, TravelMode.CAR, RouteOptions(), previewScope = this).single()
            assertTrue(found.onPhone)
            assertEquals(bad, listOf("B8"), found.via)
            assertNull(found.baselineTimeS)
        }
        phone.clear()
        val updated = router.routes(points, TravelMode.CAR, RouteOptions()) { installed = listOf(city.copy(built = "new")) }
        assertEquals(listOf("B8"), updated.single().via)
        assertEquals(listOf("koeln.1 route"), phone)
    }

    @Test
    fun `a fully matched unnamed road need not wait for an unresponsive server on each preview`() = runTest {
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) { awaitCancellation() }
        engine = RouteEngine { _, path, _ ->
            if (path == route) directions else ok("""{"edges":[{"length":7.736}]}""")
        }
        repeat(2) { router.routes(points, TravelMode.CAR, RouteOptions()) }
        assertEquals(1, http.to(trace).size)
        assertEquals(RoutingHttp.PATIENCE_MS, testScheduler.currentTime)
        now += RoutingHttp.SERVER_DOWN_MS + 1
        http.on(trace) { fresh }
        assertEquals(listOf("B8"), router.routes(points, TravelMode.CAR, RouteOptions()).single().via)
    }

    @Test
    fun `snap retries use the same graph and a failed local retry can recover online`() = runTest {
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) {
            delay(3_000) // each answer is in time even when the pair takes longer than one deadline
            if ("map_snap" in it.body.orEmpty()) fresh else snapFailed
        }
        for (success in listOf(true, false)) {
            phone.clear()
            engine = RouteEngine { _, path, body ->
                if (path == route) directions else if (success && "map_snap" in body) names else snapFailed
            }
            val found = router.routes(points, TravelMode.CAR, RouteOptions()).single()
            assertEquals(listOf("koeln.1 route", "koeln.1 trace_attributes", "koeln.1 trace_attributes snap"), phone)
            assertEquals(if (success) listOf("B55a", "L100") else listOf("B8"), found.via)
            assertEquals(if (success) 0 else 2, http.to(trace).size)
        }
    }

    @Test
    fun `a slow phone keeps its labels and a stalled recovery keeps the maneuver names`() = runTest {
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) { awaitCancellation() }
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        engine = RouteEngine { _, path, _ ->
            if (path == route) return@RouteEngine directions
            started.complete(Unit)
            runBlocking { release.await() }
            names
        }
        val pending = async { router.routes(points, TravelMode.CAR, RouteOptions()) }
        try {
            started.await()
            advanceTimeBy(6_000)
        } finally {
            release.complete(Unit)
        }
        assertEquals(listOf("B55a", "L100"), pending.await().single().via)
        assertTrue(http.to(trace).isEmpty())

        engine = RouteEngine { _, path, _ -> if (path == route) directions else error("file gone") }
        val before = testScheduler.currentTime
        val fallback = router.routes(points, TravelMode.CAR, RouteOptions()).single()
        assertEquals(RoutingHttp.PATIENCE_MS, testScheduler.currentTime - before)
        assertEquals(1, http.to(trace).size)
        assertEquals(listOf("Innere Kanalstraße", "K4"), fallback.via)
    }

    @Test
    fun `offline each walking alternative can use a backing region without sending the shape`() = runTest {
        offline = true
        installed = listOf(city, state)
        val walks = fixture("route/koeln-walk-de.json")
        val answer = lenientJson.decodeFromString<VResponse>(walks)
        val trips = listOf(answer.trip!!) + answer.alternates!!.map { it.trip!! }
        val labels = trips.mapIndexed { i, trip ->
            trip.legs.single().shape to ok("""{"edges":[{"names":["Way $i"],"length":${trip.summary.length}}]}""")
        }.toMap()
        engine = RouteEngine { file, path, body ->
            when {
                path == route -> ok(walks)
                file.name == city.files -> HttpResponse(400, "")
                else -> labels.getValue(Json.parseToJsonElement(body).jsonObject.getValue("encoded_polyline").jsonPrimitive.content)
            }
        }
        val preview = router.preview(listOf(LngLat(6.9583, 50.9413), LngLat(6.9745, 50.9480)), TravelMode.WALK, RouteOptions())
        assertFalse(preview.reusable) // back online, the server's routes come when switching back
        val found = preview.routes
        assertEquals(listOf("Way 0", "Way 1", "Way 2"), found.map { it.via.single() })
        assertEquals(3, phone.count { it == "nrw.2 trace_attributes" })
        assertTrue(http.requests.isEmpty())
    }

    private val street = listOf(LngLat(6.92, 50.94), LngLat(6.924, 50.94))
    private val park = listOf(LngLat(6.92, 50.94), LngLat(6.922, 50.9405), LngLat(6.924, 50.94))

    private fun walk(line: List<LngLat>) = ok(
        """{"trip":{"summary":{"length":${lineLength(line) / 1000},"time":240},"legs":[{"shape":"${encodePolyline(line, 6)}",
        "maneuvers":[{"type":1,"street_names":["Turn"],"begin_shape_index":0,"end_shape_index":${line.lastIndex}}]}]}}""",
    )

    private fun edge(line: List<LngLat>, more: String) =
        ok("""{"edges":[{"length":${lineLength(line) / 1000},"begin_shape_index":0,"end_shape_index":${line.lastIndex},$more}]}""")

    @Test
    fun `in a dead zone a walk's sidewalks are checked on the graph that found it, not after a second wait`() = runTest {
        installed = listOf(city, state)
        http.on(route) { awaitCancellation() }
        http.on(trace) { awaitCancellation() }
        engine = RouteEngine { file, path, body ->
            when {
                file.name == city.files -> if (path == route) HttpResponse(400, fixture("route/error-442.json")) else edge(street, """"names":["Wrong"]""")
                path == route -> walk(if ("exclude_locations" in body) park else street)
                encodePolyline(park, 6) in body -> edge(park, """"names":["Parkweg"],"use":"footway"""")
                else -> edge(street, """"names":["L 100"],"use":"road","sidewalk":"none","road_class":"secondary","speed_limit":70""")
            }
        }
        val found = router.routes(listOf(street.first(), street.last()), TravelMode.WALK, RouteOptions()).single()
        assertEquals(RoutingHttp.PATIENCE_MS, testScheduler.currentTime)
        assertEquals(3, found.shape.size)
        assertEquals(listOf("Parkweg"), found.via)
        val round = listOf("koeln.1 route", "nrw.2 route", "nrw.2 trace_attributes")
        assertEquals(round + round, phone)
        assertTrue(http.to(trace).isEmpty())
    }

    @Test
    fun `a walk its own graph can't check or name still asks the server`() = runTest {
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) { edge(street, """"names":["Domweg"],"use":"footway"""") }
        for (bad in listOf(
            ok("garbage"), ok("{}"), ok("""{"edges":[]}"""), HttpResponse(400, ""),
            ok("""{"edges":[{"names":["Short"],"length":0.1}]}"""), edge(street, """"use":"footway""""),
        )) {
            engine = RouteEngine { _, path, _ -> if (path == route) walk(street) else bad }
            val before = http.to(trace).size
            val found = router.routes(listOf(street.first(), street.last()), TravelMode.WALK, RouteOptions()).single()
            assertTrue(found.onPhone)
            assertEquals(bad.body, listOf("Domweg"), found.via)
            assertEquals(bad.body, 1, http.to(trace).size - before)
        }
    }

    @Test
    fun `a match of only a part of the walk costs one wait for the server and keeps its name`() = runTest {
        http.on(route) { awaitCancellation() }
        http.on(trace) { awaitCancellation() }
        for (name in listOf("Half", null)) {
            now += RoutingHttp.SERVER_DOWN_MS + 1
            engine = RouteEngine { _, path, _ ->
                if (path == route) walk(street) else ok("""{"edges":[{${name?.let { """"names":["$it"],""" }.orEmpty()}"length":0.1}]}""")
            }
            val start = testScheduler.currentTime
            val before = http.to(trace).size
            val found = router.routes(listOf(street.first(), street.last()), TravelMode.WALK, RouteOptions()).single()
            assertEquals(2 * RoutingHttp.PATIENCE_MS, testScheduler.currentTime - start)
            assertEquals(1, http.to(trace).size - before)
            assertEquals(listOf(name ?: "Turn"), found.via)
        }
    }

    @Test
    fun `another server set while the phone checks a walk doesn't take the walk away`() = runTest {
        http.on(route) { HttpResponse(503, "") }
        http.on(trace) { HttpResponse(503, "") }
        for (at in listOf(route, trace)) {
            engine = RouteEngine { _, path, _ ->
                if (path == at) http.serverUrl += "x"
                if (path == route) walk(street) else edge(street, """"names":["Domweg"],"use":"footway"""")
            }
            val found = router.liveRoute(listOf(street.first(), street.last()), TravelMode.WALK, RouteOptions(), id = "w", reroute = true)
            assertTrue(found.onPhone)
        }
    }

    @Test
    fun `a cancelled or superseded preview cannot send its shape to a new server`() = runTest {
        http.on(route) { HttpResponse(502, "") }
        for (switch in listOf(false, true)) {
            engine = RouteEngine { _, path, _ ->
                if (path == route) directions else if (switch) snapFailed else throw CancellationException("cancelled")
            }
            try {
                router.routes(points, TravelMode.CAR, RouteOptions()) { if (switch) http.serverUrl = "https://new.example" }
                fail("expected cancellation")
            } catch (_: CancellationException) {
            }
        }
        assertTrue(http.to(trace).isEmpty())
        assertEquals(listOf("koeln.1 route", "koeln.1 trace_attributes", "koeln.1 route"), phone)
    }
}
