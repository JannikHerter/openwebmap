package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.openwebmap.app.core.geo.BUILT_IN_REGION
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.ROAD_ROUTE_LIMIT_M
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.geo.setServedRegion
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.BikeType
import org.openwebmap.app.core.model.CongestionLevel
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.SpeedLimitSpan
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.Request
import org.openwebmap.app.testing.at
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.fixtureJson
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.routeFixture
import org.openwebmap.app.testing.text
import org.openwebmap.app.testing.withTripTime

/**
 * The routing client against recorded answers of Valhalla, and its pure parts (ports of the
 * web app's directions/valhalla.test.ts, routeTraffic.test.ts and routeDetails.test.ts).
 */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class RouterTest {
    private val http = FakeHttp()
    private var locale = "en-US"
    private val router = Router(http, { locale }) { "Arrive at stop $it" }

    private val ehrenfeld = LngLat(6.9183, 50.9512)
    private val messe = LngLat(6.9805, 50.9423)
    private val hauptbahnhof = LngLat(6.9573, 50.9430)
    private val duesseldorf = LngLat(6.7735, 51.2277)
    private val dom = LngLat(6.9583, 50.9413)
    private val rheinpark = LngLat(6.9745, 50.9480)

    private fun error(code: Int) = HttpResponse(400, fixture("route/error-$code.json"))

    private fun Request.speedTypes() = json.at("costing_options", json["costing"].text!!, "speed_types")?.jsonArray?.map { it.text }
    private fun Request.wants() = json.at("filters", "attributes")!!.jsonArray.map { it.text }
    private val Request.live get() = speedTypes()?.contains("current") == true

    /** Asked to pass live closures (the only way there is closed). */
    private val Request.through
        get() = json["costing_options"]!!.jsonObject.values.any { it.jsonObject["ignore_closures"].text == "true" }

    private fun routeRequests() = http.to("/api/route/route")
    private fun traceRequests() = http.to("/api/route/trace_attributes")

    // directions_type=none keeps each leg's line but omits its maneuvers.
    private val summary = """{"trip":{"summary":{"length":6,"time":450},"legs":[{"shape":"??okhB?"}]}}"""
    private fun straight(stops: List<LngLat>) = """{"trip":{"summary":{"length":6,"time":450},"legs":[""" +
        stops.zipWithNext { a, b -> """{"shape":${JsonPrimitive(encodePolyline(listOf(a, b), 6))}}""" }.joinToString() + "]}}"

    private suspend fun failure(block: suspend () -> Any?): RoutingException {
        try {
            block()
        } catch (e: RoutingException) {
            return e
        }
        fail("expected a RoutingException")
        throw IllegalStateException()
    }

    @Test
    fun `personal speeds override bike and walking pace but leave wheelchair and eco defaults alone`() {
        val o = RouteOptions(bikeType = BikeType.EBIKE, speeds = mapOf(TravelMode.BIKE to 20.0, TravelMode.WALK to 5.0, TravelMode.CAR to 180.0))
        assertEquals(o, lenientJson.decodeFromString<RouteOptions>(lenientJson.encodeToString(o)))
        val bike = costingOptions(TravelMode.BIKE, o, true)
        assertEquals("20.0", bike.at("bicycle", "cycling_speed").text)
        assertEquals("0.8", bike.at("bicycle", "use_hills").text)
        assertEquals("5.0", costingOptions(TravelMode.WALK, o, true).at("pedestrian", "walking_speed").text)
        assertNull(costingOptions(TravelMode.WALK, o.copy(wheelchair = true), true).at("pedestrian", "walking_speed"))
        assertNull(o.copy(eco = true).routeSpeed(TravelMode.CAR))
        assertNull(o.copy(vehicle = Vehicle.MOTORCYCLE).routeSpeed(TravelMode.CAR))
        assertNull(o.copy(speeds = mapOf(TravelMode.CAR to 999.0)).routeSpeed(TravelMode.CAR))
    }

    @Test
    fun `only unrestricted motorway stretches change and measured speeds and turns stay`() = runTest {
        val o = RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0))
        http.on("/api/route/route") {
            val time = if (it.live) 255 else 219
            ok("""{"trip":{"summary":{"length":6,"time":$time,"has_highway":true},
                "legs":[{"shape":"??okhB?","summary":{"time":$time},"maneuvers":[{"type":1,"begin_shape_index":0,"length":2,"time":75},
                    {"type":8,"begin_shape_index":1,"length":4,"time":${time - 75}}]}]}}""")
        }
        fun road(type: String = "motorway", use: String = "road", limit: String? = "unlimited", current: Int? = null) =
            """{"length":1,"use":"$use","road_class":"$type","speed_limit":"$limit","speeds_non_faded":{"no_flow":100,"current_flow":$current}}"""
        val edges = listOf(road(), road(limit = "100"), road(limit = null), road(use = "ramp"), road("trunk"), road(current = 50))
        http.on("/api/route/trace_attributes") { ok("""{"edges":[${edges.joinToString()}]}""") }
        lateinit var ready: Route
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, o, onReady = { ready = it.first() }).first()
        assertTrue(routeRequests().all { it.json["directions_type"] == null })
        assertEquals(239.0, ready.timeS, 0.001)
        assertNull(ready.baselineTimeS)
        assertSame(ready.shape, route.shape)
        assertEquals(listOf(59.0, 180.0), route.maneuvers.map { it.timeS })
        assertEquals(239.0, route.timeS, 0.001)
        assertEquals(listOf(239.0), route.legTimesS)
        assertEquals(187.0, route.baselineTimeS)
    }

    @Test
    fun `motorway matches overlap across stops and late answers adjust the right turns`() = runTest {
        val points = (0..3).map { LngLat(0.0, it.toDouble()) }
        val legs = points.zipWithNext { a, b ->
            val shape = encodePolyline(listOf(a, b), 6)
            """{"shape":"$shape","maneuvers":[{"type":1,"begin_shape_index":0,"length":111,"time":4000}]}"""
        }
        http.on("/api/route/route") {
            ok("""{"trip":{"summary":{"length":333,"time":12000,"has_highway":true},"legs":[${legs.joinToString()}]}}""")
        }
        val release = mutableMapOf<Int, CompletableDeferred<Unit>>()
        http.on("/api/route/trace_attributes") {
            val lat = decodePolyline(it.json["encoded_polyline"].text!!, 6).first().lat.toInt()
            if ("date_time" in it.json) release.getOrPut(lat) { CompletableDeferred() }.await()
            val normal = if (lat == 2) 90 else 100
            val current = if (lat == 1) 50 else null
            ok("""{"edges":[{"length":111,"use":"road","road_class":"motorway","speed_limit":"unlimited",
                "speeds_non_faded":{"no_flow":$normal,"current_flow":$current}}]}""")
        }
        val options = RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0))
        lateinit var ready: Route
        lateinit var route: Route
        val job = launch { route = router.routes(points, TravelMode.CAR, options, onReady = { ready = it.single() }).single() }
        runCurrent()
        assertEquals(listOf(0, 1), release.keys.toList())
        release.getValue(1).complete(Unit)
        runCurrent()
        release.getValue(2).complete(Unit)
        release.getValue(0).complete(Unit)
        job.join()
        assertEquals(listOf(2224.0, 4000.0, 1780.0), route.maneuvers.map { it.timeS })
        assertEquals(8004.0, route.timeS, 0.001)
        assertEquals(6228.0, route.baselineTimeS)
        // shown first with the adjusted times, which the labels then keep
        assertNull(ready.baselineTimeS)
        assertEquals(route.copy(baselineTimeS = null), ready)
    }

    @Test
    fun `a reroute matches four legs at once, a stop preview and the phone's router one`() = runTest {
        val points = (0..6).map { LngLat(0.0, it.toDouble()) }
        val legs = points.zipWithNext { a, b ->
            """{"shape":"${encodePolyline(listOf(a, b), 6)}","maneuvers":[{"type":1,"begin_shape_index":0,"length":111,"time":4000}]}"""
        }
        val options = RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0))
        for ((reroute, local, atOnce) in listOf(Triple(true, false, 4), Triple(false, false, 1), Triple(true, true, 1))) {
            http.on("/api/route/route") {
                val body = """{"trip":{"summary":{"length":666,"time":24000,"has_highway":true},"legs":[${legs.joinToString()}]}}"""
                HttpResponse(200, body, local = local)
            }
            var running = 0
            var most = 0
            val asked = mutableListOf<Int>()
            http.on("/api/route/trace_attributes") {
                asked += decodePolyline(it.json["encoded_polyline"].text!!, 6).first().lat.toInt()
                most = maxOf(most, ++running)
                delay(100)
                running--
                ok("""{"edges":[{"length":111}]}""")
            }
            router.liveRoute(points, TravelMode.CAR, options, "live-1", reroute = reroute)
            assertEquals(atOnce, most)
            assertEquals((0..5).toList(), asked)
        }
    }

    @Test
    fun `a stop in an enclave is refused, but not a driver on the road through it`() = runTest {
        val (karki, yeghegnadzor) = LngLat(44.955, 39.79) to LngLat(45.33, 39.76)
        http.on("/api/route/route") {
            val line = encodePolyline(listOf(karki, yeghegnadzor), 6)
            ok("""{"trip":{"summary":{"length":40,"time":3000},"legs":[{"shape":"$line","maneuvers":[{"type":1,"begin_shape_index":0,"length":40,"time":3000}]}]}}""")
        }
        suspend fun refused(from: LngLat, to: LngLat, underway: Boolean = false, reroute: Boolean = false) = try {
            // (a reroute without `underway`, as the navigation asks for it)
            if (reroute) router.liveRoute(listOf(from, to), TravelMode.CAR, RouteOptions(), "live-1", reroute = true)
            else router.liveRoute(listOf(from, to), TravelMode.CAR, RouteOptions(), "live-1", underway = underway)
            false
        } catch (e: RoutingException) {
            e.noRoute
        }
        setServedRegion(BUILT_IN_REGION.copy(countries = setOf("am")))
        try {
            assertTrue(refused(karki, yeghegnadzor))
            assertTrue(refused(yeghegnadzor, karki, reroute = true))
            assertEquals(0, http.to("/api/route/route").size)
            // an imported track that ends there
            try {
                router.trackRoute(listOf(yeghegnadzor, karki), TravelMode.CAR, RouteOptions())
                fail("a route into the enclave")
            } catch (e: RoutingException) {
                assertTrue(e.noRoute)
            }
            assertEquals(0, http.requests.size)
            assertFalse(refused(karki, yeghegnadzor, reroute = true))
            assertFalse(refused(karki, yeghegnadzor, underway = true))
            // a destination no car gets to: also asked for with a road nearby
            http.on("/api/route/route") { HttpResponse(400, """{"error_code":442,"error":"No path"}""") }
            assertTrue(refused(karki, yeghegnadzor, reroute = true))
            assertTrue(http.to("/api/route/route").any { it.json["locations"].toString().contains("radius") })
        } finally {
            setServedRegion(BUILT_IN_REGION)
        }
    }

    @Test
    fun `a stop is never put on a ferry line, nor on a road of another country far away`() = runTest {
        val gdansk = LngLat(18.646, 54.352)
        val border = LngLat(19.9, 54.35)
        val kaliningrad = LngLat(20.45, 54.71)
        val line = encodePolyline(listOf(gdansk, border), 6)
        http.on("/api/route/route") {
            ok("""{"trip":{"summary":{"length":90,"time":4000},"legs":[{"shape":"$line","maneuvers":[{"type":1,"begin_shape_index":0,"length":90,"time":4000}]}]}}""")
        }
        suspend fun to(end: LngLat, underway: Boolean = false) =
            router.liveRoute(listOf(gdansk, end), TravelMode.CAR, RouteOptions(), "live-1", underway = underway)
        fun filters() = http.to("/api/route/route").first().json["locations"]!!.jsonArray.map { it.jsonObject["search_filter"].toString() }
        try {
            to(kaliningrad)
            fail("a route that ends 50 km before Kaliningrad")
        } catch (e: RoutingException) {
            assertTrue(e.noRoute)
        }
        assertEquals(List(2) { """{"exclude_ferry":true}""" }, filters())
        // in our countries it is a hut, and the nearest road the right answer
        to(LngLat(20.2, 54.2))
        // on the way the first point can be on a ferry
        http.requests.clear()
        to(border, underway = true)
        assertEquals(listOf("{}", """{"exclude_ferry":true}"""), filters())
    }

    @Test
    fun `native alternatives share five motorway match slots and stay in route order`() = runTest {
        val points = (0..2).map { LngLat(0.0, it.toDouble()) }
        val shape = encodePolyline(points, 6)
        fun trip(time: Int) = """{"summary":{"length":222,"time":$time,"has_highway":true},
            "legs":[{"shape":"$shape","maneuvers":[{"type":1,"begin_shape_index":0,"length":222,"time":$time}]}]}"""
        http.on("/api/route/route") {
            ok("""{"trip":${trip(8000)},"alternates":[{"trip":${trip(8100)}},{"trip":${trip(8200)}}]}""")
        }
        val gate = CompletableDeferred<Unit>()
        http.on("/api/route/trace_attributes") {
            gate.await()
            ok("""{"edges":[{"length":111,"use":"road","road_class":"motorway","speed_limit":"unlimited","speeds_non_faded":{"no_flow":100}}]}""")
        }
        val options = RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0))
        val job = launch {
            val routes = router.routes(listOf(points.first(), points.last()), TravelMode.CAR, options, PlannedTime(ten))
            assertEquals(listOf(4448.0, 4548.0, 4648.0), routes.map { it.timeS })
        }
        runCurrent()
        assertEquals(5, traceRequests().size) // two per trip, one still queued
        gate.complete(Unit)
        job.join()
        assertEquals(6, traceRequests().size)
    }

    @Test
    fun `a partial motorway match keeps later chunks but cannot imply a traffic delay`() = runTest {
        val o = RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0))
        val shape = encodePolyline(listOf(LngLat(0.0, 0.0), LngLat(0.0, 1.0), LngLat(0.0, 2.0)), 6)
        http.on("/api/route/route") {
            ok("""{"trip":{"summary":{"length":222,"time":8000,"has_highway":true},
                "legs":[{"shape":"$shape","maneuvers":[{"type":1,"begin_shape_index":0,"length":111,"time":4000},
                    {"type":8,"begin_shape_index":1,"length":111,"time":4000}]}]}}""")
        }
        http.on("/api/route/trace_attributes") {
            val first = it.json["encoded_polyline"].text!!.startsWith("??")
            if (it.json["shape_match"].text == "walk_or_snap" && !first) HttpResponse(400, """{"error_code":443}""")
            else {
                val km = if (first && it.json.containsKey("date_time")) 20 else 111
                ok("""{"edges":[{"length":$km,"use":"road","road_class":"motorway","speed_limit":"unlimited","speeds_non_faded":{"no_flow":100}}]}""")
            }
        }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, o).first()
        assertTrue(route.speedIncomplete)
        assertNull(route.baselineTimeS)
        assertEquals(listOf(4000.0, 2224.0), route.maneuvers.map { it.timeS })
    }

    @Test
    fun `a failed motorway match leaves no fastest route and cannot break a distance tie`() = runTest {
        val points = listOf(LngLat(7.0, 51.0), LngLat(7.2, 51.0))
        val shape = encodePolyline(points, 6)
        fun trip(time: Int, motorway: Boolean) = """{"summary":{"length":14,"time":$time,"has_highway":$motorway},
            "legs":[{"shape":"$shape","maneuvers":[{"type":1,"begin_shape_index":0,"length":14,"time":$time}]}]}"""
        http.on("/api/route/trace_attributes") { ok("""{"edges":[]}""") }
        val options = RouteOptions(speeds = mapOf(TravelMode.CAR to 90.0))
        for (primary in listOf(false, true)) {
            http.on("/api/route/route") {
                ok("""{"trip":${trip(1300, primary)},"alternates":[{"trip":${trip(1200, !primary)}}]}""")
            }
            val routes = router.routes(points, TravelMode.CAR, options)
            assertEquals(listOf(primary, !primary), routes.map { it.speedIncomplete })
            assertNull(routes.fastestRouteIndex())
            assertEquals(0, routes.shortestRouteIndex())
            assertNull(routes.alternativeBaselineS(0))
            assertEquals(routes[1].timeS, routes.alternativeBaselineS(1))
        }
    }

    // ---- routes ----

    @Test
    fun `a different route only earns a closure explanation when lifting closures puts it on the blocked road`() = runTest {
        val client = Router(http, { locale }, TrafficApi(http)) { "" }
        val stops = listOf(LngLat(7.0, 51.0), LngLat(7.02, 51.0))
        fun trip(points: List<LngLat>) = """{"summary":{"length":2,"time":180},"legs":[{"shape":${JsonPrimitive(encodePolyline(points, 6))}}]}"""
        val straight = trip(stops)
        // The exit ramp runs beside the closed road at first.
        val detour = trip(listOf(stops.first(), LngLat(7.002, 51.0002), LngLat(7.01, 51.01), stops.last()))
        var usual = straight
        var through = trip(listOf(stops.first(), LngLat(7.01, 51.0), stops.last()))
        http.on("/api/route/route") {
            when {
                !it.live -> ok("""{"trip":$usual}""")
                it.through -> ok("""{"trip":$through}""")
                else -> ok("""{"trip":$detour,"alternates":[{"trip":$straight}]}""")
            }
        }
        val along = "/api/traffic/v1/events/along"
        fun report(coords: String, flags: String = """"blocking":true""") =
            """{"properties":{"id":"a","kind":"closure","active":true,"road":"K1","cause":"constructionWork",$flags},
                "geometry":{"type":"LineString","coordinates":[$coords]}}"""
        val onRoad = "[7.005,51],[7.015,51]"
        var event = report("[7.0,51],[7.001,51],[7.02,51]")
        http.on(along) { ok("""{"features":[$event]}""") }
        suspend fun routes() = client.routes(stops, TravelMode.CAR, RouteOptions(), explainClosures = true)

        val routes = routes()
        assertEquals(listOf("K1", null), routes.map { it.avoidedClosure?.road })
        assertEquals("constructionWork", routes.first().avoidedClosure?.cause)
        assertEquals("1", http.to(along).single().param("closing"))
        assertTrue(routeRequests().single { it.through }.live)

        through = detour // a jam still diverts the drive with closures ignored
        assertNull(routes().first().avoidedClosure)
        through = straight
        // A two-way closure drawn in reverse, starting at the turn onto the road.
        event = report("[7.015,51],[7.005,51]")
        usual = trip(listOf(stops.first(), LngLat(7.005, 50.999), LngLat(7.005, 51.0), stops.last()))
        assertEquals("K1", routes().first().avoidedClosure?.road)
        through = trip(stops.reversed())
        assertNull(routes().first().avoidedClosure)
        // A different live shape that still follows the reported road isn't an avoidance.
        usual = trip(listOf(stops.first(), LngLat(7.01, 51.01), LngLat(7.015, 51.005), stops.last()))
        event = report("[7.012,51.008],[7.018,51.002]")
        assertNull(routes().first().avoidedClosure)
        usual = straight
        for (other in listOf(
            report("[7.005,51.0002],[7.015,51.0002]"), // parallel road inside the warning radius
            report("[7.005,51],[7.00586,51.00009],[7.0086,51.0008]"), // closed exit branching off the road
            report("[7.01,51]"), // no direction
            report(onRoad, """"penalized":true"""),
            report(onRoad, """"blocking":true,"advisory":true"""),
        )) {
            event = other
            assertNull(other, routes().first().avoidedClosure)
        }
        assertEquals(4, routeRequests().count { it.through })
        usual = detour
        val requests = http.to(along).size
        assertNull(routes().first().avoidedClosure)
        assertEquals(requests, http.to(along).size)
    }

    @Test
    fun `road names and other routes are shown without waiting for the closure explanation`() = runTest {
        val stops = listOf(LngLat(7.0, 51.0), LngLat(7.02, 51.0))
        fun trip(points: List<LngLat>) = """{"summary":{"length":2,"time":180},"legs":[{"shape":${JsonPrimitive(encodePolyline(points, 6))}}]}"""
        val straight = trip(stops)
        val detour = trip(listOf(stops.first(), LngLat(7.01, 51.01), stops.last()))
        val further = trip(listOf(stops.first(), LngLat(7.01, 50.98), stops.last()))
        val held = CompletableDeferred<Unit>()
        http.on("/api/route/route") {
            when {
                !it.live -> ok("""{"trip":$straight}""")
                it.through -> {
                    held.await()
                    ok("""{"trip":$straight}""")
                }
                else -> ok("""{"trip":$detour,"alternates":[{"trip":$further}]}""")
            }
        }
        http.on("/api/route/trace_attributes") { ok("""{"edges":[{"names":["B 312"],"length":2}]}""") }
        http.on("/api/traffic/v1/events/along") {
            ok("""{"features":[{"properties":{"id":"a","kind":"closure","active":true,"road":"K1","blocking":true},
                "geometry":{"type":"LineString","coordinates":[[7.005,51],[7.015,51]]}}]}""")
        }
        val shown = mutableListOf<List<Route>>()
        lateinit var final: List<Route>
        val job = launch {
            final = Router(http, { locale }, TrafficApi(http)) { "" }.routes(
                stops, TravelMode.CAR, RouteOptions(), findMore = { true }, explainClosures = true,
                onReady = { shown += it }, onProgress = { shown += it },
            )
        }
        runCurrent()
        assertEquals(1, routeRequests().count { it.through })
        assertEquals(listOf(emptyList(), listOf("B312")), shown.map { it.first().via })
        assertEquals(listOf(null, null), shown.last().map { it.avoidedClosure })
        held.complete(Unit)
        job.join()
        assertEquals(listOf("K1", null), final.map { it.avoidedClosure?.road })
        // the line on the screen stays the same one
        assertSame(shown.first().first().shape, final.first().shape)
    }

    @Test
    fun `alternatives found for a lone route don't wait for the closure explanation either`() = runTest {
        answerGeisingen()
        // without the closure: over the Holzelfinger Steige, one of the alternatives now
        val steige = fixtureJson("route/geisingen-reutlingen-alternatives.json").getValue("holzelfingen").jsonObject
        val held = CompletableDeferred<Unit>()
        http.on("/api/route/route") {
            if (it.through) held.await()
            if (it.through || !it.live) ok("""{"trip":${steige["trip"]}}""") else null
        }
        val line = decodePolyline(steige.at("trip", "legs")!!.jsonArray.single().jsonObject["shape"].text!!, 6)
        http.on("/api/traffic/v1/events/along") {
            ok("""{"features":[{"properties":{"id":"a","kind":"closure","active":true,"road":"L387","blocking":true},
                "geometry":{"type":"LineString","coordinates":[${line.joinToString { p -> "[${p.lon},${p.lat}]" }}]}}]}""")
        }
        val shown = mutableListOf<List<Route>>()
        lateinit var final: List<Route>
        val job = launch {
            final = Router(http, { locale }, TrafficApi(http)) { "" }.routes(
                listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(), findMore = { true }, explainClosures = true,
                onReady = { shown += it }, onProgress = { shown += it },
            )
        }
        runCurrent()
        assertEquals(1, routeRequests().count { it.through })
        assertEquals(1, shown.first().size)
        assertEquals(listOf(null, null, null), shown.last().map { it.avoidedClosure })
        held.complete(Unit)
        job.join()
        assertEquals(listOf("L387", null, null), final.map { it.avoidedClosure?.road })
        assertEquals(listOf("r0", "r1", "r2"), final.map { it.id })
    }

    @Test
    fun `an older server sending all directions for an estimate keeps the same line and time`() {
        val answer = ok(fixture("route/koeln-car.json"))
        val full = checkNotNull(validatedRoute(answer)?.decoded?.trip)
        val estimate = checkNotNull(validatedRoute(answer, summaryOnly = true)?.decoded?.trip)
        assertEquals(full.summary.length, estimate.summary.length, 0.0)
        assertEquals(full.summary.time, estimate.summary.time, 0.0)
        assertEquals(full.legs.map { it.shape }, estimate.legs.map { it.shape })
        assertTrue(full.legs.any { it.maneuvers.isNotEmpty() })
        assertTrue(estimate.legs.all { it.maneuvers.isEmpty() })
    }

    @Test
    fun `the trip can be driven before its usual time and road labels come back`() = runTest {
        val answers = ArrayList<String>()
        http.on("/api/route/route") { request ->
            if (!request.live) {
                delay(200)
                answers += "usual time"
            }
            ok(fixture("route/koeln-car.json"))
        }
        http.on("/api/route/trace_attributes") {
            delay(100)
            answers += "road names"
            ok(fixture("trace/koeln-car-names.json"))
        }
        lateinit var ready: Route
        val final = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()) {
            answers += "routes"
            ready = it.single()
        }.single()
        assertEquals(listOf("routes", "road names", "usual time"), answers)
        assertNull(ready.baselineTimeS)
        assertEquals(11, ready.maneuvers.size)
        assertEquals(listOf("Innere Kanalstraße", "K4"), ready.via)
        assertSame(ready.shape, final.shape)
        assertSame(ready.maneuvers, final.maneuvers)
        assertEquals(listOf("B55a", "L100"), final.via)
        assertEquals(ready.timeS, final.baselineTimeS!!, 0.0)
    }

    @Test
    fun `no extra data keeps the published route list and its offline flag`() = runTest {
        http.on("/api/route/route") { HttpResponse(200, fixture("route/koeln-car.json"), local = true) }
        var first: List<Route>? = null
        val routes = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()) { first = it }
        assertSame(first, routes)
        assertTrue(routes.single().onPhone)
    }

    @Test
    fun `even with retries the usual time and labels hold up Start for at most five seconds`() = runTest {
        http.on("/api/route/route") { request ->
            if (request.live) ok(fixture("route/koeln-car.json")) else {
                delay(4_000)
                if (request.json["date_time"] != null) error(442) else ok(fixture("route/koeln-car.json"))
            }
        }
        http.on("/api/route/trace_attributes") { request ->
            delay(4_000)
            if (request.json["shape_match"].text == "walk_or_snap") error(443) else ok(fixture("trace/koeln-car-names.json"))
        }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).single()
        assertEquals(2, routeRequests().count { !it.live })
        assertEquals(2, traceRequests().size)
        assertEquals(5_000L, testScheduler.currentTime)
        assertNull(route.baselineTimeS)
        assertEquals(listOf("Innere Kanalstraße", "K4"), route.via)
    }

    @Test
    fun `cancellation of a comparison or road lookup is propagated`() = runTest {
        for (comparison in listOf(true, false)) {
            http.on("/api/route/route") { request ->
                if (comparison && !request.live) throw CancellationException("cancelled comparison")
                ok(fixture("route/koeln-car.json"))
            }
            http.on("/api/route/trace_attributes") {
                if (!comparison) throw CancellationException("cancelled labels")
                ok(fixture("trace/koeln-car-names.json"))
            }
            try {
                router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions())
                fail("expected cancellation")
            } catch (e: CancellationException) {
                assertEquals(if (comparison) "cancelled comparison" else "cancelled labels", e.message)
            }
        }
    }

    @Test
    fun `a late no-path or edge-walk error cannot retry a cancelled trip`() = runTest {
        for (holdRoute in listOf(true, false)) {
            http.requests.clear()
            val reply = CompletableDeferred<Unit>()
            http.on("/api/route/route") {
                if (!holdRoute && "exclude_locations" !in it.json) {
                    return@on ok(fixture("route/geisingen-reutlingen-alternatives.json"))
                }
                withContext(NonCancellable) { reply.await() }
                error(442)
            }
            http.on("/api/route/trace_attributes") {
                withContext(NonCancellable) { reply.await() }
                error(443)
            }
            val trip = launch {
                router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(), findMore = { true })
            }
            runCurrent()
            assertTrue(routeRequests().isNotEmpty())
            assertEquals(holdRoute, traceRequests().isEmpty())
            assertEquals(if (holdRoute) 0 else 3, routeRequests().count { "exclude_locations" in it.json })
            val count = http.requests.size
            trip.cancel()
            reply.complete(Unit)
            trip.join()
            assertTrue(trip.isCancelled)
            assertEquals(count, http.requests.size)
        }
    }

    @Test
    fun `a car trip is asked with live traffic and alternatives, and once more without live traffic`() = runTest {
        http.on("/api/route/route") {
            delay(100)
            ok(if (it.live) fixture("route/koeln-car.json") else summary)
        }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).single()

        // The directions leave first, but the comparison doesn't wait for their reply.
        assertEquals(100L, testScheduler.currentTime)
        assertEquals(450.0, route.baselineTimeS)
        assertEquals(2, routeRequests().size)
        val offFerries = """"search_filter":{"exclude_ferry":true}"""
        val (live, baseline) = routeRequests()
        assertEquals("true", live.json["admin_crossings"].text)
        assertNull(baseline.json["admin_crossings"])
        assertNull(live.json["directions_type"])
        assertEquals("none", baseline.json["directions_type"].text)
        assertEquals(listOf("freeflow", "constrained", "predicted", "current"), live.speedTypes())
        assertEquals(listOf("freeflow", "constrained", "predicted"), baseline.speedTypes())
        assertEquals("2", live.json["alternates"].text)
        assertNull(baseline.json["alternates"])
        for (request in listOf(live, baseline)) {
            val json = request.json
            assertEquals("auto", json["costing"].text)
            // leaving now: live and time-dependent speeds
            assertEquals("""{"type":0}""", json["date_time"].toString())
            assertEquals("""{"units":"kilometers","language":"en-US"}""", json["directions_options"].toString())
            assertEquals(
                """[{"lon":6.9183,"lat":50.9512,"type":"break",$offFerries},{"lon":6.9805,"lat":50.9423,"type":"break",$offFerries}]""",
                json["locations"].toString(),
            )
            assertEquals("0.5", json.at("costing_options", "auto", "use_tolls").text)
            assertEquals("0.5", json.at("costing_options", "auto", "use_highways").text)
            assertEquals("0.5", json.at("costing_options", "auto", "use_ferry").text)
        }
    }

    @Test
    fun `a border can be between stops or partway through a leg but a canton change is domestic`() {
        fun leg(vararg codes: String) = VLeg(shape = "??okhB?", summary = VSummary(admins = codes.map(::VAdmin)))
        fun crosses(vararg legs: VLeg) = toRoute(VTrip(legs.toList()), "r", TravelMode.CAR) { "" }.crossesBorder
        assertFalse(crosses(leg("CH", "CH")))
        assertFalse(crosses(leg("CH", "")))
        assertTrue(crosses(leg("CH"), leg("DE")))
        assertTrue(crosses(leg("AT", "DE", "AT")))
    }

    @Test
    fun `only the unnamed stretch can confirm a crossing near the border`() {
        // Simbach to Braunau am Inn. The whole drive stays within a kilometre of the border.
        val simbach = LngLat(13.022896, 48.265955)
        val braunau = LngLat(13.03513, 48.256019)
        fun drive(start: LngLat, end: LngLat, vararg codes: String = arrayOf("DE", "")): Route {
            val summary = VSummary(admins = codes.map(::VAdmin), admin_crossings = listOf(VCrossing(0, 1, 0, 1)))
            val leg = VLeg(shape = org.openwebmap.app.core.geo.encodePolyline(listOf(start, end), 6), summary = summary)
            return toRoute(VTrip(listOf(leg)), "r", TravelMode.CAR) { "" }
        }
        assertTrue(drive(simbach, braunau).crossesBorder)
        // A named stretch is where the router says, however close to the border.
        assertFalse(drive(braunau, simbach).crossesBorder)
        // the country of the start comes first, also where the graph leaves it blank
        assertEquals(listOf("at", "de"), drive(braunau, simbach, "", "DE").countries.toList())
    }

    @Test
    fun `each turn knows the side of the road people drive on there`() {
        // Calais to Dover: a roundabout on either side of the ferry, then a leg in Kent alone. The
        // other graph leaves the United Kingdom blank. (web: valhalla.test.ts)
        val calais = listOf(LngLat(1.85, 50.95), LngLat(1.86, 50.96), LngLat(1.87, 50.965))
        val kent = listOf(LngLat(1.33, 51.13), LngLat(1.3, 51.14), LngLat(1.2, 51.2))
        fun leg(points: List<LngLat>, summary: VSummary, vararg turns: Pair<Int, Int>) = VLeg(
            shape = org.openwebmap.app.core.geo.encodePolyline(points, 6),
            maneuvers = turns.map { (type, at) -> VManeuver(type = type, begin_shape_index = at, end_shape_index = at + 1) },
            summary = summary,
        )
        for (code in listOf("GB", "")) {
            val ferry = VSummary(admins = listOf(VAdmin("FR"), VAdmin(code)), admin_crossings = listOf(VCrossing(0, 1, 2, 3)))
            val trip = VTrip(
                listOf(
                    leg(calais + kent, ferry, 26 to 1, 28 to 2, 26 to 3, 4 to 5),
                    leg(kent.reversed(), VSummary(admins = listOf(VAdmin(code))), 26 to 0, 4 to 2),
                ),
            )
            val route = toRoute(trip, "r", TravelMode.CAR) { "" }
            assertEquals(listOf(false, false, true, true, true, true), route.maneuvers.map { it.driveOnLeft })
            assertEquals(setOf("fr", "gb"), route.countries)
            // the signs in Kent say miles per hour, on both legs
            assertEquals(listOf(3, 4, 5, 6), (0..6).filter { i -> route.mph.any { i in it } })
        }
        // Limassol to Akrotiri: a British base, blank in the graph and in no country's borders
        val base = VSummary(admins = listOf(VAdmin("CY"), VAdmin("")), admin_crossings = listOf(VCrossing(0, 1, 1, 2)))
        val cyprus = listOf(LngLat(33.0, 34.68), LngLat(32.97, 34.67), LngLat(32.97, 34.6), LngLat(32.965, 34.59))
        val route = toRoute(VTrip(listOf(leg(cyprus, base, 26 to 2))), "r", TravelMode.CAR) { "" }
        assertEquals(listOf(true), route.maneuvers.map { it.driveOnLeft })
        assertEquals(setOf("cy"), route.countries)
        assertEquals(emptyList<IntRange>(), route.mph)
    }

    @Test
    fun `names are shown in both scripts and said in Latin letters, as the country writes them`() {
        // Niš to Sofia: "ц" is c in Serbia, ts in Bulgaria (web: valhalla.test.ts)
        val points = listOf(LngLat(21.9, 43.32), LngLat(22.7, 43.0), LngLat(22.8, 43.0), LngLat(23.32, 42.69))
        fun turn(name: String, at: Int): VManeuver {
            val text = "Rechts auf $name abbiegen."
            val sign = VSign(exit_branch_elements = listOf(VSignElement("А1")), exit_toward_elements = listOf(VSignElement(name)))
            return VManeuver(10, text, text, text, listOf(name), begin_shape_index = at, end_shape_index = at + 1, sign = sign)
        }
        val summary = VSummary(admins = listOf(VAdmin("RS"), VAdmin("BG")), admin_crossings = listOf(VCrossing(0, 1, 1, 2)))
        val leg = VLeg(org.openwebmap.app.core.geo.encodePolyline(points, 6), listOf(turn("Цара Душана", 0), turn("Царица Йоанна", 2)), summary)
        val (serbia, bulgaria) = toRoute(VTrip(listOf(leg)), "r", TravelMode.CAR) { "" }.maneuvers
        assertEquals("Rechts auf Цара Душана (Cara Dušana) abbiegen.", serbia.instruction)
        assertEquals(listOf("Цара Душана (Cara Dušana)"), serbia.streetNames)
        assertEquals(listOf("А1"), serbia.sign?.branch)
        assertEquals(listOf("Цара Душана (Cara Dušana)"), serbia.sign?.toward)
        assertEquals("Rechts auf Cara Dušana abbiegen.", serbia.verbalPre)
        assertEquals("Rechts auf Царица Йоанна (Tsaritsa Yoanna) abbiegen.", bulgaria.instruction)
        assertEquals("Rechts auf Tsaritsa Yoanna abbiegen.", bulgaria.verbalAlert)
        // the router names the street that begins at the turn, and the next one, and may leave out the voice's text
        val first = VManeuver(
            10, "Rechts auf Ниш/Леофорос abbiegen. Dann auf Царица Йоанна.", street_names = listOf("А1"),
            begin_street_names = listOf("Ниш"), end_shape_index = 1, length = 2.0,
            sign = VSign(exit_branch_elements = listOf(VSignElement("Леофорос"))),
        )
        val next = turn("Царица Йоанна", 2).copy(length = 5.0)
        val route = toRoute(VTrip(listOf(leg.copy(maneuvers = listOf(turn("Цара Душана", 0).copy(length = 9.0), first, next)))), "r", TravelMode.CAR) { "" }
        val m = route.maneuvers[1]
        assertEquals("Rechts auf Ниш (Niš)/Леофорос (Leoforos) abbiegen. Dann auf Царица Йоанна (Carica Yoanna).", m.instruction)
        assertEquals("Rechts auf Niš/Leoforos abbiegen. Dann auf Carica Yoanna.", m.verbalPre)
        assertEquals(listOf("Леофорос (Leoforos)"), m.sign?.branch)
        assertEquals("Цара Душана (Cara Dušana), Царица Йоанна (Tsaritsa Yoanna)", org.openwebmap.app.core.text.viaNames(route))
    }

    @Test
    fun `retrying without the time of day keeps a comparison a summary and directions navigable`() = runTest {
        http.on("/api/route/route") { request ->
            if (request.json["date_time"] != null) error(442)
            else ok(if (request.live) fixture("route/koeln-car.json") else summary)
        }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).single()
        assertEquals(450.0, route.baselineTimeS)
        assertTrue(route.timeRestricted)
        assertFalse(route.passesClosure)
        assertTrue(route.maneuvers.isNotEmpty())
        // timed, untimed, through closures (timed)
        assertEquals(listOf(null, null, null), routeRequests().filter { it.live }.map { it.json["directions_type"].text })
        assertEquals(listOf("none", "none"), routeRequests().filterNot { it.live }.map { it.json["directions_type"].text })
    }

    // ---- our own alternatives (Alternatives.kt) ----

    private val geisingen = LngLat(9.402225, 48.234986)
    private val reutlingen = LngLat(9.211414, 48.491951)

    /** Geisingen → Reutlingen as recorded: one route, and the answers with a spot excluded. */
    private fun answerGeisingen() {
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        http.on("/api/route/route") { request ->
            val spot = request.json["exclude_locations"]?.jsonArray?.single()
            val entry = if (spot == null) recorded
            else recorded.values.mapNotNull { it as? JsonObject }
                .single { it["exclude_locations"]?.jsonArray?.single() == spot }
            ok("""{"trip":${entry["trip"]}}""")
        }
    }

    @Test
    fun `finds the alternatives Valhalla drops, with a spot of the best route excluded`() = runTest {
        answerGeisingen()
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions())
            .map { it.copy(nearbyStops = listOf(1)) }
        assertEquals(1, routes.size)
        val more = router.moreAlternatives(routes, listOf(geisingen, reutlingen), RouteOptions())

        // over the Holzelfinger Steige, then over Trochtelfingen; the loop round its spot is dropped
        assertEquals(listOf("r1", "r2"), more.map { it.id })
        assertEquals(listOf(3123.206, 3663.532), more.map { it.timeS })
        assertTrue(more.all { it.nearbyStops == listOf(1) })
        val asked = routeRequests().filter { it.json["exclude_locations"] != null }
        assertEquals(3, asked.size)
        for (request in asked) {
            // the same request as the route itself (live traffic, leaving now), without alternates
            assertTrue(request.live)
            assertEquals("""{"type":0}""", request.json["date_time"].toString())
            assertNull(request.json["alternates"])
            assertEquals("45", request.json["exclude_locations"]!!.jsonArray.single().jsonObject["heading_tolerance"].text)
        }
    }

    @Test
    fun `choices before a slow primary label finish with the same roads as waiting for it`() = runTest {
        answerGeisingen()
        val points = listOf(geisingen, reutlingen)
        val options = RouteOptions()
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        fun shape(answer: JsonObject) = answer.at("trip", "legs")!!.jsonArray.single().jsonObject["shape"]
        val primary = shape(recorded)
        val firstAlternative = shape(recorded.getValue("holzelfingen").jsonObject)
        val held = CompletableDeferred<Unit>()
        http.on("/api/route/trace_attributes") { request ->
            when (request.json["encoded_polyline"]) {
                primary -> {
                    held.await()
                    ok("""{"edges":[{"names":["B 312"],"length":36}]}""")
                }
                // This matches the primary's maneuver label, but not its final label.
                firstAlternative -> ok("""{"edges":[{"names":["B 312"],"length":26},
                    {"names":["K 6742"],"length":4},{"names":["L 387"],"length":3.9}]}""")
                else -> null
            }
        }
        val shown = mutableListOf<List<Route>>()
        lateinit var final: List<Route>
        val job = launch {
            final = router.routes(points, TravelMode.CAR, options, findMore = { true },
                onReady = { shown += it }, onProgress = { shown += it })
        }
        runCurrent()
        assertEquals(listOf(1, 3), shown.map { it.size })
        assertEquals(listOf("B312", "K6742"), shown.first().single().via)
        assertEquals(listOf("L387", "B312"), shown.last()[1].via)
        held.complete(Unit)
        job.join()
        assertEquals(listOf("B312", "K6742"), final[1].via)
        final.forEachIndexed { i, route -> assertSame(shown.last()[i].shape, route.shape) }

        val sent = http.requests.map { it.toString() }.sorted()
        http.requests.clear()
        val labelled = router.routes(points, TravelMode.CAR, options)
        assertEquals(labelled + router.moreAlternatives(labelled, points, options), final)
        assertEquals(sent, http.requests.map { it.toString() }.sorted())
    }

    @Test
    fun `alternatives wait until the first route is on the screen, its road names do not`() = runTest {
        answerGeisingen()
        val drawn = CompletableDeferred<Unit>()
        lateinit var found: List<Route>
        val job = launch {
            found = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(),
                findMore = { true }, awaitShown = { drawn.await() }, onReady = { assertEquals(1, it.size) })
        }
        runCurrent()
        assertEquals(1, traceRequests().size)
        assertEquals(0, routeRequests().count { "exclude_locations" in it.json })
        drawn.complete(Unit)
        job.join()
        assertEquals(3, routeRequests().count { "exclude_locations" in it.json })
        assertEquals(listOf("r0", "r1", "r2"), found.map { it.id })
    }

    @Test
    fun `a trip that gets no alternatives doesn't wait for the screen`() = runTest {
        answerGeisingen()
        val stop = LngLat(9.3, 48.4)
        val routes = router.routes(listOf(geisingen, stop, reutlingen), TravelMode.CAR, RouteOptions(),
            findMore = { true }, awaitShown = { fail("waits for the screen") }, onReady = {})
        assertEquals(listOf("r0"), routes.map { it.id })
        assertEquals(0, routeRequests().count { "exclude_locations" in it.json })
    }

    @Test
    fun `the screen's own requests for the first route don't put alternatives behind slow road names`() = runTest {
        answerGeisingen()
        // Traffic, warnings and roads along the route are asked for as it is shown.
        var shown = false
        val panel = object : Http by http {
            override fun canOverlapAlternatives(probes: Int) = !shown
        }
        http.on("/api/route/trace_attributes") {
            if (traceRequests().size == 1) delay(1_700)
            null
        }
        var choicesAt = -1L
        val routes = Router(panel, { locale }) { "" }.routes(
            listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(), findMore = { true },
            awaitShown = {
                delay(50)
                shown = true
            },
            onReady = {},
            onProgress = { if (it.size == 3) choicesAt = testScheduler.currentTime },
        )
        assertEquals(50L, choicesAt)
        assertEquals(1_700L, testScheduler.currentTime)
        assertEquals(listOf("r0", "r1", "r2"), routes.map { it.id })
    }

    @Test
    fun `stalled probes cannot hold up the primary details or extend the preview budget`() = runTest {
        answerGeisingen()
        val shown = mutableListOf<Route>()
        http.on("/api/route/trace_attributes") {
            delay(1_700)
            ok("""{"edges":[{"names":["B 312"],"length":36}]}""")
        }
        http.on("/api/route/route") { request ->
            if (request.json["exclude_locations"] != null) {
                // Even if all route slots stall, the name lookup was queued first.
                assertEquals(1, traceRequests().size)
                delay(60_000)
            }
            null
        }
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(),
            findMore = { true }, withinMs = 4_000,
            onReady = { shown += it.single() },
            onProgress = {
                assertEquals(1_700L, testScheduler.currentTime)
                shown += it.single()
            })
        assertEquals(4_000L, testScheduler.currentTime)
        assertEquals(listOf("B312"), routes.single().via)
        assertSame(routes.single(), shown[1])
        assertSame(shown[0].shape, shown[1].shape)
    }

    @Test
    fun `alternatives stay when their road names are late, with the names that came in time`() = runTest {
        answerGeisingen()
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        fun shape(answer: String) = recorded.at(answer, "trip", "legs")!!.jsonArray.single().jsonObject["shape"]
        http.on("/api/route/route") { request ->
            // The probes take their part of the four seconds.
            if (request.json["exclude_locations"] != null) delay(120)
            null
        }
        http.on("/api/route/trace_attributes") { request ->
            if (request.json["encoded_polyline"] == shape("holzelfingen")) awaitCancellation()
            if (request.json["encoded_polyline"] == shape("trochtelfingen")) ok("""{"edges":[{"names":["B 313"],"length":11}]}""") else null
        }
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(), findMore = { true }, withinMs = 4_000)
        assertEquals(4_000L, testScheduler.currentTime)
        assertEquals(listOf("r0", "r1", "r2"), routes.map { it.id })
        assertEquals(listOf(3123.206, 3663.532), routes.drop(1).map { it.timeS })
        assertEquals(listOf("B312", "L387"), routes[1].via) // from its maneuvers
        assertEquals(listOf("B313"), routes[2].via)
        assertEquals(mapOf("B313" to 11_000.0), routes[2].roads)
    }

    @Test
    fun `cancelling an alternative's road names cancels the search for alternatives`() = runTest {
        answerGeisingen()
        val points = listOf(geisingen, reutlingen)
        val routes = router.routes(points, TravelMode.CAR, RouteOptions())
        http.on("/api/route/trace_attributes") { throw CancellationException("server changed") }
        val failure = runCatching { router.moreAlternatives(routes, points, RouteOptions(), withinMs = 4_000) }.exceptionOrNull()
        assertEquals("server changed", (failure as? CancellationException)?.message)
    }

    @Test
    fun `a primary lookup in the last free slot cannot consume the alternatives' deadline`() = runTest {
        answerGeisingen()
        val slot = Semaphore(1)
        val busy = object : Http by http {
            override fun canOverlapAlternatives(probes: Int) = slot.availablePermits > 0
        }
        http.on("/api/route/trace_attributes") {
            val primary = traceRequests().size == 1
            slot.withPermit {
                delay(if (primary) 3_900L else 150L)
                ok("""{"edges":[{"names":["B 313"],"length":10}]}""")
            }
        }
        val routes = Router(busy, { locale }) { "" }.routes(
            listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(), findMore = { true }, withinMs = 4_000,
        )
        assertEquals(listOf("r0", "r1", "r2"), routes.map { it.id })
        assertTrue(routes.all { it.via == listOf("B313") })
        assertEquals(4_200L, testScheduler.currentTime)
    }

    @Test
    fun `asks for no more alternatives with a stop on the way, or with three routes`() = runTest {
        answerGeisingen()
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions())
        val before = routeRequests().size
        val via = LngLat(9.3, 48.4)
        assertEquals(emptyList<Route>(), router.moreAlternatives(routes, listOf(geisingen, via, reutlingen), RouteOptions()))
        assertEquals(emptyList<Route>(), router.moreAlternatives(routes + routes + routes, listOf(geisingen, reutlingen), RouteOptions()))
        assertEquals(before, routeRequests().size)
    }

    private val muensterHbf = LngLat(7.6352, 51.9566)
    private val schloss = LngLat(7.613, 51.9636)
    private val muenster = fixtureJson("route/muenster-bicycle-alternatives.json")

    /** Münster Hbf → Schloss by bike as recorded: one route, the spots and the weighed answers. */
    private fun answerMuenster() {
        http.on("/api/route/route") { request ->
            val spot = request.json["exclude_locations"]?.jsonArray?.single()
            val useRoads = request.json.at("costing_options", "bicycle", "use_roads")?.jsonPrimitive?.doubleOrNull
            val entry = when {
                spot != null -> muenster["spots"]!!.jsonArray.map { it.jsonObject }
                    .single { it["exclude_locations"]!!.jsonArray.single() == spot }
                useRoads != null -> muenster["weighed"]!!.jsonArray.map { it.jsonObject }
                    .single { it.at("weights", "use_roads")?.jsonPrimitive?.doubleOrNull == useRoads }
                else -> muenster
            }
            ok("""{"trip":${entry["trip"]}}""")
        }
    }

    @Test
    fun `finds bike alternatives with the spots and along main roads and quiet ways`() = runTest {
        answerMuenster()
        // Two mode estimates are still running. Only three of the five probes would fit,
        // so wait for the primary label before starting their deadlines.
        val busy = object : Http by http {
            override fun canOverlapAlternatives(probes: Int) = probes <= 3
        }
        http.on("/api/route/trace_attributes") { delay(150); null }
        val routes = Router(busy, { locale }) { "" }.routes(
            listOf(muensterHbf, schloss), TravelMode.BIKE, RouteOptions(), findMore = { true },
            onReady = { assertEquals(1, it.size) },
        )
        assertEquals(300L, testScheduler.currentTime)
        val more = routes.drop(1)

        // along main roads (Ludgeristraße), then the quiet way (Hafenstraße): as the web app finds
        assertEquals(listOf("r1", "r2"), more.map { it.id })
        val weighed = muenster["weighed"]!!.jsonArray.map { it.jsonObject.at("trip", "summary", "length")!!.jsonPrimitive.double * 1000 }
        weighed.zip(more).forEach { (m, route) -> assertEquals(m, route.lengthM, 1.0) }
        val asked = routeRequests().drop(1)
        // three spots and two weighings: no time, no alternates, with the heights
        assertEquals(5, asked.size)
        assertEquals(3, asked.count { it.json["exclude_locations"] != null })
        for (request in asked) {
            assertNull(request.json["date_time"])
            assertNull(request.json["alternates"])
            assertEquals("30", request.json["elevation_interval"].text)
        }
        // the bike chosen stays: a city bike along main roads
        val mainRoads = asked.single { it.json.at("costing_options", "bicycle", "use_roads")?.jsonPrimitive?.doubleOrNull == 1.0 }
        assertEquals("Hybrid", mainRoads.json.at("costing_options", "bicycle", "bicycle_type").text)
        assertEquals("0.5", mainRoads.json.at("costing_options", "bicycle", "use_ferry").text)
    }

    /** The searches of a bike trip with its alternatives. */
    private suspend fun bikeTrip(to: LngLat): List<Request> {
        http.requests.clear()
        answerMuenster()
        val waypoints = listOf(muensterHbf, to)
        // as the app asks: the alternatives start while the road names are still looked up
        assertEquals(3, router.routes(waypoints, TravelMode.BIKE, RouteOptions(), findMore = { true }).size)
        assertEquals(6, routeRequests().size)
        assertTrue(traceRequests().isNotEmpty())
        assertTrue(traceRequests().none { it.background })
        return routeRequests()
    }

    @Test
    fun `a long ride's extra searches leave the router to others, not the ride itself`() = runTest {
        // Münster → Köln, 130 km (answered with the short ride: only the distance asked counts)
        val asked = bikeTrip(dom)
        assertFalse(asked.first().background)
        assertEquals(List(5) { "background-far" }, asked.drop(1).map { it.lane })
        assertTrue(bikeTrip(schloss).none { it.background })
    }

    @Test
    fun `a long ride somebody waits for never queues - a place card's time, a new route while riding`() = runTest {
        answerMuenster()
        router.placeDuration(muensterHbf, dom, TravelMode.BIKE, RouteOptions())
        router.liveRoute(listOf(muensterHbf, dom), TravelMode.BIKE, RouteOptions(), "live")
        router.liveRoute(listOf(muensterHbf, dom), TravelMode.BIKE, RouteOptions(), "live", reroute = true)
        assertEquals(listOf(false, false, false), routeRequests().map { it.background })
    }

    /** A trip with steps on its second maneuver. */
    private fun stepped(trip: JsonObject): JsonObject {
        val legs = trip["legs"]!!.jsonArray
        val leg = legs[0].jsonObject
        val maneuvers = leg["maneuvers"]!!.jsonArray.toMutableList()
        maneuvers[1] = JsonObject(maneuvers[1].jsonObject + ("type" to JsonPrimitive(40)))
        val first = JsonObject(leg + ("maneuvers" to JsonArray(maneuvers)))
        return JsonObject(trip + ("legs" to JsonArray(listOf(first) + legs.drop(1))))
    }

    /** The recorded Münster trips as walks; [main] answers the requests without weights. */
    private fun answerMuensterWalk(main: JsonObject) {
        val canRead = main == muenster["trip"]
        http.on("/api/route/route") { request ->
            val factor = request.json.at("costing_options", "pedestrian", "walkway_factor")?.jsonPrimitive?.doubleOrNull
            val weighed = muenster["weighed"]!!.jsonArray.map { it.jsonObject["trip"]!!.jsonObject }
            when {
                // favouring footpaths: step-free; favouring sidewalks: over steps
                factor == 0.6 -> ok("""{"trip":${weighed[0]}}""")
                request.json.at("costing_options", "pedestrian", "sidewalk_factor").text == "0.6" -> ok("""{"trip":${stepped(weighed[1])}}""")
                // a spot left out (the route has no steps to go round): an answer that can't be read
                request.json["exclude_locations"] != null && canRead -> ok("""{"trip":{}}""")
                else -> ok("""{"trip":$main}""")
            }
        }
    }

    @Test
    fun `a wheelchair walk drops alternatives over steps, and answers that can't be read leave the others`() = runTest {
        answerMuensterWalk(muenster["trip"]!!.jsonObject)
        val options = RouteOptions(wheelchair = true)
        val routes = router.routes(listOf(muensterHbf, schloss), TravelMode.WALK, options)
        assertEquals(1, routes.size)
        val more = router.moreAlternatives(routes, listOf(muensterHbf, schloss), options)

        assertEquals(listOf("r1"), more.map { it.id })
        val footpaths = muenster["weighed"]!!.jsonArray[0].jsonObject.at("trip", "summary", "length")!!.jsonPrimitive.double * 1000
        assertEquals(footpaths, more.single().lengthM, 1.0)
        // weighed another way, still in a wheelchair, with the heights
        val asked = routeRequests().drop(1)
        val weighed = asked.single { it.json.at("costing_options", "pedestrian", "walkway_factor")?.jsonPrimitive?.doubleOrNull == 0.6 }
        assertEquals("wheelchair", weighed.json.at("costing_options", "pedestrian", "type").text)
        for (request in asked) assertNotNull(request.json["elevation_interval"])
    }

    @Test
    fun `a wheelchair walk asks for no alternatives when the route can't go round its steps`() = runTest {
        answerMuensterWalk(stepped(muenster["trip"]!!.jsonObject))
        val options = RouteOptions(wheelchair = true)
        val routes = router.routes(listOf(muensterHbf, schloss), TravelMode.WALK, options)
        assertEquals(1, routes.size)
        // the tries round the steps, with the heights of the route shown instead
        // the three tries round the steps (withoutSteps): no spot left out, no weighing
        val tries = routeRequests().drop(1)
        assertEquals(3, tries.size)
        for (request in tries) {
            assertNotNull(request.json["exclude_locations"])
            assertNotNull(request.json["elevation_interval"])
        }
        assertEquals(emptyList<Route>(), router.moreAlternatives(routes, listOf(muensterHbf, schloss), options))
        assertEquals(1 + tries.size, routeRequests().size)
    }

    // 150 km from Cologne and 215 km from Münster in a straight line
    private val frankfurt = LngLat(8.6821, 50.1109)

    /** Whether the request may take 45 s: the opened route, or one nobody waits for (OkHttpApi `clientFor`). */
    private suspend fun longerDeadline() = currentCoroutineContext().let { it[SlowSearch] != null || it[BackgroundSearch] != null }

    @Test
    fun `the tabs' times of a far trip get the longer deadline by bike and on foot, not by car or nearby`() = runTest {
        val slow = ArrayList<Pair<String, Boolean>>()
        http.on("/api/route/route") { request ->
            slow += request.json["costing"].text!! to longerDeadline()
            ok(summary)
        }
        router.modeDurations(listOf(dom, frankfurt), RouteOptions(), skip = null)
        assertEquals(setOf("auto" to false, "bicycle" to true, "pedestrian" to true), slow.toSet())
        slow.clear()
        // 34 km: a lost connection shows as soon as ever
        router.modeDurations(listOf(dom, duesseldorf), RouteOptions(), skip = null)
        assertEquals(setOf("auto" to false, "bicycle" to false, "pedestrian" to false), slow.toSet())
    }

    @Test
    fun `the opened route of a far ride gets the longer deadline, and its extra alternatives too`() = runTest {
        answerMuenster()
        val slow = ArrayList<Boolean>()
        http.on("/api/route/route") {
            slow += longerDeadline()
            null
        }
        val routes = router.routes(listOf(muensterHbf, frankfurt), TravelMode.BIKE, RouteOptions())
        assertEquals(listOf(true), slow)
        router.moreAlternatives(routes, listOf(muensterHbf, frankfurt), RouteOptions())
        assertEquals(List(6) { true }, slow)
        slow.clear()
        router.routes(listOf(muensterHbf, schloss), TravelMode.BIKE, RouteOptions())
        assertEquals(listOf(false), slow)
    }

    @Test
    fun `gives up on the alternatives after the time a caller waits`() = runTest {
        answerGeisingen()
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions())
        // the extra requests stall (a connection gone just after the route came)
        http.on("/api/route/route") { request ->
            if (request.json["exclude_locations"] != null) {
                delay(60_000)
                null
            } else null
        }
        val start = testScheduler.currentTime
        assertEquals(emptyList<Route>(), router.moreAlternatives(routes, listOf(geisingen, reutlingen), RouteOptions(), withinMs = 4_000))
        assertEquals(4_000, testScheduler.currentTime - start)
    }

    @Test
    fun `offers no alternatives when the extra requests fail`() = runTest {
        answerGeisingen()
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions())
        http.on("/api/route/route") { request -> if (request.json["exclude_locations"] != null) error(171) else null }
        assertEquals(emptyList<Route>(), router.moreAlternatives(routes, listOf(geisingen, reutlingen), RouteOptions()))
    }

    @Test
    fun `an extra answer without a line is no alternative, and no failure`() = runTest {
        answerGeisingen()
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions())
        http.on("/api/route/route") { request ->
            if (request.json["exclude_locations"] != null) {
                ok("""{"trip":{"legs":[],"summary":{"length":0,"time":0}}}""")
            } else {
                null
            }
        }
        assertEquals(emptyList<Route>(), router.moreAlternatives(routes, listOf(geisingen, reutlingen), RouteOptions()))
    }

    @Test
    fun `an extra answer without a time is no alternative`() = runTest {
        answerGeisingen()
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions())
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        val holzelfingen = recorded["holzelfingen"]!!.jsonObject
        val trip = holzelfingen["trip"]!!.jsonObject
        val untimed = JsonObject(trip + ("summary" to JsonObject(trip["summary"]!!.jsonObject - "time")))
        http.on("/api/route/route") { request ->
            val spot = request.json["exclude_locations"]?.jsonArray?.single()
            if (spot != null && spot == holzelfingen["exclude_locations"]?.jsonArray?.single()) ok("""{"trip":$untimed}""") else null
        }
        val more = router.moreAlternatives(routes, listOf(geisingen, reutlingen), RouteOptions())
        assertEquals(listOf(3663.532), more.map { it.timeS }) // only the way over Trochtelfingen
    }

    @Test
    fun `reads a car route with its turns, signs and totals`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).single()

        assertEquals("r0", route.id)
        assertEquals(TravelMode.CAR, route.mode)
        assertEquals(7_736.0, route.lengthM, 1e-6)
        assertEquals(1_111.707, route.timeS, 1e-9)
        assertFalse(route.hasToll || route.hasHighway || route.hasFerry)
        assertEquals(273, route.shape.size)
        assertEquals(LngLat(6.918302, 50.951226), route.shape.first())
        assertEquals(11, route.maneuvers.size)

        val exit = route.maneuvers[3]
        assertEquals(20, exit.type)
        assertEquals("Take the A 4/A 3 exit toward Zoobrücke/Zentrum.", exit.instruction)
        assertEquals("Take the A 4 exit.", exit.verbalAlert)
        assertEquals("Take the A 4, A 3 exit toward Zoobrücke, Zentrum.", exit.verbalPre)
        assertEquals(listOf("K 4"), exit.streetNames)
        assertEquals(1_158.0, exit.lengthM, 1e-6)
        assertEquals(147.877, exit.timeS, 1e-9)
        assertEquals(61, exit.beginShapeIndex)
        assertEquals(83, exit.endShapeIndex)
        assertEquals(ManeuverSign(branch = listOf("A 4", "A 3"), toward = listOf("Zoobrücke", "Zentrum")), exit.sign)
        assertNull(exit.stop)
        // a sign without anything on it is no sign
        assertNull(route.maneuvers[4].sign)
        assertNull(route.maneuvers[0].sign)
        assertNull(route.maneuvers[0].verbalAlert)
        assertTrue(route.maneuvers.last().isArrival)
        assertFalse(exit.isArrival)
    }

    @Test
    fun `labels a route with the roads it runs on, not with the streets its turns are named after`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        http.on("/api/route/trace_attributes") { ok(fixture("trace/koeln-car-names.json")) }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).single()

        // 2.0 km of the B 55a (Zoobrücke) and 2.0 km of the L 100: by road number where a road has one
        assertEquals(listOf("B55a", "L100"), route.via)
        val trace = traceRequests().single()
        assertEquals(listOf("edge.names", "edge.length"), trace.wants())
        assertEquals("include", trace.json.at("filters", "action").text)
        assertEquals("walk_or_snap", trace.json["shape_match"].text)
        assertEquals("auto", trace.json["costing"].text)
        // the route's own shape, as Valhalla sent it
        assertEquals(route.shape, decodePolyline(trace.json["encoded_polyline"].text!!, 6))
    }

    @Test
    fun `keeps the labels of the turns when the roads can't be looked up`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        http.on("/api/route/trace_attributes") { throw ApiException("timeout") }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).single()
        // written like the labels from the roads: "K 4" → "K4"
        assertEquals(listOf("Innere Kanalstraße", "K4"), route.via)
    }

    @Test
    fun `gives the alternatives too, and the time without traffic for the best route only`() = runTest {
        http.on("/api/route/route") { request ->
            if (request.live) ok(fixture("route/koeln-duesseldorf-alternatives.json"))
            // without live traffic the trip takes 33 min 20
            else ok(withTripTime(fixture("route/koeln-duesseldorf-alternatives.json"), 2_000.0))
        }
        val routes = router.routes(listOf(ehrenfeld, duesseldorf), TravelMode.CAR, RouteOptions())

        assertEquals(listOf("r0", "r1", "r2"), routes.map { it.id })
        assertEquals(listOf(40_647.0, 40_089.0, 53_190.0), routes.map { Math.round(it.lengthM).toDouble() })
        assertEquals(listOf(2_299.786, 2_698.216, 2_889.727), routes.map { it.timeS })
        assertTrue(routes.all { it.hasHighway && !it.hasToll && !it.hasFerry })
        assertEquals(listOf(647, 899, 896), routes.map { it.shape.size })
        assertEquals(listOf("A57", "B1"), routes[0].via)
        assertEquals(listOf("A3", "A46"), routes[2].via)

        assertEquals(listOf(2_000.0, null, null), routes.map { it.baselineTimeS })
        // 5 min slower than usual
        assertEquals(299.786, routes[0].trafficDelayS!!, 1e-6)
        assertNull(routes[1].trafficDelayS)
        // the roads of each of the three were asked for
        assertEquals(3, traceRequests().size)
    }

    @Test
    fun `a slower choice counts only traffic on its own roads`() = runTest {
        val main = routeFixture("route/koeln-car.json").copy(timeS = 1_200.0, baselineTimeS = 1_080.0)
        val other = main.copy(id = "r1", timeS = 1_500.0, shape = listOf(dom, messe), baselineTimeS = null)
        var usual = 1_500
        val trace = "/api/route/trace_route"
        http.on(trace) { ok("""{"trip":{"summary":{"time":$usual}}}""") }
        suspend fun compare(choice: Route) = router.alternativeWithoutTrafficS(listOf(main, choice), 1, RouteOptions())
        assertNull(compare(other.copy(speedIncomplete = true)))
        assertNull(compare(other.copy(trafficIncomplete = true)))
        assertTrue(http.to(trace).isEmpty())
        assertEquals(1_500.0, compare(other))
        val asked = http.to(trace).single()
        assertFalse(asked.live)
        assertEquals(dom, decodePolyline(asked.json["encoded_polyline"].text!!, 6).first())
        usual = 1_320
        assertEquals(1_320.0, compare(other))
        // Only a fastest alternative counts a detour from the usual way as well.
        val fastest = other.copy(timeS = 1_140.0)
        assertEquals(1_080.0, compare(fastest))
        usual = 900
        assertEquals(900.0, compare(fastest))
        http.on(trace) { ok("""{"trip":{"summary":{"time":30}},"alternates":[{}]}""") }
        assertNull(compare(other))
    }

    @Test
    fun `a delay under a minute is not worth saying`() {
        val route = routeFixture("route/koeln-car.json")
        assertNull(route.trafficDelayS)
        assertNull(route.copy(baselineTimeS = route.timeS).trafficDelayS)
        assertNull(route.copy(baselineTimeS = route.timeS - 59).trafficDelayS)
        assertEquals(60.0, route.copy(baselineTimeS = route.timeS - 60).trafficDelayS!!, 1e-9)
        // faster than usual is no delay
        assertNull(route.copy(baselineTimeS = route.timeS + 300).trafficDelayS)
    }

    @Test
    fun `the route comes back when the request without live traffic fails`() = runTest {
        val failures = listOf<suspend () -> HttpResponse>(
            { throw ApiException("timeout") },
            { error(171) },
            { ok("<html>") },
            { ok("""{"trip":{}}""") },
            { ok("""{"trip":{"summary":{"length":2,"time":30}}}""") },
            { ok(summary.replace("450", "\"450\"")) },
            { ok(summary.replace("??okhB?", "??")) },
            { ok(withTripTime(fixture("route/koeln-car.json"), -1.0)) },
        )
        for (broken in failures) {
            val http = FakeHttp()
            http.on("/api/route/route") { request -> if (request.live) ok(fixture("route/koeln-car.json")) else broken() }
            val route = Router(http, { "en-US" }) { "" }.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).single()
            assertNull(route.baselineTimeS)
            assertEquals(7_736.0, route.lengthM, 1e-6)
        }
    }

    @Test
    fun `the driver's options go into the request`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidTolls = true, avoidHighways = true, avoidFerries = true))
        for (request in routeRequests()) {
            for (use in listOf("use_ferry", "use_tolls", "use_highways")) {
                assertEquals("0.0", request.json.at("costing_options", "auto", use).text)
            }
        }
    }

    @Test
    fun `the vehicle picks the costing, for the route and what is asked about it after`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        for ((vehicle, costing) in listOf(Vehicle.MOTORCYCLE to "motorcycle", Vehicle.SCOOTER to "motor_scooter", Vehicle.TRUCK to "truck")) {
            http.requests.clear()
            val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(vehicle = vehicle)).first()
            assertTrue(routeRequests().all { it.json["costing"].text == costing && it.json.at("costing_options", costing, "use_tolls") != null })
            assertEquals(costing, route.costing)
            assertEquals(costing, traceRequests().first().json["costing"].text)
            // live traffic is a road's, whatever drives on it
            assertTrue(routeRequests().any { it.live })
        }
    }

    @Test
    fun `a truck needs valid dimensions before asking for a route`() = runTest {
        val options = RouteOptions(vehicle = Vehicle.TRUCK, truckHeightM = 3.8, truckWeightT = 60.0, eco = true)
        val truck = costingOptions(TravelMode.CAR, options, live = true)
        assertEquals("3.8", truck.at("truck", "height").text)
        assertEquals("60.0", truck.at("truck", "weight").text)
        // fuel-saving is for cars: a truck has its own speed
        assertNull(truck.at("truck", "top_speed"))
        for (invalid in listOf(options.copy(truckHeightM = null), options.copy(truckWeightT = 90.0))) {
            failure { router.routes(listOf(berlinHbf, potsdamHbf), TravelMode.CAR, invalid) }
        }
        assertTrue(http.requests.isEmpty())
        assertNull(costingOptions(TravelMode.CAR, RouteOptions(truckHeightM = 3.0), live = true).at("auto", "height"))
    }

    // Berlin Hbf snaps to its car park (2 m high) and a closed forecourt: no way out for a truck
    private val berlinHbf = LngLat(13.369545, 52.525083)
    private val potsdamHbf = LngLat(13.066642, 52.39167)

    /** The stops (their indexes) asked on a road nearby: never in a tunnel under the place or on a motorway beside it. */
    private val Request.nearby
        get() = json["locations"]!!.jsonArray.mapIndexedNotNull { i, at ->
            val filter = at.jsonObject["search_filter"]?.toString()
            if (at.jsonObject["radius"] == null) {
                assertEquals("""{"exclude_ferry":true}""", filter)
                return@mapIndexedNotNull null
            }
            assertEquals("150", at.jsonObject["radius"].text)
            assertEquals("""{"exclude_ferry":true,"exclude_tunnel":true,"exclude_ramp":true,"max_road_class":"primary"}""", filter)
            i
        }
    private val Request.timed get() = json["date_time"] != null

    /**
     * "No path" unless `finds` says the request finds one; the requests with live traffic (those
     * without are the comparison, and the search for the stops to put on a road nearby).
     */
    private fun answerNoPath(finds: (Request) -> Boolean): () -> List<Pair<Boolean, List<Int>>> {
        http.requests.clear()
        http.on("/api/route/route") { r -> if (finds(r)) ok(fixture("route/koeln-car.json")) else error(442) }
        return { routeRequests().filter { it.live }.map { it.timed to it.nearby } }
    }

    @Test
    fun `a truck's stop that only low or closed roads lead to starts and ends on a road nearby`() = runTest {
        val asked = answerNoPath { it.nearby.size == 2 }
        val route = router.routes(listOf(berlinHbf, potsdamHbf), TravelMode.CAR, RouteOptions(vehicle = Vehicle.TRUCK)).first()
        assertFalse(route.timeRestricted)
        // (timed, nearby)
        assertEquals(listOf(true to emptyList(), true to listOf(0, 1)), asked())
    }

    @Test
    fun `a truck tries nearby before the route outside a pedestrian zone's hours, then both`() = runTest {
        val asked = answerNoPath { it.nearby.size == 2 && !it.timed }
        val route = router.routes(listOf(berlinHbf, potsdamHbf), TravelMode.CAR, RouteOptions(vehicle = Vehicle.TRUCK)).first()
        assertTrue(route.timeRestricted)
        assertFalse(route.passesClosure)
        val none = emptyList<Int>()
        val both = listOf(0, 1)
        // (the last pair: through live closures)
        assertEquals(listOf(true to none, true to both, false to none, false to both, true to none, true to both), asked())
        assertEquals(listOf(false, false, false, false, true, true), routeRequests().filter { it.live }.map { it.through })
    }

    // The car's only road to the Stephansdom in Vienna is a driveway 1.5 m high
    private val suedtiroler = LngLat(16.376, 48.185)
    private val stephansdom = LngLat(16.37385, 48.20817)
    private val westbahnhof = LngLat(16.3371, 48.1966)

    @Test
    fun `a car goes to a road nearby where no car ever gets to the stop, and only there`() = runTest {
        for ((stops, unreachable) in listOf(
            listOf(suedtiroler, stephansdom) to listOf(1),
            listOf(stephansdom, suedtiroler) to listOf(0),
            listOf(suedtiroler, stephansdom, westbahnhof) to listOf(1),
            listOf(stephansdom, suedtiroler, stephansdom) to listOf(0, 2),
        )) {
            val asked = answerNoPath { it.nearby.containsAll(unreachable) }
            val route = router.routes(stops, TravelMode.CAR, RouteOptions()).first()
            assertFalse(route.timeRestricted)
            assertFalse(route.passesClosure)
            // (the recorded answer is far from these stops: the last one asks if a closure is why)
            assertEquals(listOf(true to emptyList(), false to emptyList(), true to unreachable, true to unreachable), asked())
            assertEquals(listOf(false, false, false, true), routeRequests().filter { it.live }.map { it.through })
            assertEquals(unreachable, route.nearbyStops)
            // a reroute as well
            assertEquals(unreachable, router.liveRoute(stops, TravelMode.CAR, RouteOptions(), "live-1").nearbyStops)
        }
    }

    @Test
    fun `a car finds no route when no road nearby has a way either`() = runTest {
        val asked = answerNoPath { false }
        assertTrue(failure { router.routes(listOf(suedtiroler, stephansdom), TravelMode.CAR, RouteOptions()) }.noRoute)
        assertEquals(listOf(true to emptyList(), false to emptyList<Int>()), asked())
    }

    @Test
    fun `a stop that is only closed now stays, with its note, also beside one no car gets to`() = runTest {
        // the start in a pedestrian zone closed at this hour
        val asked = answerNoPath { 1 in it.nearby && (!it.timed || 0 in it.nearby) }
        assertTrue(router.routes(listOf(suedtiroler, stephansdom), TravelMode.CAR, RouteOptions()).first().timeRestricted)
        assertTrue(asked().none { 0 in it.second })
        // the start behind a live closure
        answerNoPath { 1 in it.nearby && (!it.timed || it.through || 0 in it.nearby) }
        assertTrue(router.routes(listOf(suedtiroler, stephansdom), TravelMode.CAR, RouteOptions()).first().passesClosure)
    }

    @Test
    fun `a lost connection while asking again moves no stop and is not 'no route'`() = runTest {
        val asked = answerNoPath {
            if (!it.timed && it.nearby.isEmpty()) throw ApiException("no connection")
            it.nearby.isNotEmpty()
        }
        assertFalse(failure { router.routes(listOf(suedtiroler, stephansdom), TravelMode.CAR, RouteOptions()) }.noRoute)
        assertTrue(asked().all { it.second.isEmpty() })
    }

    @Test
    fun `alternatives go from and to the same roads nearby`() = runTest {
        answerNoPath { 1 in it.nearby }
        val stops = listOf(suedtiroler, stephansdom)
        router.moreAlternatives(router.routes(stops, TravelMode.CAR, RouteOptions()), stops, RouteOptions())
        val alternatives = routeRequests().filter { it.json["exclude_locations"] != null }
        assertTrue(alternatives.isNotEmpty())
        assertTrue(alternatives.all { it.timed && it.nearby == listOf(1) })
    }

    @Test
    fun `fuel-saving plans at no more than 100 km per hour`() {
        assertEquals("100", costingOptions(TravelMode.CAR, RouteOptions(eco = true), live = true).at("auto", "top_speed").text)
        assertEquals("100", costingOptions(TravelMode.CAR, RouteOptions(eco = true, vehicle = Vehicle.MOTORCYCLE), live = true).at("motorcycle", "top_speed").text)
        assertNull(costingOptions(TravelMode.CAR, RouteOptions(eco = true, vehicle = Vehicle.SCOOTER), live = true).at("motor_scooter", "top_speed"))
        assertNull(costingOptions(TravelMode.CAR, RouteOptions(), live = true).at("auto", "top_speed"))
    }

    @Test
    fun `walks and hikes favour footways, only a hike raises the SAC limit`() {
        val hike = RouteOptions(walkType = WalkType.HIKE, hikeDifficulty = 4)
        assertEquals(
            """{"pedestrian":{"use_ferry":0.5,"walkway_factor":0.75,"sidewalk_factor":0.85,"use_tracks":0.8,"max_hiking_difficulty":4,"use_hills":0.8}}""",
            costingOptions(TravelMode.WALK, hike, live = false).toString(),
        )
        assertEquals("""{"pedestrian":{"use_ferry":0.5,"walkway_factor":0.75,"sidewalk_factor":0.85,"use_tracks":0.8}}""", costingOptions(TravelMode.WALK, RouteOptions(), live = false).toString())
        // the wheelchair wins: no mountain paths in a wheelchair
        assertEquals(
            """{"pedestrian":{"use_ferry":0.5,"type":"wheelchair"}}""",
            costingOptions(TravelMode.WALK, hike.copy(wheelchair = true), live = false).toString(),
        )
    }

    @Test
    fun `the kind of bike sets its type and speed, as the web app's`() {
        fun bike(type: BikeType) = costingOptions(TravelMode.BIKE, RouteOptions(bikeType = type), live = false).toString()
        assertEquals("""{"bicycle":{"use_ferry":0.5,"bicycle_type":"Hybrid"}}""", bike(BikeType.CITY))
        assertEquals("""{"bicycle":{"use_ferry":0.5,"bicycle_type":"Road","use_roads":0.6}}""", bike(BikeType.ROAD))
        assertEquals("""{"bicycle":{"use_ferry":0.5,"bicycle_type":"Mountain","avoid_bad_surfaces":0.0}}""", bike(BikeType.MOUNTAIN))
        assertEquals("""{"bicycle":{"use_ferry":0.5,"bicycle_type":"Hybrid","cycling_speed":22,"use_hills":0.8}}""", bike(BikeType.EBIKE))
        // the vehicle is the car tab's: a bike stays a bike
        assertEquals("bicycle", costingFor(TravelMode.BIKE, RouteOptions(vehicle = Vehicle.TRUCK)))
    }

    @Test
    fun `a wheelchair route goes round steps it was given, and drops alternatives with steps`() = runTest {
        var calls = 0
        http.on("/api/route/route") { if (calls++ == 0) ok(fixture("route/koeln-walk-de.json")) else ok(fixture("route/koeln-bike.json")) }
        val routes = router.routes(listOf(dom, rheinpark), TravelMode.WALK, RouteOptions(wheelchair = true))

        val (first, again) = routeRequests()
        assertEquals("""{"pedestrian":{"use_ferry":0.5,"type":"wheelchair"}}""", first.json["costing_options"].toString())
        assertNull(first.json["exclude_locations"])
        // the spot of the steps (where the first maneuver begins) is left out the second time
        val steps = decodePolyline((fixtureJson("route/koeln-walk-de.json").at("trip", "legs")!!.jsonArray[0] as kotlinx.serialization.json.JsonObject).at("shape").text!!, 6)[0]
        assertEquals("""[{"lon":${steps.lon},"lat":${steps.lat}}]""", again.json["exclude_locations"].toString())
        assertEquals(1, routes.size)
        assertFalse(hasSteps(routes[0]))
    }

    @Test
    fun `a wheelchair walk can leave beside the steps but cannot move the trip or hide a warning`() = runTest {
        val options = RouteOptions(wheelchair = true)
        val start = dom.copy(lat = dom.lat - 0.00003)
        val lift = dom.copy(lat = dom.lat - 0.00004)
        fun walk(from: LngLat, type: Int, to: LngLat = rheinpark): HttpResponse {
            val shape = JsonPrimitive(encodePolyline(listOf(from, hauptbahnhof, to), 6))
            return ok("""{"trip":{"summary":{"length":2,"time":1800},"legs":[{"shape":$shape,"maneuvers":[
                {"type":$type,"instruction":"Change floors.","begin_shape_index":0,"end_shape_index":1},
                {"type":8,"instruction":"Continue.","begin_shape_index":1,"end_shape_index":2},
                {"type":4,"instruction":"Arrive.","begin_shape_index":2,"end_shape_index":2}]}]}}""")
        }
        val steps = walk(start, 40)
        var excluded = error(442)
        var nearby = walk(lift, 39)
        http.on("/api/route/route") { request ->
            when {
                request.json["locations"]!!.jsonArray.any { "radius" in it.jsonObject } -> nearby
                "exclude_locations" in request.json -> excluded
                else -> steps
            }
        }
        suspend fun route(): Route {
            http.requests.clear()
            return router.routes(listOf(dom, rheinpark), TravelMode.WALK, options, findMore = { true }).single()
        }
        val found = route()
        assertFalse(hasSteps(found))
        assertEquals(listOf(0), found.wheelchairEnds)
        val (first, again, retry) = routeRequests().map { it.json }
        assertEquals(3, routeRequests().size)
        assertEquals(first["locations"], again["locations"])
        val stops = first["locations"]!!.jsonArray
        assertEquals(JsonObject(stops.first().jsonObject + ("radius" to JsonPrimitive(5))), retry["locations"]!!.jsonArray.first())
        assertEquals(stops.last(), retry["locations"]!!.jsonArray.last())
        assertEquals(again["exclude_locations"], retry["exclude_locations"])
        assertEquals("wheelchair", retry.at("costing_options", "pedestrian", "type").text)
        assertEquals(0.0, retry.at("costing_options", "pedestrian", "elevator_penalty")!!.jsonPrimitive.double, 0.0)

        val refusedPaths = listOf(
            walk(lift, 41),
            walk(start.copy(lat = start.lat - 0.00003), 39), // near the old start but over 5 m from the pin
            walk(dom.copy(lat = dom.lat + 0.00003), 39), // near the pin but over 5 m from the old start
            walk(lift, 39, messe),
            ok(straight(listOf(lift, rheinpark))),
        )
        for (refused in refusedPaths) {
            nearby = refused
            val original = route()
            assertTrue(hasSteps(original))
            assertTrue(original.wheelchairEnds.isEmpty())
            assertEquals(start.lat, original.shape.first().lat, 0.000001)
        }
        excluded = HttpResponse(503, "{}")
        assertTrue(hasSteps(route()))
        assertEquals(2, routeRequests().size)
    }

    @Test
    fun `place time asks only for the chosen mode and never retries through a closure`() = runTest {
        http.on("/api/route/route") { ok(straight(listOf(dom, rheinpark))) }
        assertEquals(450.0, router.placeDuration(dom, rheinpark, TravelMode.CAR, RouteOptions()))
        val request = routeRequests().single().json
        assertEquals("auto", request["costing"].text)
        assertEquals("0", request.at("date_time", "type").text)
        assertEquals("none", request["directions_type"].text)
        assertNull(request["alternates"])

        http.on("/api/route/route") { HttpResponse(400, fixture("route/error-442.json")) }
        assertNull(router.placeDuration(dom, rheinpark, TravelMode.CAR, RouteOptions()))
        assertNull(router.placeDuration(dom, LngLat(13.4, 52.52), TravelMode.WALK, RouteOptions()))
        assertEquals(2, routeRequests().size)
    }

    @Test
    fun `place time omits a walk that falls short or has steps for a wheelchair`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-walk-de.json")) }
        assertNotNull(router.placeDuration(dom, rheinpark, TravelMode.WALK, RouteOptions()))
        assertNull(router.placeDuration(dom, messe, TravelMode.WALK, RouteOptions()))
        assertNull(router.placeDuration(dom, rheinpark, TravelMode.WALK, RouteOptions(wheelchair = true)))
        assertNull(routeRequests().last().json["directions_type"])
    }

    @Test
    fun `the other modes' times for the tabs, none where a mode has no route`() = runTest {
        http.on("/api/route/route") { r ->
            if (r.body!!.contains("\"costing\":\"bicycle\"")) HttpResponse(400, fixture("route/error-442.json")) else ok(fixture("route/koeln-walk-de.json"))
        }
        val times = router.modeDurations(listOf(dom, rheinpark), RouteOptions(), skip = TravelMode.CAR)
        assertEquals(setOf(TravelMode.BIKE, TravelMode.WALK), times.keys)
        assertNull(times[TravelMode.BIKE])
        assertEquals(fixtureJson("route/koeln-walk-de.json").at("trip", "summary", "time").text!!.toDouble(), times[TravelMode.WALK]!!.seconds, 0.0)
        assertEquals(2, routeRequests().size)
        assertTrue(routeRequests().all { it.json["directions_type"].text == "none" })
        assertTrue(routeRequests().none { it.background })
        // 140 km: a walk is asked too. It and the ride leave the router to others, the car's time
        // takes no time to find
        http.requests.clear()
        router.modeDurations(listOf(dom, LngLat(8.9, 50.9)), RouteOptions(), skip = null)
        assertEquals(
            mapOf("auto" to null, "bicycle" to "background-far", "pedestrian" to "background-far"),
            routeRequests().associate { it.json["costing"].text to it.lane },
        )
        // 78 km (Koblenz): a search of a few seconds, with the shorter ones
        http.requests.clear()
        router.modeDurations(listOf(dom, LngLat(7.6, 50.36)), RouteOptions(), skip = TravelMode.CAR)
        assertEquals(listOf("background", "background"), routeRequests().map { it.lane })
        // 480 km (Berlin): too far to walk or cycle, not asked
        http.requests.clear()
        val far = router.modeDurations(listOf(dom, LngLat(13.4, 52.52)), RouteOptions(), skip = null)
        assertNull(far[TravelMode.WALK])
        assertNull(far[TravelMode.BIKE])
        assertTrue(routeRequests().all { it.json["costing"].text == "auto" })
    }

    @Test
    fun `the mode tabs compare each leg with the stop requested even without turns`() = runTest {
        val stops = listOf(dom, rheinpark, messe)
        http.on("/api/route/route") { request ->
            val gap = if (request.json["costing"].text == "auto") 0.003 else 0.001
            ok(straight(listOf(dom, LngLat(rheinpark.lon, rheinpark.lat + gap), messe)))
        }
        val times = router.modeDurations(stops, RouteOptions(), skip = TravelMode.WALK)
        assertEquals(ModeTime(450.0, listOf(1)), times[TravelMode.CAR])
        assertEquals(ModeTime(450.0), times[TravelMode.BIKE])
        assertEquals(2, routeRequests().size)
    }

    @Test
    fun `a failed walk and a drive are reported while the bike is still routing`() = runTest {
        val bike = CompletableDeferred<Unit>()
        http.on("/api/route/route") { request ->
            when (request.json["costing"].text) {
                "bicycle" -> {
                    bike.await()
                    ok(withTripTime(straight(listOf(dom, rheinpark)), 914.5))
                }
                "pedestrian" -> error(154)
                else -> ok(straight(listOf(dom, rheinpark)))
            }
        }
        val seen = mutableListOf<Pair<TravelMode, ModeTime?>>()
        val trip = launch {
            val times = router.modeDurations(listOf(dom, rheinpark), RouteOptions(), skip = null) { mode, time ->
                seen += mode to time
            }
            assertEquals(times, seen.toMap())
        }
        runCurrent()
        assertEquals(mapOf(TravelMode.CAR to ModeTime(450.0), TravelMode.WALK to null), seen.toMap())
        assertEquals(3, routeRequests().size)
        bike.complete(Unit)
        trip.join()
        assertEquals(TravelMode.BIKE to ModeTime(914.5), seen.last())
        assertEquals(3, seen.size)
    }

    @Test
    fun `the mode tabs get summaries except for a car with its own motorway speed`() = runTest {
        val options = RouteOptions(speeds = mapOf(TravelMode.CAR to 180.0, TravelMode.BIKE to 21.0))
        http.on("/api/route/route") { request ->
            if (request.json["costing"].text == "auto") ok(fixture("route/koeln-car.json")) else ok(summary)
        }
        val times = router.modeDurations(listOf(ehrenfeld, messe), options, skip = TravelMode.WALK)
        val (car, bike) = routeRequests().partition { it.json["costing"].text == "auto" }
        assertNull(car.single().json["directions_type"])
        assertNotNull(times[TravelMode.CAR])
        assertEquals("none", bike.single().json["directions_type"].text)
        assertEquals("21.0", bike.single().json.at("costing_options", "bicycle", "cycling_speed").text)
        assertEquals(450.0, times[TravelMode.BIKE]?.seconds)
    }

    @Test
    fun `a reroute in a wheelchair goes round steps too`() = runTest {
        var calls = 0
        http.on("/api/route/route") { if (calls++ == 0) ok(fixture("route/koeln-walk-de.json")) else ok(fixture("route/koeln-bike.json")) }
        val route = router.liveRoute(listOf(dom, rheinpark), TravelMode.WALK, RouteOptions(wheelchair = true), "reroute")
        assertEquals(2, routeRequests().size)
        assertNotNull(routeRequests()[1].json["exclude_locations"])
        assertFalse(hasSteps(route))
    }

    @Test
    fun `no way round the steps keeps the route with them, and says so`() = runTest {
        var calls = 0
        http.on("/api/route/route") { if (calls++ == 0) ok(fixture("route/koeln-walk-de.json")) else error(442) }
        val routes = router.routes(listOf(dom, rheinpark), TravelMode.WALK, RouteOptions(wheelchair = true))
        // the alternatives have steps too: only the best route
        assertEquals(1, routes.size)
        assertTrue(hasSteps(routes[0]))
        // without a wheelchair a walk is asked once
        http.requests.clear()
        calls = 0
        assertEquals(3, router.routes(listOf(dom, rheinpark), TravelMode.WALK, RouteOptions()).size)
        assertEquals(1, routeRequests().size)
    }

    @Test
    fun `optimising to an inaccessible destination uses a nearby road only there and keeps the place`() = runTest {
        val stops = listOf(suedtiroler, LngLat(16.36, 48.215), westbahnhof, stephansdom)
        answerNoPath { 3 in it.nearby }
        http.on("/api/route/optimized_route") {
            if (3 !in it.nearby) error(442)
            else ok("""{"trip":{"locations":[{"original_index":0},{"original_index":2},{"original_index":1},{"original_index":3}]}}""")
        }
        assertEquals(listOf(0, 2, 1, 3), router.optimizeStopOrder(stops, TravelMode.CAR, RouteOptions()))
        val asked = http.to("/api/route/optimized_route")
        assertEquals(listOf(emptyList(), listOf(3)), asked.map { it.nearby })
        val destination = asked.last().json["locations"]!!.jsonArray.last().jsonObject
        assertEquals(stephansdom, LngLat(destination["lon"]!!.jsonPrimitive.double, destination["lat"]!!.jsonPrimitive.double))
        assertTrue(routeRequests().all { !it.timed && !it.live })
    }

    @Test
    fun `optimisation leaves a temporarily closed stop alone`() = runTest {
        answerNoPath { !it.timed && !it.live }
        http.on("/api/route/optimized_route") { error(442) }
        failure { router.optimizeStopOrder(listOf(ehrenfeld, dom, messe, rheinpark), TravelMode.CAR, RouteOptions()) }
        assertTrue(http.to("/api/route/optimized_route").single().nearby.isEmpty())
        assertTrue(routeRequests().single().nearby.isEmpty())
    }

    @Test
    fun `the stops in between are put in the quickest order, start and destination stay`() = runTest {
        http.on("/api/route/optimized_route") {
            ok("""{"trip":{"locations":[{"original_index":0},{"original_index":2},{"original_index":1},{"original_index":3}]}}""")
        }
        val order = router.optimizeStopOrder(listOf(ehrenfeld, dom, messe, rheinpark), TravelMode.CAR, RouteOptions(vehicle = Vehicle.TRUCK))
        assertEquals(listOf(0, 2, 1, 3), order)
        val request = http.to("/api/route/optimized_route").single()
        assertEquals("truck", request.json["costing"].text)
        assertEquals(4, request.json["locations"]!!.jsonArray.size)
        // an answer that leaves out a stop, or none at all, is no order
        http.on("/api/route/optimized_route") { ok("""{"trip":{"locations":[{"original_index":0},{"original_index":3}]}}""") }
        failure { router.optimizeStopOrder(listOf(ehrenfeld, dom, messe, rheinpark), TravelMode.CAR, RouteOptions()) }
        http.on("/api/route/optimized_route") { HttpResponse(400, "{}") }
        failure { router.optimizeStopOrder(listOf(ehrenfeld, dom, messe, rheinpark), TravelMode.CAR, RouteOptions()) }
    }

    @Test
    fun `gives local time in the region, in winter and summer, and rolls over midnight`() {
        fun local(utc: String, at: LngLat = ehrenfeld) = valhallaDateTime(java.time.Instant.parse(utc).toEpochMilli(), zoneAt(at))
        assertEquals("2026-12-01T08:00", local("2026-12-01T07:00:00Z"))
        assertEquals("2026-07-01T09:00", local("2026-07-01T07:00:00Z"))
        assertEquals("2027-01-01T00:00", local("2026-12-31T23:00:00Z"))
        // the clocks of Portugal and Finland, also when they change
        assertEquals("2026-12-01T07:00", local("2026-12-01T07:00:00Z", lisbon))
        assertEquals("2026-12-01T09:00", local("2026-12-01T07:00:00Z", helsinki))
        assertEquals("2027-03-28T00:59", local("2027-03-28T00:59:00Z", lisbon))
        assertEquals("2027-03-28T02:00", local("2027-03-28T01:00:00Z", lisbon))
    }

    private val lisbon = LngLat(-9.14, 38.72)
    private val helsinki = LngLat(24.94, 60.17)

    @Test
    fun `a car trip abroad leaves on the clock at its start and arrives by the one at its end`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        val tampere = LngLat(23.76, 61.5)
        val coimbra = LngLat(-8.42, 40.21)
        suspend fun sent(from: LngLat, to: LngLat, arriveBy: Boolean): Pair<String?, String?> {
            router.routes(listOf(from, to), TravelMode.CAR, RouteOptions(), PlannedTime(ten, arriveBy))
            val body = routeRequests().last().json
            return body.at("date_time", "type").text to body.at("date_time", "value").text
        }
        assertEquals("1" to "2026-12-10T09:00", sent(lisbon, coimbra, false))
        assertEquals("1" to "2026-12-10T10:00", sent(ehrenfeld, messe, false))
        assertEquals("1" to "2026-12-10T11:00", sent(helsinki, tampere, false))
        assertEquals("2" to "2026-12-10T11:00", sent(LngLat(18.07, 59.33), helsinki, true))
        assertEquals("2" to "2026-12-10T10:00", sent(helsinki, LngLat(18.07, 59.33), true))
    }

    @Test
    fun `a piece of the route is timed on the clock where it begins`() {
        fun at(p: LngLat) = departure(ten, 3600.0, p)["value"]!!.text
        assertEquals(listOf("2026-12-10T10:00", "2026-12-10T11:00", "2026-12-10T12:00"), listOf(lisbon, ehrenfeld, helsinki).map(::at))
    }

    @Test
    fun `takes spots along a closed stretch with its driving direction`() {
        val line = org.openwebmap.app.core.model.EventGeometry.Line(List(5) { LngLat(7 + it * 0.001, 51.0) })
        val spots = closureSpots(line)
        assertEquals(listOf(7.001, 7.002, 7.003), spots.map { it.lon })
        assertTrue(spots.all { it.heading == 90 && it.headingTolerance == 45 })
        // a point as it is, for both directions; a two-point line has one spot
        assertEquals(listOf(ExcludedSpot(7.0, 51.0)), closureSpots(org.openwebmap.app.core.model.EventGeometry.Point(LngLat(7.0, 51.0))))
        assertEquals(1, closureSpots(org.openwebmap.app.core.model.EventGeometry.Line(listOf(LngLat(7.0, 51.0), LngLat(7.001, 51.0)))).size)
    }

    private val ten = java.time.Instant.parse("2026-12-10T09:00:00Z").toEpochMilli()

    @Test
    fun `later departures keep stops and options and never fill a missing time with an untimed route`() = runTest {
        http.on("/api/route/route") { request ->
            when (request.json.at("date_time", "value").text) {
                "2026-12-10T10:30" -> ok(summary)
                "2026-12-10T11:00" -> error(442)
                "2026-12-10T12:00" -> ok(summary.replace("450", "520"))
                else -> throw AssertionError("unexpected retry")
            }
        }
        val options = RouteOptions(avoidTolls = true)
        val times = laterDepartureTimes(ten).associateWith { at ->
            router.departureDuration(listOf(ehrenfeld, dom, messe), options, at, nearby = listOf(2))
        }
        assertEquals(listOf(ten + 1_800_000, ten + 3_600_000, ten + 7_200_000), times.keys.toList())
        assertEquals(
            listOf(DepartureEstimate.Duration(450.0), DepartureEstimate.Unavailable, DepartureEstimate.Duration(520.0)),
            times.values.toList(),
        )
        assertEquals(3, http.requests.size)
        for (request in routeRequests()) {
            assertEquals(3, request.json["locations"]!!.jsonArray.size)
            assertEquals(listOf(2), request.nearby)
            assertEquals("0.0", request.json.at("costing_options", "auto", "use_tolls").text)
            assertFalse(request.live)
            assertEquals("1", request.json.at("date_time", "type").text)
            assertEquals("none", request.json["directions_type"].text)
            assertNull(request.json["alternates"])
        }
    }

    @Test
    fun `a timed out departure can be retried and cancelling the comparison still cancels it`() = runTest {
        val points = listOf(ehrenfeld, messe)
        http.on("/api/route/route") { awaitCancellation() }
        assertEquals(DepartureEstimate.Failed, router.departureDuration(points, RouteOptions(), ten))
        http.on("/api/route/route") { throw CancellationException("server changed") }
        val failure = runCatching { router.departureDuration(points, RouteOptions(), ten) }.exceptionOrNull()
        assertEquals("server changed", (failure as? CancellationException)?.message)
        assertEquals(2, http.requests.size)
    }

    @Test
    fun `a car trip planned ahead goes at that time with the usual traffic, not today's`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), PlannedTime(ten)).first()
        // one request: no live traffic, so no comparison without it
        val request = routeRequests().single()
        assertFalse(request.live)
        assertEquals("""{"type":1,"value":"2026-12-10T10:00"}""", request.json["date_time"].toString())
        assertEquals(ten, route.departAt)
        assertNull(route.baselineTimeS)
        assertNull(route.plannedAvoided)
    }

    @Test
    fun `a trip planned ahead asks its alternatives at that time, without live traffic`() = runTest {
        answerGeisingen()
        val planned = PlannedTime(ten)
        val routes = router.routes(listOf(geisingen, reutlingen), TravelMode.CAR, RouteOptions(), planned)
        val more = router.moreAlternatives(routes, listOf(geisingen, reutlingen), RouteOptions(), planned)
        assertEquals(listOf("r1", "r2"), more.map { it.id })
        assertEquals(listOf(ten, ten), more.map { it.departAt })
        val asked = routeRequests().filter { it.json["exclude_locations"] != null }
        assertEquals(3, asked.size)
        for (request in asked) {
            assertFalse(request.live)
            assertEquals("""{"type":1,"value":"2026-12-10T10:00"}""", request.json["date_time"].toString())
        }
        // its planned closures avoided: only those along the best route were looked up
        val before = routeRequests().size
        assertEquals(emptyList<Route>(), router.moreAlternatives(routes, listOf(geisingen, reutlingen), RouteOptions(avoidPlanned = true), planned))
        assertEquals(before, routeRequests().size)
    }

    @Test
    fun `arriving by a time, the trip leaves its duration before`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        val route = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), PlannedTime(ten, arriveBy = true)).first()
        assertEquals("""{"type":2,"value":"2026-12-10T10:00"}""", routeRequests().single().json["date_time"].toString())
        assertEquals(ten - (route.timeS * 1000).toLong(), route.departAt)
        // a bike has no time of day
        http.requests.clear()
        http.on("/api/route/route") { ok(fixture("route/koeln-bike.json")) }
        assertNull(router.routes(listOf(dom, rheinpark), TravelMode.BIKE, RouteOptions(), PlannedTime(ten)).first().departAt)
        assertNull(routeRequests().single().json["date_time"])
    }

    /** Two legs of 10 and 15 minutes: the drive, or its short answer without directions. */
    private fun answerLegs(times: List<Double> = listOf(600.0, 900.0)) = http.on("/api/route/route") { request ->
        if (request.json["directions_type"].text == "none") {
            ok("""{"trip":{"summary":{"length":6,"time":${times.sum()}},"legs":[${times.joinToString(",") { """{"shape":"??okhB?","summary":{"length":3,"time":$it}}""" }}]}}""")
        } else {
            val root = fixtureJson("route/koeln-car-stop.json")
            val trip = root["trip"]!!.jsonObject
            val legs = trip["legs"]!!.jsonArray.mapIndexed { i, leg ->
                JsonObject(leg.jsonObject + ("summary" to Json.parseToJsonElement("""{"length":3,"time":${times[i]}}""")))
            }
            val summary = JsonObject(trip["summary"]!!.jsonObject + ("time" to JsonPrimitive(times.sum())))
            ok(JsonObject(root + ("trip" to JsonObject(trip + ("legs" to JsonArray(legs)) + ("summary" to summary)))).toString())
        }
    }

    private val Request.waiting get() = json["locations"]!!.jsonArray.map { it.jsonObject["waiting"].text?.toInt() ?: 0 }

    private suspend fun plan(visit: Visit, planned: PlannedTime? = null) = router.preview(
        listOf(ehrenfeld, hauptbahnhof, messe), TravelMode.CAR, RouteOptions(), planned, visits = listOf(null, visit, null),
    ).routes.single()

    @Test
    fun `a stay is waiting time in the one request for the drive`() = runTest {
        answerLegs()
        plan(Visit(stayMin = 45))
        // the drive, and as ever its comparison without traffic
        assertEquals(listOf(true, false), routeRequests().map { it.live })
        assertTrue(routeRequests().all { it.waiting == listOf(0, 2700, 0) })
        http.requests.clear()
        val route = plan(Visit(stayMin = 45), PlannedTime(ten, arriveBy = true))
        assertEquals(listOf(0, 2700, 0), routeRequests().single().waiting)
        assertEquals(ten - (1500 + 2700) * 1000, route.departAt)
        // a walk has no clock
        http.requests.clear()
        router.preview(listOf(ehrenfeld, hauptbahnhof, messe), TravelMode.WALK, RouteOptions(), visits = listOf(null, Visit(stayMin = 45), null))
        assertTrue(routeRequests().none { it.waiting.any { s -> s > 0 } })
    }

    @Test
    fun `a time not to leave before asks for the legs first, once for a trip`() = runTest {
        answerLegs()
        val leave = Visit(leaveAfter = ten + 3_600_000)
        plan(leave, PlannedTime(ten))
        assertEquals(listOf("none", null), routeRequests().map { it.json["directions_type"].text })
        // there after ten minutes, on after an hour
        assertEquals(listOf(listOf(0, 0, 0), listOf(0, 3000, 0)), routeRequests().map { it.waiting })
        http.requests.clear()
        plan(leave.copy(leaveAfter = ten + 7_200_000), PlannedTime(ten))
        assertEquals(listOf(0, 6600, 0), routeRequests().single().waiting)
        // a time to be there by moves a departure only on the way to an arrival
        http.requests.clear()
        plan(Visit(arriveBy = ten), PlannedTime(ten))
        assertEquals(listOf(0, 0, 0), routeRequests().single().waiting)
        val route = plan(Visit(arriveBy = ten), PlannedTime(ten + 7_200_000, arriveBy = true))
        assertEquals(ten - 600_000, route.departAt)
    }

    /** A closure scheduled on the first route's shape (points 10 to 14), one the router applies then. */
    private fun closureOnRoute(routable: Boolean = true, id: String = "w1", against: Boolean = false): String {
        val shape = routeFixture("route/koeln-car.json").shape.subList(10, 15)
        val roads = if (against) listOf(shape, shape.reversed()).map { encodePolyline(it, 6).replace("\\", "\\\\") } else emptyList()
        // (and the line 20 m off the road)
        val coords = (if (against) shape.reversed().map { LngLat(it.lon, it.lat + 0.0002) } else shape).joinToString(",") { "[${it.lon},${it.lat}]" }
        return """{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"LineString","coordinates":[$coords]},""" +
            """"properties":{"id":"$id","source":"autobahn","kind":"closure","title":"Vollsperrung","active":false,"startsAt":"2026-12-10T07:00:00Z","blocking":true,"routable":$routable,"closedRoads":[${roads.joinToString { "\"$it\"" }}]}}]}"""
    }

    private val trafficRouter = Router(http, { "en-US" }, TrafficApi(http)) { "" }

    @Test
    fun `checks the second leg after a stay and again after a detour for departure and arrival plans`() = runTest {
        val stops = listOf(LngLat(7.0, 51.0), LngLat(7.1, 51.0), LngLat(7.2, 51.0))
        fun site(lon: Double, from: String, to: String) =
            """{"geometry":{"type":"Point","coordinates":[$lon,51]},"properties":{"id":"$lon","kind":"closure","routable":true,"active":false,"startsAt":"2026-12-10T${from}:00Z","endsAt":"2026-12-10T${to}:00Z"}}"""
        http.on("/api/route/route") { request ->
            val second = if (request.json["exclude_locations"] == null) 1200 else 1800
            val legs = listOf(600, second).mapIndexed { i, time ->
                val shape = JsonPrimitive(encodePolyline(stops.subList(i, i + 2), 6))
                """{"summary":{"length":7,"time":$time},"shape":$shape,"maneuvers":[]}"""
            }
            ok("""{"trip":{"summary":{"length":14,"time":${600 + second}},"legs":[${legs.joinToString()}]}}""")
        }
        for (arriveBy in listOf(false, true)) {
            http.requests.clear()
            http.on("/api/traffic/v1/events/along") {
                // 09:00 + 10 min driving + 60 min at the stop. Halfway along leg two at 10:20.
                val expired = site(7.14, "08:00", "10:11")
                val first = site(7.15, "10:19", "10:21")
                // Three quarters along at 10:25. The detour moves that to 10:32:30 or 10:22:30.
                val next = if (arriveBy) site(7.175, "10:22", "10:23") else site(7.175, "10:32", "10:33")
                ok("""{"features":[$expired,$first,$next]}""")
            }
            val route = trafficRouter.preview(
                stops, TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(if (arriveBy) ten + 90 * 60_000 else ten, arriveBy),
                visits = listOf(null, Visit(stayMin = 60), null),
            ).routes.single()
            assertEquals(listOf(emptyList(), listOf(7.15), listOf(7.15, 7.175)), routeRequests().map { r ->
                r.json["exclude_locations"]?.jsonArray.orEmpty().map { it.jsonObject["lon"]!!.jsonPrimitive.double }
            })
            assertEquals(2, route.plannedAvoided)
            assertEquals(if (arriveBy) ten - 600_000 else ten, route.departAt)
        }
    }

    @Test
    fun `a detour does not come back onto the closure from its other end`() = runTest {
        // the web app's test: the stop is on the closed road, the way round reaches it from the east
        val stops = listOf(LngLat(7.0, 51.0), LngLat(7.05, 51.0))
        val round = listOf(stops[0], LngLat(7.0, 51.01), LngLat(7.09, 51.01), LngLat(7.09, 51.0), stops[1])
        val closed = listOf(LngLat(7.02, 51.0), LngLat(7.08, 51.0))
        val roads = listOf(closed, closed.reversed()).joinToString { JsonPrimitive(encodePolyline(it, 6)).toString() }
        http.on("/api/traffic/v1/events/along") {
            ok(
                """{"features":[{"geometry":{"type":"LineString","coordinates":[[7.02,51],[7.08,51]]},""" +
                    """"properties":{"id":"both","kind":"closure","active":true,"routable":true,"closedRoads":[$roads]}}]}""",
            )
        }
        http.on("/api/route/route") { r ->
            val spots = r.json["exclude_locations"]?.jsonArray.orEmpty().size
            if (spots > 3) return@on error(442)
            val shape = JsonPrimitive(encodePolyline(if (spots > 0) round else stops, 6))
            ok("""{"trip":{"summary":{"length":7,"time":600},"legs":[{"summary":{"length":7,"time":600},"shape":$shape,"maneuvers":[]}]}}""")
        }
        val route = trafficRouter.routes(stops, TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten)).first()
        assertEquals(listOf(emptyList(), List(3) { "90" }, List(3) { "90" } + List(3) { "270" }), routeRequests().take(3).map { r ->
            r.json["exclude_locations"]?.jsonArray.orEmpty().map { it.jsonObject["heading"].text }
        })
        assertTrue(route.plannedImpossible)
    }

    @Test
    fun `routing around planned closures leaves out the spots of the closures on the way, in their direction`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        http.on("/api/traffic/v1/events/along") { ok(closureOnRoute()) }
        val route = trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten)).first()

        // All schedules, including closures starting after departure.
        val asked = http.to("/api/traffic/v1/events/along").first()
        assertNull(asked.param("at"))
        assertNull(asked.param("active"))
        assertEquals(2, http.to("/api/traffic/v1/events/along").size)
        assertEquals(2, routeRequests().size)
        val last = routeRequests().last()
        val excluded = last.json["exclude_locations"]!!.jsonArray
        assertEquals(3, excluded.size)
        assertTrue(excluded.all { (it as kotlinx.serialization.json.JsonObject)["heading_tolerance"].text == "45" })
        assertEquals(1, route.plannedAvoided)
        assertFalse(route.plannedImpossible)
        // a two-way road's closure can be drawn against the drive, beside the road: the spots are on it
        http.requests.clear()
        http.on("/api/traffic/v1/events/along") { ok(closureOnRoute(against = true)) }
        trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten))
        val driven = LineIndex(routeFixture("route/koeln-car.json").shape.subList(10, 15))
        val spots = routeRequests().last().json["exclude_locations"]!!.jsonArray.map { it as kotlinx.serialization.json.JsonObject }
        assertEquals(3, spots.size)
        for (spot in spots) {
            val on = driven.near(LngLat(spot["lon"].text!!.toDouble(), spot["lat"].text!!.toDouble()), 1.0)!!
            assertEquals(bearingDeg(driven.shape[on.index], driven.shape[on.index + 1]), spot["heading"].text!!.toDouble(), 1.0)
        }
        // a report the router doesn't apply is nothing to route around
        http.requests.clear()
        http.on("/api/traffic/v1/events/along") { ok(closureOnRoute(routable = false)) }
        val plain = trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten)).first()
        assertTrue(routeRequests().none { it.json["exclude_locations"] != null })
        assertEquals("2", routeRequests().last().json["alternates"].text)
        assertEquals(0, plain.plannedAvoided)
    }

    @Test
    fun `arrive by checks every detour at its own departure and keeps the last directions and labels`() = runTest {
        fun spots(r: Request) = r.json["exclude_locations"]?.jsonArray?.size ?: 0
        http.on("/api/route/route") { ok(withTripTime(fixture("route/koeln-car.json"), 1200.0 + 60 * spots(it))) }
        val along = "/api/traffic/v1/events/along"
        http.on(along) { ok(closureOnRoute(id = if (http.to(along).size == 1) "one" else "two")) }
        http.on("/api/route/trace_attributes") { ok("""{"edges":[{"names":["A 57"],"length":7}]}""") }
        lateinit var ready: Route
        val route = trafficRouter.routes(
            listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten, arriveBy = true),
        ) { ready = it.single() }.single()
        assertEquals(listOf(0, 3, 6), routeRequests().map(::spots))
        assertTrue(routeRequests().all { it.json.at("date_time", "type").text == "2" && !it.live })
        assertEquals(3, http.to(along).size)
        assertEquals(ten - 1_560_000, ready.departAt)
        assertEquals(2, ready.plannedAvoided)
        assertEquals(routeFixture("route/koeln-car.json").maneuvers, ready.maneuvers)
        assertSame(ready.shape, route.shape)
        assertEquals(listOf("A57"), route.via)
    }

    @Test
    fun `asks for the detour again when a lookup failed or its answer was a way out`() = runTest {
        val along = "/api/traffic/v1/events/along"
        for (failure in listOf("schedule", "phone", "untimed", "truck", "speed")) {
            http.requests.clear()
            http.on("/api/route/route") {
                val asked = routeRequests().size
                if (asked == 2 && (failure == "untimed" || failure == "truck")) return@on error(442)
                val trip = withTripTime(fixture("route/koeln-car.json"), asked * 600.0)
                val body = if (failure == "speed") trip.replaceFirst("\"has_highway\":false", "\"has_highway\":true") else trip
                HttpResponse(200, body, local = failure == "phone" && asked == 2)
            }
            http.on("/api/route/trace_attributes") { HttpResponse(503, "") }
            http.on(along) { if (failure == "schedule" && http.to(along).size == 2) HttpResponse(503, "") else ok(closureOnRoute()) }
            val options = RouteOptions(
                avoidPlanned = true,
                vehicle = if (failure == "truck") Vehicle.TRUCK else Vehicle.CAR,
                speeds = if (failure == "speed") mapOf(TravelMode.CAR to 180.0) else emptyMap(),
            )
            val route = trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, options, PlannedTime(ten)).single()
            val asked = if (failure == "untimed" || failure == "truck") 4 else 3
            assertEquals(failure, asked, routeRequests().size)
            assertEquals(failure, asked * 600.0, route.timeS, 0.001)
            assertFalse(route.onPhone)
            assertFalse(route.timeRestricted)
            assertEquals(failure == "schedule", route.plannedIncomplete)
        }
    }

    @Test
    fun `a detour round closures found in the last look is still asked for`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        val along = "/api/traffic/v1/events/along"
        http.on(along) { ok(closureOnRoute(id = "w${http.to(along).size}")) }
        trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten))
        assertEquals(listOf(0, 3, 6, 9), routeRequests().map { it.json["exclude_locations"]?.jsonArray?.size ?: 0 })
    }

    @Test
    fun `a trip cancelled during the last look shows nothing`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        val along = "/api/traffic/v1/events/along"
        var shown = 0
        lateinit var trip: Job
        http.on(along) {
            if (http.to(along).size == 2) trip.cancel()
            ok(closureOnRoute())
        }
        trip = launch {
            trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten)) { shown++ }
        }
        trip.join()
        assertEquals(2, http.to(along).size)
        assertEquals(0, shown)
    }

    @Test
    fun `a closure with no way round gives the normal route and says so, a schedule not looked up says that`() = runTest {
        http.on("/api/route/route") { r -> if (r.json["exclude_locations"] != null) error(442) else ok(fixture("route/koeln-car.json")) }
        http.on("/api/traffic/v1/events/along") { ok(closureOnRoute()) }
        val route = trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten)).first()
        assertTrue(route.plannedImpossible)
        assertNull(route.plannedAvoided)

        http.on("/api/traffic/v1/events/along") { HttpResponse(503, "") }
        val unknown = trafficRouter.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(avoidPlanned = true), PlannedTime(ten)).first()
        assertTrue(unknown.plannedIncomplete)
    }

    @Test
    fun `a stop behind a planned closure stays, one no car gets to is on a road nearby round the closure too`() = runTest {
        http.on("/api/traffic/v1/events/along") { ok(closureOnRoute()) }
        val options = RouteOptions(avoidPlanned = true)
        val stops = listOf(suedtiroler, stephansdom)
        fun excluding(r: Request) = r.json["exclude_locations"] != null
        fun found(r: Request) = ok(if (r.json["directions_type"].text == "none") summary else fixture("route/koeln-car.json"))

        http.on("/api/route/route") { r -> if (excluding(r) && r.nearby.isEmpty()) error(442) else found(r) }
        val behind = trafficRouter.routes(stops, TravelMode.CAR, options, PlannedTime(ten)).first()
        assertTrue(behind.plannedImpossible)
        assertTrue(routeRequests().any(::excluding))
        assertTrue(routeRequests().all { it.nearby.isEmpty() })

        http.requests.clear()
        http.on("/api/route/route") { r -> if (1 in r.nearby) found(r) else error(442) }
        val round = trafficRouter.routes(stops, TravelMode.CAR, options, PlannedTime(ten)).first()
        assertFalse(round.plannedImpossible)
        assertEquals(1, round.plannedAvoided)
        assertTrue(routeRequests().filter(::excluding).all { it.nearby == listOf(1) })
    }

    @Test
    fun `the ride behind a time is the same request as opening Bike, with labels and detours only on opening`() = runTest {
        val points = listOf(dom, duesseldorf)
        val options = RouteOptions(bikeType = BikeType.EBIKE, speeds = mapOf(TravelMode.BIKE to 21.0), avoidFerries = true)
        val bike = BikeTab(0)
        val answer = ok(fixture("route/koeln-bike.json"))
        http.on("/api/route/route") { answer }
        http.on("/api/route/trace_attributes") { ok("""{"edges":[{"names":["B 55"],"length":2.0}]}""") }
        val times = router.modeDurations(points, options, TravelMode.CAR, bikeTab = bike)
        val sent = routeRequests().single { it.json["costing"].text == "bicycle" }
        assertEquals(2, routeRequests().size)
        assertEquals("none", routeRequests().single { it !== sent }.json["directions_type"].text)
        assertTrue(traceRequests().isEmpty())

        val opened = router.preview(points, TravelMode.BIKE, options, bikeTab = bike)
        assertEquals(2, routeRequests().size)
        assertEquals(times[TravelMode.BIKE]?.seconds, opened.routes.single().timeS)
        assertEquals(listOf("B55"), opened.routes.single().via)
        assertEquals(1, traceRequests().size)
        assertFalse(opened.reusable)
        router.moreAlternatives(opened.routes, points, options)
        val detours = routeRequests().drop(2).map { it.body }
        assertTrue(detours.isNotEmpty())

        http.requests.clear()
        val fresh = router.routes(points, TravelMode.BIKE, options)
        assertEquals(sent.body, routeRequests().single().body)
        assertEquals(fresh, opened.routes)
        router.moreAlternatives(fresh, points, options)
        assertEquals(detours, routeRequests().drop(1).map { it.body })
    }

    @Test
    fun `a bike time cannot supply different, incomplete or local directions`() = runTest {
        val points = listOf(dom, duesseldorf)
        val ride = fixture("route/koeln-bike.json")
        val broken = JsonObject(fixtureJson("route/koeln-bike.json") + ("alternates" to JsonArray(listOf(JsonObject(emptyMap())))))
        var answer = ok(ride)
        http.on("/api/route/route") { answer }
        suspend fun open(estimate: HttpResponse, options: RouteOptions = RouteOptions(), language: String = "en-US") {
            http.requests.clear()
            val bike = BikeTab(0)
            locale = "en-US"
            answer = estimate
            router.modeDurations(points, RouteOptions(), TravelMode.CAR, bikeTab = bike)
            answer = ok(ride)
            locale = language
            val opened = router.preview(points, TravelMode.BIKE, options, bikeTab = bike)
            assertEquals(3, routeRequests().size)
            assertNotNull(opened.routes.single().elevation)
            assertFalse(opened.routes.single().onPhone)
        }
        open(ok(ride), RouteOptions(bikeType = BikeType.MOUNTAIN))
        open(ok(ride), language = "nl-NL")
        open(ok(summary))
        open(ok(broken.toString()))
        open(HttpResponse(200, ride, local = true))
        open(PhoneRouteResponse(ok(ride), graph = PhoneGraph("region") { null }) { error("the phone has no names for the server's ride") })
        open(HttpResponse(503, "{}"))
    }

    @Test
    fun `a bike trip is one request, without traffic and departure time`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-bike.json")) }
        val route = router.routes(listOf(dom, rheinpark), TravelMode.BIKE, RouteOptions(avoidFerries = true)).single()

        val request = routeRequests().single()
        assertEquals("bicycle", request.json["costing"].text)
        assertEquals("""{"bicycle":{"use_ferry":0.0,"bicycle_type":"Hybrid"}}""", request.json["costing_options"].toString())
        assertNull(request.json["date_time"])
        assertEquals("2", request.json["alternates"].text)
        assertEquals(TravelMode.BIKE, route.mode)
        assertEquals(1_996.0, route.lengthM, 1e-6)
        assertEquals(400.897, route.timeS, 1e-9)
        assertNull(route.baselineTimeS)
        assertEquals("Bike east.", route.maneuvers.first().instruction)
        // "Your destination is on the left."
        assertEquals(6, route.maneuvers.last().type)
        assertTrue(route.maneuvers.last().isArrival)
        assertEquals("bicycle", traceRequests().single().json["costing"].text)
    }

    @Test
    fun `walks go round a busy road without a sidewalk and keep a way through if necessary`() = runTest {
        val straight = "__upzA_cidP?_|B?_|B"
        fun trip(time: Int, shape: String = "__upzA_cidPo}@_|Bn}@_|B") = """{"summary":{"length":0.3,"time":$time},"legs":[{"shape":"$shape",
            "maneuvers":[{"type":1,"street_names":["Rue du Moulin"],"begin_shape_index":0,"end_shape_index":2}]}]}"""
        val road = trip(200, straight)
        var kind = """"road_class":"secondary","speed_limit":90"""
        var detour = trip(225)
        var alternative = road
        http.on("/api/route/route") { req ->
            if (req.json["exclude_locations"] == null) ok("""{"trip":$road}""")
            else ok("""{"trip":$detour,"alternates":[{"trip":$alternative}]}""")
        }
        http.on("/api/route/trace_attributes") { req ->
            if (req.json["encoded_polyline"].text != straight) ok("""{"edges":[{"use":"footway","length":0.3}]}""")
            else ok("""{"edges":[
                {$kind,"use":"road","sidewalk":"left","length":0.15,"begin_shape_index":0,"end_shape_index":1},
                {$kind,"use":"road","sidewalk":"none","length":0.15,"begin_shape_index":1,"end_shape_index":2}
            ]}""")
        }
        suspend fun walk() = router.routes(listOf(LngLat(9.0, 48.0), LngLat(9.004, 48.0)), TravelMode.WALK, RouteOptions()).single()
        assertEquals(225.0, walk().timeS, 0.0)
        val spot = routeRequests().last().json["exclude_locations"]!!.jsonArray.single().jsonObject
        assertEquals(9.003, spot["lon"]!!.jsonPrimitive.double, 1e-6)
        // the road, the way round and its alternative: the labels take no request of their own
        assertEquals(3, http.requests.count { it.path == "/api/route/trace_attributes" })
        detour = road
        assertEquals(200.0, walk().timeS, 0.0)
        assertEquals(4, routeRequests().size)
        alternative = trip(240)
        assertEquals(240.0, walk().timeS, 0.0)
        // a town street without the tag, and a quiet lane, are no reason to go round
        for (quiet in listOf(""""road_class":"primary","speed_limit":50""", """"road_class":"unclassified","speed_limit":100""")) {
            kind = quiet
            val before = routeRequests().size
            assertEquals(200.0, walk().timeS, 0.0)
            assertEquals(before + 1, routeRequests().size)
        }
    }

    @Test
    fun `a walk is asked in the UI language and comes with its alternatives`() = runTest {
        locale = "de-DE"
        http.on("/api/route/route") { ok(fixture("route/koeln-walk-de.json")) }
        val routes = router.routes(listOf(dom, rheinpark), TravelMode.WALK, RouteOptions())

        val request = routeRequests().single()
        assertEquals("pedestrian", request.json["costing"].text)
        assertEquals(costingOptions(TravelMode.WALK, RouteOptions(), false), request.json["costing_options"])
        assertEquals("de-DE", request.json.at("directions_options", "language").text)
        assertNull(request.json["date_time"])
        assertEquals(3, routes.size)
        assertTrue(routes.all { it.mode == TravelMode.WALK && it.baselineTimeS == null })
        assertEquals("Die Treppen nehmen.", routes[0].maneuvers.first().instruction)
        assertEquals(2_031.0, routes[0].lengthM, 1e-6)
    }

    @Test
    fun `only complete online choices can be kept for a mode switch`() = runTest {
        val walk = fixture("route/koeln-walk-de.json")
        val names = """{"edges":[{"names":["B 55"],"length":1.0}]}"""
        var directions = ok(walk)
        var label = ok(names)
        http.on("/api/route/route") { directions }
        http.on("/api/route/trace_attributes") { label }
        suspend fun preview(mode: TravelMode = TravelMode.WALK, options: RouteOptions = RouteOptions()) =
            router.preview(listOf(dom, rheinpark), mode, options)

        assertTrue(preview().reusable)
        assertTrue(preview(TravelMode.BIKE).reusable)
        assertFalse(preview(TravelMode.CAR).reusable)
        assertFalse(preview(options = RouteOptions(wheelchair = true)).reusable)
        label = HttpResponse(503, "")
        val partial = preview()
        assertTrue(partial.routes.first().via.isNotEmpty()) // still has the turns' names
        assertFalse(partial.reusable)
        label = HttpResponse(200, names, local = true)
        assertFalse(preview().reusable)
        label = ok(names)
        directions = HttpResponse(200, walk, local = true)
        assertFalse(preview().reusable)
        // along a busy road: "no way round" is an answer, a failed search for one is not
        label = ok("""{"edges":[{"names":["B 55"],"length":1.0,"use":"road","sidewalk":"none","road_class":"primary",
            "begin_shape_index":0,"end_shape_index":1}]}""")
        for ((round, kept) in listOf(HttpResponse(400, """{"error_code":442}""") to true, HttpResponse(503, "") to false)) {
            http.on("/api/route/route") { if (it.json["exclude_locations"] == null) ok(walk) else round }
            assertEquals(kept, preview().reusable)
        }
        http.on("/api/route/route") { directions }
        label = ok(names)
        // A single answer needs the normal extra probes even with a successful label.
        directions = ok(JsonObject(fixtureJson("route/koeln-walk-de.json") - "alternates").toString())
        assertFalse(preview().reusable)
    }

    @Test
    fun `a walk through Brandenburg Gate keeps the two leg summaries separate from the trip total`() {
        val route = routeFixture("route/berlin-walk-stop.json", mode = TravelMode.WALK)
        assertEquals(listOf(2105.733, 2506.308), route.legTimesS)
        assertEquals(4612.042, route.timeS, 0.001)
    }

    @Test
    fun `a trip with a stop is one route of two legs with the stop as a maneuver`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-stop.json")) }
        val route = router.routes(listOf(ehrenfeld, hauptbahnhof, messe), TravelMode.CAR, RouteOptions()).single()

        for (request in routeRequests()) {
            assertEquals(
                // a stop allows turning round (break_through would forbid it)
                listOf("break", "break", "break"),
                request.json["locations"]!!.jsonArray.map { (it as kotlinx.serialization.json.JsonObject)["type"].text },
            )
            // Valhalla has no alternatives for trips with stops
            assertNull(request.json["alternates"])
        }
        // the two legs joined: their common point once
        assertEquals(199 + 255 - 1, route.shape.size)
        assertEquals(8_558.0, route.lengthM, 1e-6)
        assertEquals(listOf(null, null), route.legTimesS) // leg summaries omitted in this recording
        assertEquals(26, route.maneuvers.size)

        val stop = route.maneuvers.single { it.stop != null }
        assertEquals(1, stop.stop)
        assertEquals("Arrive at stop 1", stop.instruction)
        assertNull(stop.verbalPre)
        assertNull(stop.verbalAlert)
        assertTrue(stop.isArrival)
        assertEquals(198, stop.beginShapeIndex)
        // the second leg's maneuvers index into the joined shape
        val goOn = route.maneuvers[route.maneuvers.indexOf(stop) + 1]
        assertEquals("Drive north.", goOn.instruction)
        assertEquals(198, goOn.beginShapeIndex)
        assertEquals(200, goOn.endShapeIndex)
        val arrival = route.maneuvers.last()
        assertEquals("You have arrived at your destination.", arrival.instruction)
        assertNull(arrival.stop)
        assertEquals(route.shape.lastIndex, arrival.beginShapeIndex)
        assertEquals(2, route.maneuvers.first { it.type == 26 }.roundaboutExit)
        // two legs can't be traced in one piece: the labels of the turns stay
        assertEquals(emptyList<Request>(), traceRequests())
        assertEquals(2, route.via.size)
    }

    // ---- heights along the way ----

    @Test
    fun `bike and walking previews ask for the heights along the way, car routes do not`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-bike.json")) }
        router.routes(listOf(dom, rheinpark), TravelMode.BIKE, RouteOptions())
        assertEquals("30", routeRequests().last().json["elevation_interval"].text)
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions())
        assertNull(routeRequests().last().json["elevation_interval"])
    }

    @Test
    fun `the heights of a route become a profile with what there is to climb`() {
        fun trip(heights: String) = lenientJson.decodeFromString<VResponse>(
            """{"trip":{"legs":[{"shape":"_p~iF~ps|U_ulLnnqC","elevation":[$heights],"elevation_interval":30,
            "summary":{"length":0.24,"time":60},"maneuvers":[]}],"summary":{"length":0.24,"time":60}}}""",
        ).trip!!
        // up to 70 m and down again to 44 m (smoothed first, so the single 70 does not count)
        val profile = toElevation(trip("50,50,52,58,64,70,69,66,60,54,48,44,44"))!!
        assertEquals(listOf(0.0, 30.0, 60.0), profile.distancesM.take(3))
        assertEquals(13, profile.heightsM.size)
        assertEquals(70.0, profile.heightsM.max(), 0.0)
        assertEquals(14, profile.ascentM)
        assertEquals(16, profile.descentM)
        // a point without data (-500) is no profile, nor is a single sample
        assertNull(toElevation(trip("50,-500,52")))
        assertNull(toElevation(trip("50")))
    }

    @Test
    fun `partial elevation intervals end at the stop and at the trip distance`() {
        val leg = VLeg(summary = VSummary(length = 0.035), elevation = listOf(20.0, 21.0, 20.0), elevation_interval = 30.0)
        // The leg lengths and the trip total can round independently to the nearest metre.
        val trip = VTrip(listOf(leg, leg), VSummary(length = 0.069))
        val profile = toElevation(trip)!!
        assertEquals(listOf(0.0, 30.0, 35.0, 35.0, 65.0, 69.0), profile.distancesM)
        // The finger crosses into the final sample halfway between 65 and 69 m.
        assertEquals(4, profile.nearestSample(66.0))
        assertEquals(5, profile.nearestSample(67.0))
    }

    @Test
    fun `a spike of one sample and a metre of noise are not a climb`() {
        // a bridge over a valley reads as the valley floor for one sample
        assertEquals(listOf(100.0, 100.0, 100.0, 100.0, 100.0), smoothHeights(listOf(100.0, 100.0, 60.0, 100.0, 100.0)))
        assertEquals(0 to 0, climb(listOf(10.0, 11.0, 10.0, 11.5, 10.0, 12.0)))
        assertEquals(30 to 10, climb(listOf(0.0, 10.0, 20.0, 30.0, 20.0)))
    }

    // ---- no route ----

    @Test
    fun `an answer without a line is no route`() = runTest {
        // a server that answers 200 with nothing to drive: not a route to draw, select or start
        http.on("/api/route/route") { ok("""{"trip":{"legs":[],"summary":{"length":0,"time":0}}}""") }
        assertTrue(failure { router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()) }.noRoute)
        assertTrue(failure { router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "live-1") }.noRoute)
    }

    @Test
    fun `no path is tried once more without the time of day, then reported as no route`() = runTest {
        http.on("/api/route/route") { error(442) }
        val e = failure { router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "live-1") }
        assertTrue(e.noRoute)
        assertFalse(e.tooFar)
        assertEquals("No path could be found for input", e.message)
        // timed, untimed, untimed with the stops on a road nearby; no use asking through closures
        assertEquals(listOf("""{"type":0}""", null, null), routeRequests().map { it.json["date_time"]?.toString() })
        assertEquals(listOf(emptyList(), emptyList(), listOf(0, 1)), routeRequests().map { it.nearby })
        assertTrue(routeRequests().none { it.through })
    }

    @Test
    fun `a live route remembers which feeds had reached the router when it was calculated`() = runTest {
        val stops = listOf(ehrenfeld, messe)
        val trip = fixture("route/koeln-car.json").replaceFirst(
            "\"shape\"", "\"summary\":{\"admins\":[{\"country_code\":\"DE\"}]},\"shape\"",
        )
        var missing = "nl,de"
        http.on("/api/route/route") {
            checkNotNull(validatedRoute(HttpResponse(200, trip, missingTraffic = missing)))
        }
        val route = router.routes(stops, TravelMode.CAR, RouteOptions()).first()
        assertTrue(route.trafficIncomplete)
        assertNull(route.baselineTimeS)
        suspend fun drive() = router.liveRoute(stops, TravelMode.CAR, RouteOptions(), "live-1")
        missing = "*"
        assertTrue(drive().trafficIncomplete)
        missing = "nl"
        assertFalse(drive().trafficIncomplete)
        assertTrue(route.trafficIncomplete)
    }

    @Test
    fun `the only way through a closure is taken with today's traffic, and said`() = runTest {
        http.on("/api/route/route") { request ->
            if (request.live && request.timed && !request.through) error(442) else ok(fixture("route/koeln-car.json"))
        }
        val route = router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "live-1")
        assertTrue(route.passesClosure)
        assertFalse(route.timeRestricted)
        // untimed only to know that there is a way
        assertEquals(listOf(true, false, true), routeRequests().map { it.timed })
        // the previews warn too
        val routes = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions())
        assertTrue(routes.all { it.passesClosure && !it.timeRestricted })
    }

    @Test
    fun `one unavoidable closure still leaves the other closed after no path or a moved stop`() = runTest {
        val start = LngLat(7.0, 51.0)
        val end = LngLat(7.2, 51.0)
        val direct = listOf(start, end)
        val detour = listOf(start, LngLat(7.05, 51.0), LngLat(7.19, 51.01), end)
        fun answer(points: List<LngLat>) = ok("""{"trip":{"summary":{"length":14,"time":900},
            "legs":[{"shape":${JsonPrimitive(encodePolyline(points, 6))}}]}}""")
        val road = JsonPrimitive(encodePolyline(listOf(LngLat(7.19, 51.0), LngLat(7.192, 51.0)), 6))
        http.on("/api/traffic/v1/events/along") {
            ok("""{"features":[{"properties":{"id":"b","kind":"closure","active":true,"blocking":true,"closedRoads":[$road]},
                "geometry":{"type":"LineString","coordinates":[[7.192,51],[7.19,51]]}},
                {"properties":{"id":"a","kind":"closure","active":true,"blocking":true},
                "geometry":{"type":"Point","coordinates":[7.02,51]}}]}""")
        }
        for (moved in listOf(false, true)) {
            http.requests.clear()
            http.on("/api/route/route") { r ->
                val spots = r.json["exclude_locations"]?.jsonArray.orEmpty().map { it.jsonObject["lon"]!!.jsonPrimitive.double }
                when {
                    !r.timed -> answer(direct)
                    (!r.through || 7.02 in spots) && moved -> answer(listOf(LngLat(7.04, 51.0), end))
                    !r.through || 7.02 in spots -> error(442)
                    spots.isNotEmpty() && spots.all { it > 7.19 && it < 7.192 } -> answer(detour)
                    else -> answer(direct)
                }
            }
            val route = trafficRouter.liveRoute(direct, TravelMode.CAR, RouteOptions(), "live-1")
            assertEquals(detour, route.shape)
            assertTrue(route.passesClosure)
            assertFalse(route.timeRestricted)
            assertEquals(if (moved) 4 else 5, routeRequests().size)
        }
    }

    /**
     * The router moves the stops of a trip north by `live` metres, and by `through` when closures
     * are ignored (null: no answer). The requests that ignored them.
     */
    private fun answerMoved(live: List<Int>, through: List<Int>?): () -> List<Request> {
        http.requests.clear()
        http.on("/api/route/route") { r ->
            val off = if (r.through) through else live
            val stops = r.json["locations"]!!.jsonArray.mapIndexed { i, at ->
                LngLat(at.jsonObject["lon"]!!.jsonPrimitive.double, at.jsonObject["lat"]!!.jsonPrimitive.double + (off?.getOrNull(i) ?: 0) / 111_195.0)
            }
            if (off == null) HttpResponse(503, "{}") else ok(straight(stops))
        }
        return { routeRequests().filter { it.through } }
    }

    @Test
    fun `a stop the router moved away from a live closure is reached through it, and said`() = runTest {
        for ((stops, live, through) in listOf(
            Triple(listOf(dom, messe), listOf(1246, 0), emptyList<Int>()),
            Triple(listOf(dom, messe), listOf(0, 3861), emptyList()),
            Triple(listOf(dom, ehrenfeld, messe), listOf(0, 900, 0), emptyList()),
            // a hut 1 km from the road, which is closed
            Triple(listOf(dom, messe), listOf(0, 4000), listOf(0, 1000)),
        )) {
            val asked = answerMoved(live, through)
            assertTrue(router.routes(stops, TravelMode.CAR, RouteOptions()).first().passesClosure)
            assertEquals(1, asked().size)
            // a reroute as well
            assertTrue(router.liveRoute(stops, TravelMode.CAR, RouteOptions(), "live-1").passesClosure)
        }
    }

    @Test
    fun `a stop far from its route is refused only as an end, and only once no closure explains it`() = runTest {
        // east of Narva, in no country of ours
        val beyond = LngLat(28.207, 59.376)
        val asked = answerMoved(listOf(0, 6174), listOf(0, 283))
        assertTrue(router.liveRoute(listOf(LngLat(27.5, 59.36), beyond), TravelMode.CAR, RouteOptions(), "live-1").passesClosure)
        assertEquals(1, asked().size)
        // a round trip's point on its circle can be at sea: any way near it will do
        answerMoved(listOf(0, -24000, 0), listOf(0, -24000, 0))
        router.liveRoute(listOf(dom, LngLat(19.4, 54.7), dom), TravelMode.CAR, RouteOptions(), "live-2")
        // a detour leaves the route and comes back to it on a ferry; the stop itself is on none
        answerMoved(listOf(9000, 0, 9000), emptyList())
        assertNotNull(router.tripTime(listOf(LngLat(19.0, 55.0), dom, LngLat(19.2, 55.0)), TravelMode.CAR, RouteOptions(), live = true))
        assertEquals(
            listOf("{}", """{"exclude_ferry":true}""", "{}"),
            routeRequests().first().json["locations"]!!.jsonArray.map { it.jsonObject["search_filter"].toString() },
        )
        // nor does a truck lose the ferry when its stop is asked for again, on a road nearby
        http.requests.clear()
        fun Request.ferries() = json["locations"]!!.jsonArray.map { it.jsonObject["search_filter"]!!.jsonObject["exclude_ferry"] == null }
        http.on("/api/route/route") { r -> if (r.json["locations"]!!.jsonArray[1].jsonObject["radius"] == null) error(442) else ok(fixture("route/koeln-car.json")) }
        assertNotNull(router.tripTime(listOf(LngLat(19.0, 55.0), dom, LngLat(19.2, 55.0)), TravelMode.CAR, RouteOptions(vehicle = Vehicle.TRUCK), live = true))
        assertEquals(List(2) { listOf(true, false, true) }, routeRequests().map { it.ferries() })
    }

    @Test
    fun `a stop stays where a car can get to when no closure is why, or another road is about as near`() = runTest {
        for (through in listOf(listOf(0, 1200), listOf(0, 700), null)) {
            val asked = answerMoved(listOf(0, 1200), through)
            val route = router.liveRoute(listOf(dom, messe), TravelMode.CAR, RouteOptions(), "live-1")
            assertFalse(route.passesClosure)
            assertEquals(messe.lat + 1200 / 111_195.0, route.shape.last().lat, 1e-5)
            assertEquals(1, asked().size)
        }
        // the last metres on foot, and a trip planned ahead: not asked
        val near = answerMoved(listOf(0, 450), emptyList())
        assertFalse(router.liveRoute(listOf(dom, messe), TravelMode.CAR, RouteOptions(), "live-1").passesClosure)
        assertEquals(0, near().size)
        val planned = answerMoved(listOf(0, 3000), emptyList())
        val later = PlannedTime(atMs = 1_800_000_000_000, arriveBy = false)
        assertFalse(router.liveRoute(listOf(dom, messe), TravelMode.CAR, RouteOptions(), "live-1", planned = later).passesClosure)
        assertEquals(0, planned().size)
    }

    @Test
    fun `a place behind a closure has no time on its card, which can't show the warning`() = runTest {
        answerMoved(listOf(0, 3000), emptyList())
        assertNull(router.placeDuration(dom, messe, TravelMode.CAR, RouteOptions()))
        answerMoved(listOf(0, 3000), listOf(0, 3000))
        assertEquals(450.0, router.placeDuration(dom, messe, TravelMode.CAR, RouteOptions()))
    }

    @Test
    fun `a trip planned ahead has no live closures to pass`() = runTest {
        http.on("/api/route/route") { request -> if (request.timed) error(442) else ok(fixture("route/koeln-car.json")) }
        val later = PlannedTime(atMs = 1_800_000_000_000, arriveBy = false)
        val route = router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "live-1", planned = later)
        assertTrue(route.timeRestricted)
        assertFalse(route.passesClosure)
        assertTrue(routeRequests().none { it.through })
    }

    @Test
    fun `a street closed to cars at this hour gives the route outside those hours`() = runTest {
        http.on("/api/route/route") { request ->
            if (request.json["date_time"] != null) error(442) else ok(fixture("route/koeln-car.json"))
        }
        val route = router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "live-1")
        assertEquals(7_736.0, route.lengthM, 1e-6)
        // and says so: the previews warn, and navigation never switches to such a route by itself
        assertTrue(route.timeRestricted)
        val previews = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions())
        assertTrue(previews.isNotEmpty())
        assertTrue(previews.all { it.timeRestricted })
    }

    @Test
    fun `a route open at this hour is not marked as restricted`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        assertFalse(router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "live-1").timeRestricted)
    }

    @Test
    fun `no path for a walk is not tried again`() = runTest {
        http.on("/api/route/route") { error(442) }
        val e = failure { router.routes(listOf(dom, rheinpark), TravelMode.WALK, RouteOptions()) }
        assertTrue(e.noRoute)
        assertEquals(1, routeRequests().size)
    }

    @Test
    fun `no road near a point is no route`() = runTest {
        http.on("/api/route/route") { error(171) }
        val e = failure { router.routes(listOf(dom, LngLat(3.5, 54.5)), TravelMode.CAR, RouteOptions()) }
        assertTrue(e.noRoute)
        assertFalse(e.tooFar)
        assertEquals("No suitable edges near location", e.message)
    }

    @Test
    fun `a trip beyond the router's limit is too far`() = runTest {
        http.on("/api/route/route") { error(154) }
        val e = failure { router.routes(listOf(dom, rheinpark), TravelMode.WALK, RouteOptions()) }
        assertTrue(e.tooFar)
        assertFalse(e.noRoute)
        assertEquals(100_000.0, e.limitM)
    }

    @Test
    fun `a walk of more than 300 km as the crow flies is not even asked`() = runTest {
        val berlin = LngLat(13.4, 52.52)
        val e = failure { router.routes(listOf(dom, berlin), TravelMode.WALK, RouteOptions()) }
        assertTrue(e.tooFar)
        assertEquals(emptyList<Request>(), http.requests)
        // the stops count: Köln → Amsterdam → Köln is 420 km
        val amsterdam = LngLat(4.9, 52.37)
        assertTrue(failure { router.routes(listOf(dom, amsterdam, dom), TravelMode.WALK, RouteOptions()) }.tooFar)
        assertEquals(emptyList<Request>(), http.requests)
        // Köln → Amsterdam alone (210 km) is asked
        http.on("/api/route/route") { ok(fixture("route/koeln-walk-de.json")) }
        assertTrue(router.routes(listOf(dom, amsterdam), TravelMode.WALK, RouteOptions()).isNotEmpty())
    }

    @Test
    fun `the limit of each vehicle (valhalla-limits_sh)`() {
        assertEquals(300_000.0, routeLimitM(TravelMode.WALK, RouteOptions()), 0.0)
        assertEquals(450_000.0, routeLimitM(TravelMode.BIKE, RouteOptions()), 0.0)
        for (vehicle in listOf(Vehicle.CAR, Vehicle.TRUCK, Vehicle.MOTORCYCLE)) {
            assertEquals(ROAD_ROUTE_LIMIT_M, routeLimitM(TravelMode.CAR, RouteOptions(vehicle = vehicle)), 0.0)
        }
        assertEquals(300_000.0, routeLimitM(TravelMode.CAR, RouteOptions(vehicle = Vehicle.SCOOTER)), 0.0)
        // a rider's own speed: far from the bike's usual one the router has no lower bounds
        fun ride(bike: BikeType, kph: Double) =
            routeLimitM(TravelMode.BIKE, RouteOptions(bikeType = bike, speeds = mapOf(TravelMode.BIKE to kph)))
        for ((bike, kph) in listOf(BikeType.ROAD to 28.0, BikeType.CITY to 16.0, BikeType.CITY to 25.0)) {
            assertEquals(450_000.0, ride(bike, kph), 0.0)
        }
        for ((bike, kph) in listOf(BikeType.ROAD to 40.0, BikeType.CITY to 15.0, BikeType.MOUNTAIN to 25.0)) {
            assertEquals(300_000.0, ride(bike, kph), 0.0)
        }
    }

    @Test
    fun `a bike trip may be 450 km, a car trip any length`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-bike.json")) }
        val amsterdam = LngLat(4.9, 52.37)
        val hamburg = LngLat(9.99, 53.55)
        val berlin = LngLat(13.4, 52.52)
        val lisbon = LngLat(-9.14, 38.71)
        assertEquals(1, router.routes(listOf(dom, amsterdam), TravelMode.BIKE, RouteOptions()).size)
        val far = router.routes(listOf(dom, hamburg), TravelMode.BIKE, RouteOptions())
        assertEquals(1, far.size)
        // Berlin is 477 km away
        assertTrue(failure { router.routes(listOf(dom, berlin), TravelMode.BIKE, RouteOptions()) }.tooFar)
        assertTrue(failure { router.routes(listOf(dom, lisbon), TravelMode.BIKE, RouteOptions()) }.tooFar)
        assertEquals(1, router.routes(listOf(dom, lisbon), TravelMode.CAR, RouteOptions()).size)
        // nobody asked for such a ride yet, and it is a search of seconds: no tab time, no probes
        http.requests.clear()
        assertNull(router.modeDurations(listOf(dom, hamburg), RouteOptions(), TravelMode.CAR)[TravelMode.BIKE])
        assertEquals(emptyList<Route>(), router.moreAlternatives(far, listOf(dom, hamburg), RouteOptions()))
        assertEquals(emptyList<Request>(), http.requests.filter { "bicycle" in it.toString() })
    }

    @Test
    fun `no connection is a failure that is neither no route nor too far`() = runTest {
        val cause = ApiException("no connection")
        http.on("/api/route/route") { throw cause }
        val e = failure { router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()) }
        assertFalse(e.noRoute || e.tooFar)
        assertEquals("no connection", e.message)
        assertEquals(cause, e.cause)
    }

    @Test
    fun `an answer that is no JSON is a failure with the status`() = runTest {
        http.on("/api/route/route") { HttpResponse(502, "<html>Bad Gateway</html>") }
        val e = failure { router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()) }
        assertFalse(e.noRoute || e.tooFar)
        assertEquals("routing failed: HTTP 502", e.message)
    }

    @Test
    fun `an answer without a route is a failure`() = runTest {
        http.on("/api/route/route") { ok("{}") }
        assertEquals("routing failed: HTTP 200", failure { router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "x") }.message)
        http.on("/api/route/route") { HttpResponse(500, """{"error":"overloaded"}""") }
        assertEquals("overloaded", failure { router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "x") }.message)
    }

    // ---- one live route ----

    @Test
    fun `a route says when the phone's own router answered it`() = runTest {
        // RoutingHttp marks its own answers (no server in reach): no live traffic in those
        http.on("/api/route/route") { HttpResponse(200, fixture("route/koeln-car.json"), local = true) }
        assertTrue(router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "x").onPhone)
        val previews = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions())
        assertTrue(previews.isNotEmpty())
        assertTrue(previews.all { it.onPhone })
        // … and its time for a stretch is none "with the traffic of now"
        http.on("/api/route/trace_route") { HttpResponse(200, fixture("trace/koeln-car-time.json"), local = true) }
        assertNull(router.liveTimeS(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()))
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        assertFalse(router.liveRoute(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions(), "x").onPhone)
    }

    @Test
    fun `slower than usual is only said of two answers of the server`() = runTest {
        // with live traffic from the server, the usual time from the phone (the server gave
        // no second answer in time): two graphs, no delay to tell
        http.on("/api/route/route") { request ->
            if (request.live) ok(withTripTime(fixture("route/koeln-car.json"), 2_000.0))
            else HttpResponse(200, withTripTime(fixture("route/koeln-car.json"), 1_000.0), local = true)
        }
        val mixed = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).first()
        assertNull(mixed.baselineTimeS)
        assertNull(mixed.trafficDelayS)
        // both from the server: the delay as before
        http.on("/api/route/route") { request -> ok(withTripTime(fixture("route/koeln-car.json"), if (request.live) 2_000.0 else 1_000.0)) }
        val both = router.routes(listOf(ehrenfeld, messe), TravelMode.CAR, RouteOptions()).first()
        assertEquals(1_000.0, both.baselineTimeS!!, 1e-6)
    }

    @Test
    fun `a live route is one request with the traffic of now and nothing else`() = runTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        val route = router.liveRoute(listOf(LngLat(6.921276, 50.952444), messe), TravelMode.CAR, RouteOptions(), "live-7")

        assertEquals("live-7", route.id)
        assertEquals(6_648.0, route.lengthM, 1e-6)
        assertEquals(1_090.513, route.timeS, 1e-9)
        assertNull(route.baselineTimeS)
        assertEquals(listOf("Innere Kanalstraße", "Hüttenstraße"), route.via)
        val request = http.requests.single()
        assertEquals("/api/route/route", request.path)
        assertTrue(request.live)
        assertNull(request.json["alternates"])
        assertEquals("""{"type":0}""", request.json["date_time"].toString())
    }

    // ---- the time of the rest of a route ----

    @Test
    fun `times a shape with the traffic of now`() = runTest {
        http.on("/api/route/trace_route") { ok(fixture("trace/koeln-car-time.json")) }
        val route = routeFixture("route/koeln-car.json")
        assertEquals(1_111.699, router.liveTimeS(route.shape, TravelMode.CAR, RouteOptions(avoidTolls = true))!!, 1e-9)

        val json = http.requests.single().json
        assertEquals(route.shape, decodePolyline(json["encoded_polyline"].text!!, 6))
        assertEquals("walk_or_snap", json["shape_match"].text)
        assertEquals("auto", json["costing"].text)
        assertEquals("none", json["directions_type"].text)
        assertEquals("""{"type":0}""", json["date_time"].toString())
        assertEquals("0.0", json.at("costing_options", "auto", "use_tolls").text)
        assertEquals("current", json.at("costing_options", "auto", "speed_types")!!.jsonArray.last().text)
    }

    // ~111 km per degree of latitude: 222 km, two pieces of at most 150 km
    private val longShape = List(201) { LngLat(7.0, 50 + it * 0.01) }

    @Test
    fun `times a long shape in pieces and adds them up`() = runTest {
        http.on("/api/route/trace_route") { ok(fixture("trace/koeln-car-time.json")) }
        assertEquals(2 * 1_111.699, router.liveTimeS(longShape, TravelMode.CAR, RouteOptions())!!, 1e-6)
        val pieces = http.requests.map { decodePolyline(it.json["encoded_polyline"].text!!, 6) }
        assertEquals(2, pieces.size)
        assertTrue(pieces.all { lineLength(it) <= 150_000 })
        assertEquals(longShape.first(), pieces[0].first())
        assertEquals(pieces[0].last(), pieces[1].first())
        assertEquals(longShape.last(), pieces[1].last())
    }

    // 08:00 in Germany
    private val eight = java.time.Instant.parse("2026-12-03T07:00:00Z").toEpochMilli()

    @Test
    fun `times both sides of a turnaround after driving past an earlier stop`() = runTest {
        http.on("/api/route/trace_route") {
            val time = if (http.requests.size == 1) 600 else 900
            ok("""{"trip":{"summary":{"time":$time}}}""")
        }
        val shape = listOf(7.0, 7.01, 7.02, 7.01, 7.0).map { LngLat(it, 52.0) }
        // The remaining shape starts at index 3 of the original route.
        val stop = routeFixture("route/koeln-car-stop.json").maneuvers.single { it.stop != null }
        val maneuvers = listOf(
            stop.copy(beginShapeIndex = 1),
            stop.copy(stop = null, beginShapeIndex = 4),
            stop.copy(stop = 2, beginShapeIndex = 5),
        )
        val stops = stopShapeIndices(maneuvers, 3)
        assertEquals(1_500.0, router.liveTimeS(shape, TravelMode.CAR, RouteOptions(), stops, eight)!!, 1e-9)
        val pieces = http.requests.map { decodePolyline(it.json["encoded_polyline"].text!!, 6) }
        assertEquals(listOf(shape.take(3), shape.drop(2)), pieces)
        assertEquals("""{"type":1,"value":"2026-12-03T08:10"}""", http.requests[1].json["date_time"].toString())
        // after an hour at the stop the second piece departs an hour later, the drive takes as long
        http.requests.clear()
        assertEquals(1_500.0, router.liveTimeS(shape, TravelMode.CAR, RouteOptions(), stops, eight, listOf(3600))!!, 1e-9)
        assertEquals("""{"type":1,"value":"2026-12-03T09:10"}""", http.requests[1].json["date_time"].toString())
    }

    @Test
    fun `discards a trace that still split the trip into alternates`() = runTest {
        http.on("/api/route/trace_route") {
            ok("""{"trip":{"summary":{"time":1801}},"alternates":[{"trip":{"summary":{"time":2005}}}]}""")
        }
        assertNull(router.liveTimeS(longShape, TravelMode.CAR, RouteOptions()))
    }

    @Test
    fun `times each piece of a long shape from when the car gets there`() = runTest {
        // the first piece takes 66 min 40 s: the second one departs at 09:06:40, so 09:07
        http.on("/api/route/trace_route") {
            ok(withTripTime(fixture("trace/koeln-car-time.json"), if (http.requests.size == 1) 4_000.0 else 3_000.0))
        }
        assertEquals(7_000.0, router.liveTimeS(longShape, TravelMode.CAR, RouteOptions(), nowMs = eight)!!, 1e-9)
        assertEquals(
            listOf("""{"type":0}""", """{"type":1,"value":"2026-12-03T09:07"}"""),
            http.requests.map { it.json["date_time"].toString() },
        )
    }

    @Test
    fun `asks no further once a piece can't be timed`() = runTest {
        http.on("/api/route/trace_route") { error(443) }
        assertNull(router.liveTimeS(longShape, TravelMode.CAR, RouteOptions()))
        assertEquals(1, http.requests.size)
    }

    @Test
    fun `a piece departs now within the first half minute, else the minute the car gets there`() {
        fun after(s: Double) = departure(eight, s, ehrenfeld).toString()
        assertEquals("""{"type":0}""", after(0.0))
        assertEquals("""{"type":0}""", after(29.0))
        assertEquals("""{"type":1,"value":"2026-12-03T08:01"}""", after(30.0))
        assertEquals("""{"type":1,"value":"2026-12-03T08:01"}""", after(89.0))
        // German local time, also across midnight
        assertEquals("""{"type":1,"value":"2026-12-04T01:00"}""", after(17 * 3600.0))
    }

    @Test
    fun `has no time when a piece can't be timed`() = runTest {
        val answers = listOf<suspend () -> HttpResponse>(
            { error(443) },
            { throw ApiException("timeout") },
            { ok("not json") },
            { ok("""{"trip":{"summary":{}}}""") },
        )
        for (second in answers) {
            val http = FakeHttp()
            http.on("/api/route/trace_route") { if (http.requests.size == 1) ok(fixture("trace/koeln-car-time.json")) else second() }
            assertNull(Router(http, { "en-US" }) { "" }.liveTimeS(longShape, TravelMode.CAR, RouteOptions()))
            assertEquals(2, http.requests.size)
        }
        assertNull(router.liveTimeS(emptyList(), TravelMode.CAR, RouteOptions()))
    }

    // ---- busy stretches ----

    @Test
    fun `compares the live speed with the usual one`() {
        assertNull(congestionLevel(80.0, 100.0))
        assertEquals(CongestionLevel.MODERATE, congestionLevel(60.0, 100.0))
        assertEquals(CongestionLevel.SLOW, congestionLevel(30.0, 100.0))
        assertEquals(CongestionLevel.JAM, congestionLevel(10.0, 100.0))
        assertNull(congestionLevel(10.0, 0.0))
        // the borders: three quarters, half, a quarter of the usual speed
        assertNull(congestionLevel(75.0, 100.0))
        assertEquals(CongestionLevel.MODERATE, congestionLevel(50.0, 100.0))
        assertEquals(CongestionLevel.SLOW, congestionLevel(25.0, 100.0))
        assertEquals(CongestionLevel.JAM, congestionLevel(0.0, 100.0))
        assertNull(congestionLevel(Double.NaN, 100.0))
        assertNull(congestionLevel(-1.0, 100.0))
    }

    private fun edge(from: Int, to: Int, current: Double?, normal: Double?) =
        VEdge(begin_shape_index = from, end_shape_index = to, speeds_non_faded = VSpeeds(current, normal))

    @Test
    fun `merges neighbouring edges of one level and skips those without live data`() {
        // the values of a real trace_attributes answer on the A27 near Breda (2026-11-27)
        val shape = List(8) { LngLat(4.8 + it * 0.001, 51.6) }
        val spans = congestionSpans(
            listOf(edge(0, 1, null, 94.0), edge(1, 3, 12.0, 36.0), edge(3, 5, 14.0, 40.0), edge(5, 7, 56.0, 85.0)),
            shape,
        )
        assertEquals(listOf(CongestionLevel.SLOW to 5, CongestionLevel.MODERATE to 3), spans.map { it.level to it.coordinates.size })
        assertEquals(shape.subList(1, 6), spans[0].coordinates)
    }

    @Test
    fun `does not merge stretches of one level that are apart`() {
        val shape = List(8) { LngLat(4.8 + it * 0.001, 51.6) }
        val spans = congestionSpans(listOf(edge(0, 2, 10.0, 100.0), edge(2, 4, 90.0, 100.0), edge(4, 6, 10.0, 100.0)), shape)
        assertEquals(listOf(shape.subList(0, 3), shape.subList(4, 7)), spans.map { it.coordinates })
    }

    @Test
    fun `cuts a busy stretch off at the end of the shape it has`() {
        // the web app's shape.slice(from, to + 1): what is there of the stretch
        val shape = List(5) { LngLat(4.8 + it * 0.001, 51.6) }
        val spans = congestionSpans(listOf(edge(2, 9, 10.0, 100.0), edge(9, 12, 10.0, 100.0), edge(20, 22, 30.0, 100.0)), shape)
        assertEquals(listOf(shape.subList(2, 5)), spans.map { it.coordinates })
    }

    @Test
    fun `finds the jam on the A27 in Valhalla's answer`() = runTest {
        http.on("/api/route/trace_attributes") { ok(fixture("trace/utrecht-a27-congestion.json")) }
        val matched = decodePolyline(fixtureJson("trace/utrecht-a27-congestion.json")["shape"].text!!, 6)
        val route = routeFixture("route/koeln-car.json").copy(shape = matched)
        val spans = router.congestion(route)

        // 52 of 95 km/h on the first 300 m, then 12 km/h
        assertEquals(listOf(CongestionLevel.MODERATE, CongestionLevel.JAM), spans.map { it.level })
        assertEquals(matched.subList(0, 3), spans[0].coordinates)
        assertEquals(matched.subList(2, 18), spans[1].coordinates)

        val request = http.requests.single()
        assertEquals(listOf("shape", "edge.speeds_non_faded", "edge.begin_shape_index", "edge.end_shape_index"), request.wants())
        assertEquals("""{"auto":{"speed_types":["freeflow","constrained","predicted","current"]}}""", request.json["costing_options"].toString())
        assertEquals("""{"type":0}""", request.json["date_time"].toString())
        assertEquals("walk_or_snap", request.json["shape_match"].text)
    }

    @Test
    fun `has no busy stretches where there are no live speeds or no answer`() = runTest {
        val route = routeFixture("route/koeln-car.json")
        http.on("/api/route/trace_attributes") { ok(fixture("trace/koeln-car-congestion.json")) }
        assertEquals(emptyList<Any>(), router.congestion(route))
        http.on("/api/route/trace_attributes") { error(171) }
        assertEquals(emptyList<Any>(), router.congestion(route))
        http.on("/api/route/trace_attributes") { throw ApiException("timeout") }
        assertEquals(emptyList<Any>(), router.congestion(route))
    }

    // ---- speed limits ----

    @Test
    fun `merges consecutive edges and maps 'unlimited' to no limit`() {
        val spans = speedLimitSpans(
            listOf(
                VEdge(speed_limit = JsonPrimitive(50), length = 0.2),
                VEdge(speed_limit = JsonPrimitive(50), length = 0.3),
                VEdge(length = 0.1), // unknown
                VEdge(speed_limit = JsonPrimitive(120), length = 1.0),
                VEdge(speed_limit = JsonPrimitive("unlimited"), length = 2.0),
            ),
            1000.0,
        )
        assertEquals(
            listOf(SpeedLimitSpan(1000.0, 1500.0, 50), SpeedLimitSpan(1600.0, 2600.0, 120), SpeedLimitSpan(2600.0, 4600.0, null)),
            spans,
        )
        assertEquals(SpeedLimit(known = true, kph = 50), speedLimitAt(spans, 1200.0))
        assertEquals(SpeedLimit(known = false, kph = null), speedLimitAt(spans, 1550.0))
        assertEquals(SpeedLimit(known = true, kph = null), speedLimitAt(spans, 3000.0))
        // a span ends where the next begins
        assertEquals(SpeedLimit(known = true, kph = 120), speedLimitAt(spans, 1600.0))
        assertEquals(SpeedLimit(known = false, kph = null), speedLimitAt(spans, 4600.0))
    }

    @Test
    fun `a crossing can keep the earlier unit, with no sign when both sides or neither match`() {
        val admins = listOf(VAdmin("IE"), VAdmin("GB"))
        fun crossing(limit: Int, after: Int): SpeedLimit {
            val edges = listOf(50, limit, after).mapIndexed { i, kph ->
                VEdge(length = 0.111, speed_limit = JsonPrimitive(kph), end_node = VEndNode(if (i == 0) 0 else 1))
            }
            return speedLimitAt(speedLimitSpans(edges, 0.0, admins), 170.0)
        }
        assertEquals(SpeedLimit(known = true, kph = 50, mph = false), crossing(50, 48))
        assertFalse(crossing(60, 48).known)
        assertFalse(crossing(50, 50).known)
    }

    @Test
    fun `takes no limit from a value that can't be one`() {
        val spans = speedLimitSpans(
            listOf(
                VEdge(speed_limit = JsonPrimitive(0), length = 0.1),
                VEdge(speed_limit = JsonPrimitive(255), length = 0.1),
                VEdge(speed_limit = JsonPrimitive("walk"), length = 0.1),
                VEdge(speed_limit = JsonPrimitive(30), length = 0.1),
            ),
            0.0,
        )
        assertEquals(1, spans.size)
        assertEquals(30, spans[0].kph)
        assertEquals(300.0, spans[0].fromM, 1e-6)
    }

    @Test
    fun `reads the limits along the way to Düsseldorf, with the open stretch of the A 57`() = runTest {
        http.on("/api/route/trace_attributes") { ok(fixture("trace/duesseldorf-speed-limits.json")) }
        val route = routeFixture("route/koeln-duesseldorf-alternatives.json")
        val spans = router.speedLimits(route)

        assertEquals(listOf(50, 100, null, 120, 100), spans.take(5).map { it.kph })
        // 74 m of car park without a limit, then 50 in town
        assertEquals(74.0, spans[0].fromM, 0.5)
        assertEquals(1_229.0, spans[0].toM, 0.5)
        // 18.8 km without a limit
        assertEquals(7_918.0, spans[2].fromM, 0.5)
        assertEquals(26_737.0, spans[2].toM, 0.5)
        assertEquals(SpeedLimit(known = true, kph = null), speedLimitAt(spans, 15_000.0))
        assertEquals(SpeedLimit(known = true, kph = 100), speedLimitAt(spans, 5_000.0))
        assertEquals(SpeedLimit(known = false, kph = null), speedLimitAt(spans, 30.0))
        assertEquals(30, spans.last().kph)

        val request = http.requests.single()
        assertEquals(listOf("edge.speed_limit", "edge.length", "edge.tunnel", "edge.begin_shape_index", "edge.end_shape_index", "shape"), request.wants())
        assertEquals("walk_or_snap", request.json["shape_match"].text)
        assertEquals("auto", request.json["costing"].text)
        assertEquals(route.shape, decodePolyline(request.json["encoded_polyline"].text!!, 6))
    }

    // ---- lanes (routeDetails.ts lanesOf, laneIcon) ----

    @Test
    fun `the lanes before the maneuvers come from trace_route in OSRM format, where some are wrong`() = runTest {
        http.on("/api/route/trace_route") { ok(fixture("trace/koeln-car-lanes.json")) }
        locale = "de-DE"
        val route = routeFixture("route/koeln-car.json")
        val lanes = router.lanes(route)

        // the exits and the fork; the right turns at the end have no lanes in the map
        assertEquals(setOf(3, 4, 5, 7), lanes.keys)
        assertEquals(listOf(false, false, false, false, true), lanes.getValue(3).map { it.valid })
        assertEquals(listOf("left", "left", "straight", "straight", "right"), lanes.getValue(3).map { it.arrow })
        assertEquals(listOf("slight left", "slight right", "slight right"), lanes.getValue(4).map { it.arrow })
        // a lane for straight on and right, to take for the right turn: drawn as right
        assertEquals(Lane(listOf("straight", "right"), valid = true, validIndication = "right"), lanes.getValue(5).last())
        assertEquals("right", lanes.getValue(5).last().arrow)

        val request = http.requests.single()
        assertEquals("osrm", request.json["format"].text)
        assertEquals("walk_or_snap", request.json["shape_match"].text)
        assertEquals("auto", request.json["costing"].text)
        assertEquals("de-DE", request.json.at("directions_options", "language").text)
        assertEquals(route.shape, decodePolyline(request.json["encoded_polyline"].text!!, 6))
    }

    @Test
    fun `no lanes when the trace fails, and a long route asks per piece`() = runTest {
        val route = routeFixture("route/koeln-car.json")
        http.on("/api/route/trace_route") { error(171) }
        assertEquals(emptyMap<Int, List<Lane>>(), router.lanes(route))
        http.on("/api/route/trace_route") { throw ApiException("timeout") }
        assertEquals(emptyMap<Int, List<Lane>>(), router.lanes(route))
        http.on("/api/route/trace_route") { ok("not json") }
        assertEquals(emptyMap<Int, List<Lane>>(), router.lanes(route))
        http.requests.clear()
        http.on("/api/route/trace_route") { ok("{}") }
        router.lanes(route.copy(shape = longShape))
        assertEquals(2, http.requests.size)
    }

    @Test
    fun `a lane is drawn with the indication that applies to it`() {
        // web: routeDetails.test.ts "laneIcon"
        assertEquals("right", Lane(listOf("straight", "right"), valid = true, validIndication = "right").arrow)
        assertEquals("slight left", Lane(listOf("slight left"), valid = false).arrow)
        assertEquals("straight", Lane(emptyList(), valid = false).arrow)
        assertEquals("straight", Lane(listOf("merge to left"), valid = false).arrow)
        // a wrong lane shows its first arrow, not the one it would have for the turn
        assertEquals("straight", Lane(listOf("straight", "right"), valid = false, validIndication = "right").arrow)
    }

    @Test
    fun `tries plain map matching when the exact match of the shape fails`() = runTest {
        http.on("/api/route/trace_attributes") { request ->
            if (request.json["shape_match"].text == "walk_or_snap") error(443) else ok(fixture("trace/koeln-car-speed-limits.json"))
        }
        val spans = router.speedLimits(routeFixture("route/koeln-car.json"))
        assertEquals(listOf("walk_or_snap", "map_snap"), http.requests.map { it.json["shape_match"].text })
        // otherwise the same question
        assertEquals(http.requests[0].json - "shape_match", http.requests[1].json - "shape_match")
        assertEquals(50, spans.first().kph)
        assertEquals(30, spans.last().kph)
    }

    @Test
    fun `has no limits when the roads of the route can't be read`() = runTest {
        val route = routeFixture("route/koeln-car.json")
        // another error than the failed exact match: not asked again
        http.on("/api/route/trace_attributes") { error(171) }
        assertEquals(emptyList<SpeedLimitSpan>(), router.speedLimits(route))
        assertEquals(1, http.requests.size)
        // map matching fails too
        http.on("/api/route/trace_attributes") { error(443) }
        assertEquals(emptyList<SpeedLimitSpan>(), router.speedLimits(route))
        assertEquals(3, http.requests.size)
        http.on("/api/route/trace_attributes") { throw ApiException("timeout") }
        assertEquals(emptyList<SpeedLimitSpan>(), router.speedLimits(route))
        http.on("/api/route/trace_attributes") { ok("not json") }
        assertEquals(emptyList<SpeedLimitSpan>(), router.speedLimits(route))
    }

    @Test
    fun `the limits of the second piece of a long route start where that piece starts on the route`() = runTest {
        // the matched edges of a piece never add up to exactly its length on the route
        http.on("/api/route/trace_attributes") {
            if (http.requests.size == 1) ok("""{"edges":[{"speed_limit":130,"length":149.2}]}""")
            else ok("""{"edges":[{"speed_limit":100,"length":10.0}]}""")
        }
        val route = routeFixture("route/koeln-car.json").copy(shape = longShape)
        val spans = router.speedLimits(route)

        val firstPiece = decodePolyline(http.requests[0].json["encoded_polyline"].text!!, 6)
        assertEquals(2, http.requests.size)
        assertEquals(listOf(130, 100), spans.map { it.kph })
        assertEquals(0.0, spans[0].fromM, 0.0)
        // like the web app: the distance along the route (cum[start]), not the sum of the edges before
        assertEquals(lineLength(firstPiece), spans[1].fromM, 1.0)
        assertEquals(lineLength(firstPiece) + 10_000, spans[1].toM, 1.0)
    }

    @Test
    fun `an early limit survives an overlapping match and a missing piece without filling the gap`() = runTest {
        val shape = (50..54).map { LngLat(7.0, it.toDouble()) }
        val route = routeFixture("route/koeln-car.json").copy(shape = shape, costing = "truck")
        http.on("/api/route/trace_attributes") {
            when (http.requests.size) {
                1 -> ok("""{"edges":[{"speed_limit":80,"length":112}]}""")
                2 -> ok("""{"edges":[{"speed_limit":50,"length":110}]}""")
                3 -> throw ApiException("timeout")
                else -> ok("""{"edges":[{"speed_limit":"unlimited","length":1}]}""")
            }
        }
        val snapshots = mutableListOf<List<SpeedLimitSpan>>()
        val spans = router.speedLimits(route) { limits, _ -> snapshots += limits }
        assertEquals(4, http.requests.size)
        assertTrue(http.requests.all { it.json["costing"].text == "truck" })
        assertEquals(listOf(80, 50, null), spans.map { it.kph })
        assertEquals(listOf(spans.take(1), spans.take(2), spans), snapshots)
        for (prefix in snapshots) assertEquals(80, speedLimitAt(prefix, 111_500.0).kph)
        assertEquals(50, speedLimitAt(spans, 112_000.0).kph)
        assertFalse(speedLimitAt(spans, 300_000.0).known)
        assertEquals(SpeedLimit(true, null), speedLimitAt(spans, 334_000.0))
    }

    // ---- "via" labels ----

    // Freiburg → Konstanz: both routes were "via B31, B33"; the second turns off at Hüfingen
    private fun labelled(via: List<String>, lengthM: Double, roads: Map<String, Double>) =
        Route(id = "r", mode = TravelMode.CAR, shape = emptyList(), maneuvers = emptyList(), lengthM = lengthM, timeS = 1.0, via = via, roads = roads)
    private val bestLabelled = labelled(listOf("B31", "B33"), 125_000.0, mapOf("B31" to 70_000.0, "B33" to 29_000.0, "A81" to 20_000.0))
    private val altLabelled = labelled(
        listOf("B31", "B33"),
        138_000.0,
        mapOf("B31" to 61_000.0, "B33" to 29_000.0, "A81" to 33_000.0, "B27" to 9_000.0, "E 41" to 33_000.0),
    )

    @Test
    fun `names the road an alternative has to itself when the labels would be the same`() {
        val (a, b) = distinctVia(listOf(bestLabelled, altLabelled))
        assertEquals(listOf("B31", "B33"), a.via)
        // 13 km more A81 than the best route (the E 41 is the same road)
        assertEquals(listOf("A81", "B31"), b.via)
    }

    @Test
    fun `leaves labels that already differ, and routes without road lengths`() {
        val other = altLabelled.copy(via = listOf("B27", "B31"))
        assertTrue(distinctVia(listOf(bestLabelled, other))[1] === other)
        val bare = altLabelled.copy(roads = emptyMap())
        assertTrue(distinctVia(listOf(bestLabelled, bare))[1] === bare)
    }

    @Test
    fun `keeps the label when no road is the alternative's own`() {
        val close = altLabelled.copy(roads = mapOf("B31" to 70_000.0, "B33" to 29_000.0, "A81" to 20_500.0))
        assertEquals(listOf("B31", "B33"), distinctVia(listOf(bestLabelled, close))[1].via)
    }

    @Test
    fun `compares with every earlier route, in either order of the names`() {
        // the B27 is the second route's too: only the L185 is the third's own
        val third = altLabelled.copy(
            via = listOf("B33", "B31"),
            roads = mapOf("B31" to 60_000.0, "B33" to 29_000.0, "B27" to 9_000.0, "L185" to 8_000.0),
        )
        val (_, b, c) = distinctVia(listOf(bestLabelled, altLabelled, third))
        assertEquals(listOf("A81", "B31"), b.via)
        assertEquals(listOf("L185", "B33"), c.via)
    }

    @Test
    fun `names the roads that carry most of the route, as refs`() {
        // Köln → Düsseldorf: maneuver names said "K 4" for 26 km of A 57
        val lengths = linkedMapOf("A 57" to 25.0, "A 46" to 4.0, "Auf'm Hennekamp" to 1.2, "K 4" to 1.2)
        assertEquals(listOf("A57", "A46"), pickVia(lengths, 39.8))
    }

    @Test
    fun `prefers national refs over European route numbers`() {
        assertEquals(listOf("A3"), pickVia(linkedMapOf("E 35" to 50.0, "A 3" to 49.0), 100.0))
        // alone, the European number is the name
        assertEquals(listOf("E35"), pickVia(linkedMapOf("E 35" to 50.0), 100.0))
    }

    @Test
    fun `drops minor roads below 10 percent of the route`() {
        assertEquals(listOf("Hauptstraße"), pickVia(linkedMapOf("Hauptstraße" to 9.0, "Nebenweg" to 0.5), 10.0))
        assertEquals(emptyList<String>(), pickVia(emptyMap(), 10.0))
    }

    // ---- costing options ----

    @Test
    fun `costing options carry the avoid switches and live traffic for cars only`() {
        assertEquals(
            """{"auto":{"use_ferry":0.5,"use_tolls":0.0,"use_highways":0.5,"speed_types":["freeflow","constrained","predicted"]}}""",
            costingOptions(TravelMode.CAR, RouteOptions(avoidTolls = true), live = false).toString(),
        )
        assertEquals(
            """{"auto":{"use_ferry":0.0,"use_tolls":0.5,"use_highways":0.0,"speed_types":["freeflow","constrained","predicted","current"]}}""",
            costingOptions(TravelMode.CAR, RouteOptions(avoidHighways = true, avoidFerries = true), live = true).toString(),
        )
        assertEquals(
            """{"bicycle":{"use_ferry":0.5,"bicycle_type":"Hybrid"}}""",
            costingOptions(TravelMode.BIKE, RouteOptions(avoidTolls = true), live = true).toString(),
        )
        assertEquals(
            """{"pedestrian":{"use_ferry":0.0,"walkway_factor":0.75,"sidewalk_factor":0.85,"use_tracks":0.8}}""",
            costingOptions(TravelMode.WALK, RouteOptions(avoidFerries = true), live = true).toString(),
        )
    }

    @Test
    fun `a sign lists each road once and at most three`() {
        val trip = lenientJson.decodeFromString<VResponse>(
            // (the shape: two points, a route needs a line)
            """{"trip":{"legs":[{"shape":"_p~iF~ps|U_ulLnnqC","maneuvers":[{"type":20,"instruction":"x","sign":{
                "exit_number_elements":[{"text":"16"},{"text":"17"}],
                "exit_branch_elements":[{"text":"B 75"},{"text":"B 75"},{"text":"A 1"},{"text":"A 7"},{"text":"A 255"}],
                "exit_toward_elements":[{"text":""},{"text":"Hamburg"}],
                "exit_name_elements":[{"text":"Kreuz Köln-Ost"}]}}]}],"summary":{}}}""",
        ).trip!!
        val route: Route = toRoute(trip, "r0", TravelMode.CAR) { "" }
        assertEquals(
            ManeuverSign(exitNumber = "16", branch = listOf("B 75", "A 1", "A 7"), toward = listOf("Hamburg"), name = "Kreuz Köln-Ost"),
            route.maneuvers.single().sign,
        )
    }
}
