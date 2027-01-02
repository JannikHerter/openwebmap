package org.openwebmap.app.core.nav

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonArray
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.api.ChargeLocation
import org.openwebmap.app.core.api.AlongPlace
import org.openwebmap.app.core.api.ChargingStop
import org.openwebmap.app.core.api.battery
import org.openwebmap.app.core.api.chargePlan
import org.openwebmap.app.core.api.Use
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.testing.GermanStrings
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.SpeedLimit
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.CongestionLevel
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.testing.EnglishStrings
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.FakeVoice
import org.openwebmap.app.testing.Request
import org.openwebmap.app.testing.at
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.fixtureJson
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.routeFixture
import org.openwebmap.app.testing.text
import org.openwebmap.app.testing.withTripTime
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Navigation on virtual time along a recorded car route through Köln (Ehrenfeld → Koelnmesse,
 * 7.7 km, 19 min): what the driver hears and sees, and what the session asks the server.
 * The intended behaviour is the web app's nav/Navigation.tsx.
 */
@OptIn(ExperimentalCoroutinesApi::class)
open class NavigationSessionTest {
    /** The rules of the drive: `SharedNavigationSessionTest` runs all of this with those in Rust. */
    protected open val rules: (Route, List<Place>) -> DriveRules = ::OldDrive

    private class StationTrip {
        val route = routeFixture("route/koeln-car-stop.json")
        val station = Place(id = "N3", name = "Hauptbahnhof", lngLat = LngLat(6.9573, 50.9430))
        val shape = route.shape
        val along by lazy { cumulative(shape) }
        val stopM by lazy { snapToLine(shape, station.lngLat)!!.alongM }
        fun at(m: Double) = pointAlong(shape, along, m).point
    }

    private val http = FakeHttp()
    private val voice = FakeVoice()
    private val strings = EnglishStrings()
    private val router = Router(http, { strings.locale }, arriveAtStop = strings::arriveAtStop)
    private val traffic = TrafficApi(http)

    private val route = routeFixture("route/koeln-car.json")
    private val cum = cumulative(route.shape)
    private val totalM = cum.last()
    private val start = Place(id = "N1", name = "Venloer Straße", lngLat = LngLat(6.9183, 50.9512))
    private val goal = Place(id = "N2", name = "Koelnmesse", lngLat = LngLat(6.9805, 50.9423))
    private val trip = listOf(start, goal)

    /** The traffic service's answer for the route: the reports near it. */
    private var reports: List<JsonObject> = emptyList()

    /** Its answer for the closures around the route (`closing=1`); null: the same as `reports`. */
    private var closuresAround: List<JsonObject>? = null

    /** What the session heard of the traffic (on the test's virtual time). */
    private lateinit var known: KnownTraffic

    /** The lookups of the reports on the route (not of the closures around it). */
    private fun onRouteLookups() = http.to("/api/traffic/v1/events/along").filter { it.param("closing") == null }

    /** Virtual time of each route request (reroutes and "is there a faster way"). */
    private val routeRequestsAt = ArrayList<Long>()
    private var now: () -> Long = { 0 }

    @Before
    fun server() {
        http.on("/api/traffic/v1/events/along") { request ->
            val answer = if (request.param("closing") == "1") closuresAround ?: reports else reports
            ok(buildJsonObject { put("type", "FeatureCollection"); putJsonArray("features") { answer.forEach { add(it) } } }.toString())
        }
        http.on("/api/route/trace_attributes") { request ->
            val wanted = request.json.at("filters", "attributes")!!.jsonArray.map { it.text }
            when {
                "edge.speed_limit" in wanted -> ok(fixture("trace/koeln-car-speed-limits.json"))
                "edge.speeds_non_faded" in wanted -> ok(fixture("trace/koeln-car-congestion.json"))
                else -> null
            }
        }
        http.on("/api/route/trace_route") { request ->
            if (request.json["format"].text == "osrm") ok(fixture("trace/koeln-car-lanes.json")) else null
        }
        http.onRequest = { if (it.path == "/api/route/route" && !it.asksForClosure) routeRequestsAt += now() }
    }

    /** The recorded answers don't end at every stop asked for: the router then asks if a closure is why. */
    private val Request.asksForClosure get() = "\"ignore_closures\":true" in body.orEmpty()

    private fun routeRequests() = http.to("/api/route/route").filter { !it.asksForClosure }

    private inner class Nav(val test: TestScope, val session: NavigationSession) {
        val state: NavState get() = checkNotNull(session.state.value) { "not navigating" }

        /** Lets `ms` of virtual time pass, with everything that is due in it. */
        fun advance(ms: Long) {
            test.testScheduler.advanceTimeBy(ms)
            test.testScheduler.runCurrent()
        }

        /**
         * Time passes while the device keeps reporting the spot it reported last, as a car
         * with GPS does (without positions the session rightly treats the car as lost).
         */
        fun driveOn(ms: Long) {
            var left = ms
            while (left > 0) {
                val step = minOf(left, 5_000L)
                advance(step)
                left -= step
                if (left > 0) session.state.value?.fix?.let(session::onFix)
            }
        }

        /** Lets what was started (requests, answers) run without time passing. */
        fun settle() = test.testScheduler.runCurrent()

        /** A second at a time: the state after each one. */
        fun drive(seconds: Int): List<NavState> = List(seconds) {
            advance(1000)
            state
        }
    }

    private fun navTest(block: suspend Nav.() -> Unit) = runTest {
        // the scope the app gives the session: it outlives the screens, here the test ends it
        val scope = CoroutineScope(StandardTestDispatcher(testScheduler))
        now = { testScheduler.currentTime }
        known = KnownTraffic { testScheduler.currentTime }
        try {
            Nav(this, NavigationSession(scope, router, traffic, strings, voice, known, { trafficKnown }, rules)).block()
        } finally {
            scope.cancel()
        }
    }

    private fun onRoute(alongM: Double, of: Route = route): LngLat =
        pointAlong(of.shape, cumulative(of.shape), alongM).point

    /** 150 m beside the route: well off it. */
    private fun beside(alongM: Double, of: Route = route): LngLat {
        val p = onRoute(alongM, of)
        val east = LngLat(p.lon + 150 / (111_320 * cos(p.lat * PI / 180)), p.lat)
        val north = LngLat(p.lon, p.lat + 150 / 110_540.0)
        // where the route runs east, north of it
        return listOf(east, north).first { snapToLine(of.shape, it)!!.distanceM > 100 }
    }

    private fun fix(at: LngLat, accuracyM: Double = 5.0) = Fix(at, speedMps = 10.0, accuracyM = accuracyM)

    private fun lonLat(location: kotlinx.serialization.json.JsonElement): LngLat =
        LngLat(location.jsonObject.getValue("lon").jsonPrimitive.double, location.jsonObject.getValue("lat").jsonPrimitive.double)

    private fun locations(request: Request): List<LngLat> = request.json.getValue("locations").jsonArray.map(::lonLat)

    private fun assertSamePlace(expected: LngLat, actual: LngLat) =
        assertTrue("$actual is not $expected", distanceM(expected, actual) < 1.0)

    /**
     * A report of the traffic service on the route, between two distances along it: the recorded
     * closure of traffic/event-autobahn-closure.json, moved onto this route.
     */
    private fun report(
        id: String,
        kind: String,
        fromM: Double,
        toM: Double,
        blocking: Boolean = false,
        title: String = "A57 – Stau",
        /** A long closure the router only avoids where it can. */
        penalized: Boolean = false,
        endsAt: String? = null,
        /** Placed on the road and closed both ways, with the line drawn against the route. */
        against: Boolean = false,
        /** The traffic service placed it on the route's road (`closedRoads`). */
        placed: Boolean = false,
        rampOnly: Boolean = false,
        roadNumber: String = "A57",
    ): JsonObject {
        val recorded = fixtureJson("traffic/event-autobahn-closure.json")
        val from = cum.indexOfFirst { it >= fromM }
        val to = cum.indexOfFirst { it >= toM }
        val road = route.shape.subList(from, to + 1)
        val properties = recorded.getValue("properties").jsonObject + mapOf(
            "id" to JsonPrimitive(id),
            "kind" to JsonPrimitive(kind),
            "title" to JsonPrimitive(title),
            "blocking" to JsonPrimitive(blocking),
            "penalized" to JsonPrimitive(penalized),
            "rampOnly" to JsonPrimitive(rampOnly),
            "road" to JsonPrimitive(roadNumber),
        ) + listOfNotNull(
            endsAt?.let { "endsAt" to JsonPrimitive(it) },
            when {
                against -> "closedRoads" to JsonArray(listOf(road, road.reversed()).map { JsonPrimitive(encodePolyline(it, 6)) })
                placed -> "closedRoads" to JsonArray(listOf(JsonPrimitive(encodePolyline(road, 6))))
                else -> null
            },
        )
        val geometry = buildJsonObject {
            put("type", "LineString")
            putJsonArray("coordinates") {
                for (p in if (against) road.reversed() else road) addJsonArray { add(p.lon); add(p.lat) }
            }
        }
        return JsonObject(recorded + mapOf("id" to JsonPrimitive(id), "properties" to JsonObject(properties), "geometry" to geometry))
    }

    private fun metresOf(prompt: String) = Regex("^In (\\d+) metres, ").find(prompt)!!.groupValues[1].toInt()

    // ---- a simulated drive ----

    @Test
    fun `a simulated drive says each turn ahead of it and at it, and the arrival, once`() = navTest {
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        drive(320)

        val said = voice.texts
        // the exit onto the Innere Kanalstraße, 1.1 km after the turn before it
        val early = said.single { it.endsWith(", take the A 4 exit.") }
        assertTrue("\"$early\" should give the distance, rounded to 50 m", metresOf(early) in setOf(350, 400))
        val atTheTurn = "Take the A 4, A 3 exit toward Zoobrücke, Zentrum."
        assertEquals(1, said.count { it == atTheTurn })
        assertTrue(said.indexOf(early) < said.indexOf(atTheTurn))
        // the next one, and Valhalla's "Then Turn" in lower case
        assertTrue(said.indexOf("In 400 metres, bear left toward Zoobrücke.") in 0 until said.indexOf("Bear left toward Zoobrücke, Pferderennbahn."))
        assertTrue("Bear right. Then turn right." in said)
        // nothing twice, and the arrival last
        assertEquals(said.distinct(), said)
        assertEquals("You have arrived", said.last())
        assertFalse(strings.rerouting in said)
        // (only the arrival waits for what is being said)
        assertTrue(voice.said.dropLast(1).all { it.interrupt })
    }

    @Test
    fun `a landmark of the map at a turn is said after it and shown`() = navTest {
        val turn = route.maneuvers.indexOfFirst { it.instruction.startsWith("Bear left toward Zoobrücke") }
        val at = route.shape[route.maneuvers[turn].beginShapeIndex]
        session.landmarks = LandmarkLookup { spot, radiusM ->
            listOf(MapPoi("Aral", "fuel", LngLat(at.lon + 0.0001, at.lat))).filter { org.openwebmap.app.core.geo.distanceM(it.at, spot) <= radiusM }
        }
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        val states = drive(320)
        assertTrue("Bear left toward Zoobrücke, Pferderennbahn. Near Aral." in voice.texts)
        // only that turn has one; it is shown while that turn is the next
        assertEquals(1, voice.texts.count { it.contains("Aral") })
        assertTrue(states.any { it.progress?.nextIndex == turn && it.landmark == "Aral" })
        assertTrue(states.filter { it.progress?.nextIndex != turn }.all { it.landmark == null })
    }

    @Test
    fun `a simulated drive moves along the route without going back`() = navTest {
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        assertTrue(state.simulated)
        val states = drive(320)

        val driving = states.filter { !it.arrived }.map { it.progress!! }
        assertTrue(driving.size > 250)
        for ((before, after) in driving.zipWithNext()) {
            assertTrue(after.snap.alongM >= before.snap.alongM)
            assertTrue(after.remainingM <= before.remainingM)
            assertTrue(after.remainingS <= before.remainingS + 1e-6)
            assertTrue(after.nextIndex >= before.nextIndex)
            if (after.nextIndex == before.nextIndex) assertTrue(after.distanceToNextM <= before.distanceToNextM)
            assertTrue(after.onRoute)
        }
        // from the first second to the last metres
        assertEquals(1, driving.first().nextIndex)
        assertEquals("Turn left onto Stammstraße.", driving.first().next?.instruction)
        // 19 minutes, less a part of the minute Valhalla gives the car park at the start
        assertEquals(route.timeS, driving.first().remainingS, 60.0)
        assertTrue(driving.last().remainingM < 60)
        assertTrue(driving.last().next!!.isArrival)
        // the position is drawn on the route
        assertSamePlace(states[100].progress!!.snap.point, states[100].position!!)
        // on the route all the way: the route is still the one that was started
        assertTrue(states.all { it.route === route && it.status == RouteStatus.READY })
    }

    @Test
    fun `a simulated drive never parks the car, even when ended near the destination`() = navTest {
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        val states = drive(320)
        assertNull(parkedOnArrival(states.first { it.arrived }, 42))
        assertNull(parkedOnEnd(states.last { !it.arrived }, 42))
    }

    @Test
    fun `after the arrival nothing more is said or asked`() = navTest {
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        val states = drive(320)
        assertTrue(state.arrived)
        val arrivedAt = states.indexOfFirst { it.arrived }
        assertTrue(states.drop(arrivedAt).all { it.arrived })
        assertEquals(1, voice.texts.count { it == "You have arrived" })
        assertNull(state.ahead)
        assertNull(state.gps)

        val said = voice.said.size
        val asked = http.requests.size
        // ten more minutes at the destination, with the phone still reporting positions
        repeat(60) {
            session.onFix(fix(route.shape.last()))
            session.onFix(fix(beside(totalM - 300)))
            advance(10_000)
        }
        assertTrue(state.arrived)
        assertEquals(said, voice.said.size)
        assertEquals(asked, http.requests.size)
        assertEquals(RouteStatus.READY, state.status)
        assertNull(state.gps)
    }

    @Test
    fun `when the path ends below the summit the voice says how far short it is`() = navTest {
        val valley = LngLat(11.0447, 47.4577)
        val end = LngLat(11.0, 47.43)
        val summit = LngLat(10.9853, 47.4211)
        val path = route.copy(
            shape = listOf(valley, LngLat(11.0008, 47.4305), end),
            maneuvers = listOf(
                route.maneuvers.first().copy(endShapeIndex = 1),
                Maneuver(
                    15, "Turn left.", verbalPre = "Turn left. Then you will arrive at your destination.",
                    lengthM = 80.0, timeS = 10.0, beginShapeIndex = 1, endShapeIndex = 2,
                ),
                route.maneuvers.last().copy(type = 5, beginShapeIndex = 2, endShapeIndex = 2),
            ),
        )
        session.start(path, listOf(start.copy(lngLat = valley), goal.copy(lngLat = summit)), RouteOptions())
        session.onFix(fix(LngLat(11.0012, 47.43075)))
        assertEquals("Turn left.", voice.texts.last())
        session.onFix(fix(LngLat(11.0004, 47.43025)))
        val approach = state.progress?.next?.instruction
        session.onFix(fix(end))
        assertTrue(state.arrived)
        assertEquals("The route ends 1.5 kilometres from the destination.", voice.texts.last())
        assertEquals("End of route", approach)
        assertNull(state.arrivalSide)
        assertFalse(voice.texts.any { "arrived" in it })
    }

    @Test
    fun `the destination is not reached by a vague position or one that only snaps to the end`() = navTest {
        session.start(route, trip, RouteOptions())
        // 200 m past the destination: "0 m to go" on the route, but not there
        val end = route.shape.last()
        session.onFix(fix(LngLat(end.lon, end.lat + 0.0018)))
        assertFalse(state.arrived)
        // at the destination, but the position could be anywhere within 150 m
        session.onFix(fix(end, accuracyM = 150.0))
        assertFalse(state.arrived)
        // 60 m from it, on the other bank for all the app knows, with a position good to 65 m:
        // too vague to ask for a new route, and it snaps to the route's end
        session.onFix(fix(LngLat(end.lon, end.lat + 60 / 110_540.0), accuracyM = 65.0))
        assertFalse(state.arrived)
        session.onFix(fix(end, accuracyM = 20.0))
        assertTrue(state.arrived)
        assertEquals("You have arrived", voice.texts.last())
        // later positions elsewhere don't take it back
        session.onFix(fix(onRoute(1000.0)))
        assertTrue(state.arrived)
    }

    @Test
    fun `the trip still includes the six planned charges when guidance starts`() = navTest {
        val shape = listOf(0, 104, 208, 312, 416, 520, 624, 717).map { LngLat(0.0, it / 111.195) }
        val line = cumulative(shape)
        // The route through the chargers is longer than the one the phone suggested them on.
        val detour = shape.dropLast(1) + LngLat(0.0, 619 / 111.195) + shape.last()
        val drive = route.copy(shape = detour, lengthM = cumulative(detour).last(), timeS = 28_480.0, maneuvers = emptyList())
        val stops = (1..6).map { i ->
            ChargingStop(ChargeLocation("c$i", listOf(0.0, shape[i].lat)), line[i], 150.0)
        }
        val options = RouteOptions(evRangeKm = 140, evBatteryKwh = 28.0)
        val battery = options.battery
        val minutes = chargePlan(stops, Use(line, line, line), battery).minutes
        assertEquals(85, minutes.sum())
        val longer = cumulative(detour)
        assertEquals(90, chargePlan(stops, Use(longer, longer, longer), battery).minutes.sum())
        val via = stops.mapIndexed { i, stop -> stop.waypoint("Laden", minutes[i]) }
        val points = listOf(start.copy(lngLat = shape.first())) + via + goal.copy(lngLat = drive.shape.last())
        session.start(drive, points, options)
        assertEquals(drive.timeS + 85 * 60, state.remainingS, 0.01)
        session.onFix(fix(shape.first()))
        val german = GermanStrings()
        assertEquals("9 Std. 20 Min.", formatDuration(state.remainingS, german))
        for (i in 1..6) {
            session.onFix(fix(shape[i]))
            session.onFix(fix(onRoute(line[i] + 100, drive)))
            assertEquals(minutes.drop(i).sum() * 60.0, state.remainingS - state.progress!!.remainingS, 0.01)
        }
        session.start(drive, points, RouteOptions())
        assertEquals(drive.timeS, state.remainingS, 0.01)
    }

    @Test
    fun `a reached charger stays in the forecast until the break ends or the car leaves`() = navTest {
        val charger = start.copy(name = "Charger", lngLat = onRoute(1_500.0), plannedChargingMinutes = 10)
        session.start(route, listOf(start, charger, goal), RouteOptions(evRangeKm = 4))
        fun checkCharge(seconds: Int) {
            val driving = state.progress!!.remainingS
            assertEquals(driving + seconds, state.remainingAt(now()), 0.01)
            assertEquals(driving + seconds, (state.arrivesAt(now()) - now()) / 1000.0, 0.01)
        }
        session.onFix(fix(onRoute(1_470.0)))
        assertEquals(0, state.stopsAhead)
        checkCharge(600)
        advance(5_000)
        val parked = fix(charger.lngLat).copy(speedMps = 0.0)
        session.onFix(parked)
        checkCharge(600)
        advance(300_000)
        checkCharge(300) // no new fix while parked
        session.onFix(parked)
        http.on("/api/route/route") { ok(fixture("route/koeln-car-stop.json")) }
        assertTrue(session.addStop(start.copy(name = "Shop", lngLat = onRoute(5_000.0))))
        checkCharge(300)
        advance(301_000)
        session.onFix(parked.copy(accuracyM = 100.0))
        checkCharge(0)
    }

    @Test
    fun `a reroute carries only future charges even with an ordinary stop in between`() = navTest {
        fun charger(m: Double): Place {
            val p = onRoute(m)
            return ChargingStop(ChargeLocation("c$m", listOf(p.lon, p.lat)), m, 150.0).waypoint("Charger", 5)
        }
        val points = listOf(start, charger(1_500.0), start.copy(name = "Shop", lngLat = onRoute(3_000.0)), charger(5_000.0), goal)
        session.start(route, points, RouteOptions(evRangeKm = 4))
        assertEquals(10, state.chargingMinutesLeft)
        session.onFix(fix(onRoute(1_500.0)))
        assertEquals(5, state.chargingMinutesLeft)
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        repeat(3) { session.onFix(fix(beside(2_000.0))) }
        settle()
        assertNotSame(route, state.route)
        session.onFix(fix(onRoute(3_000.0)))
        assertEquals(300.0, state.remainingS - state.progress!!.remainingS, 0.01)
        session.onFix(fix(onRoute(5_000.0)))
        assertEquals(300.0, state.remainingS - state.progress!!.remainingS, 0.01)
        session.onFix(fix(onRoute(5_100.0)))
        session.onFix(fix(onRoute(5_000.0)))
        assertEquals(state.progress!!.remainingS, state.remainingS, 0.01)
    }

    @Test
    fun `the time to charge is spent at the charger, not on the way to the stop before it`() = navTest {
        val hour = 3_600_000L
        val drive = route.copy(timeS = 3 * 3600.0, legTimesS = listOf(3600.0, 3600.0, 3600.0))
        val shop = start.copy(name = "Shop", lngLat = onRoute(1_500.0), visit = Visit(leaveAfter = 2 * hour))
        val charger = start.copy(name = "Charger", lngLat = onRoute(3_000.0), plannedChargingMinutes = 30)
        session.start(drive, listOf(start, shop, charger, goal), RouteOptions(evRangeKm = 140))
        assertEquals(
            listOf(0L to 0L, hour to 2 * hour, 3 * hour to 7 * hour / 2, 9 * hour / 2 to 9 * hour / 2),
            state.timesAhead(0).map { it.arrive to it.leave },
        )
    }

    @Test
    fun `the arrival has the stays ahead in it, and a reroute asks with them`() = navTest {
        val drive = route.copy(legTimesS = listOf(route.timeS / 2, route.timeS / 2))
        val shop = start.copy(name = "Shop", lngLat = onRoute(3_000.0), visit = Visit(stayMin = 45))
        session.start(drive, listOf(start, shop, goal), RouteOptions())
        assertEquals(route.timeS + 45 * 60, state.arrivesAt(0) / 1000.0, 1.0)
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        session.onFix(fix(onRoute(1_000.0)))
        repeat(3) { session.onFix(fix(beside(2_000.0))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        assertEquals(45 * 60.0, state.arrivesAt(0) / 1000.0 - state.remainingS, 1.0)
        settle()
        assertEquals("2700", http.to("/api/route/route").last().json["locations"]!!.jsonArray[1].jsonObject["waiting"].text)
        // reached: done
        session.start(drive, listOf(start, shop, goal), RouteOptions())
        session.onFix(fix(onRoute(3_000.0)))
        assertEquals(0, state.stopsAhead)
        assertEquals(state.remainingS, state.arrivesAt(0) / 1000.0, 1.0)
    }

    @Test
    fun `a stop on the way is announced when it is reached, and the trip goes on`() = navTest {
        val via = StationTrip()
        session.start(via.route, listOf(start, via.station, goal), RouteOptions(), simulation = Simulation())
        val states = drive(460)

        val said = voice.texts
        assertEquals(1, said.count { it == "Stop reached: Hauptbahnhof" })
        // the end of the first leg is not "You have arrived at your destination"
        assertEquals(1, said.count { it == "Arrive at stop 1" })
        assertEquals(1, said.count { it == "You have arrived at your destination." })
        assertTrue(said.indexOf("Stop reached: Hauptbahnhof") < said.indexOf("You have arrived at your destination."))
        assertEquals("You have arrived", said.last())
        // not arrived at the stop
        val atStop = states.first { s -> s.progress?.let { it.next?.stop == 1 && it.distanceToNextM < 30 } == true }
        assertFalse(atStop.arrived)
        assertTrue(state.arrived)
    }

    // ---- off the route ----

    @Test
    fun `a simulated car that leaves the route gets a new one from where it is`() = navTest {
        http.on("/api/route/route") {
            delay(1500)
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions(), simulation = Simulation(offRoute = true))
        val states = drive(330)

        assertEquals(1, voice.texts.count { it == "Recalculating…" })
        // the recorded answer is the one for this very position
        val asked = locations(routeRequests().first())
        assertSamePlace(LngLat(6.921276, 50.952444), asked[0])
        assertSamePlace(goal.lngLat, asked[1])
        // rerouting while the answer is on its way, then the new route
        val rerouting = states.indexOfFirst { it.status == RouteStatus.REROUTING }
        val taken = states.indexOfFirst { it.route !== route }
        assertTrue(rerouting in 0 until taken)
        assertSame(route, states[rerouting].route)
        val after = states[taken]
        assertEquals(RouteStatus.READY, after.status)
        assertEquals(routeFixture("route/koeln-car-reroute.json").shape, after.route.shape)
        assertTrue(after.waypoints.first().isMyLocation)
        assertSamePlace(asked[0], after.waypoints.first().lngLat)
        assertEquals(goal, after.waypoints.last())
        // the simulation follows the new route to the destination
        assertTrue(states.drop(taken + 2).all { it.arrived || it.progress!!.onRoute })
        assertTrue(state.arrived)
        assertEquals("You have arrived", voice.texts.last())
        assertEquals(1, voice.texts.count { it == "You have arrived" })
    }

    @Test
    fun `joining a GPX walk and missing a turn both keep the loop to follow`() = navTest {
        val origin = LngLat(6.96, 50.94)
        val shape = listOf(origin, LngLat(6.945, 50.94), LngLat(6.945, 50.95), LngLat(6.96, 50.95), origin)
        http.on("/api/route/trace_route") {
            ok("""{"trip":{"summary":{"length":4.32,"time":3300},"legs":[{
                "shape":${JsonPrimitive(encodePolyline(shape, 6))},"maneuvers":[
                {"type":1,"instruction":"Head west.","begin_shape_index":0,"end_shape_index":1,"length":1.05,"time":800},
                {"type":10,"instruction":"Turn right.","begin_shape_index":1,"end_shape_index":4,"length":3.27,"time":2500},
                {"type":4,"instruction":"Arrive.","begin_shape_index":4,"end_shape_index":4,"length":0,"time":0}]}]}}""")
        }
        val walk = router.trackRoute(shape, TravelMode.WALK, RouteOptions())
        session.start(walk, listOf(start.copy(lngLat = origin), goal.copy(lngLat = origin)), RouteOptions())
        fun walkTo(lon: Double, lat: Double, accuracyM: Double = 5.0) =
            session.onFix(Fix(LngLat(lon, lat), speedMps = 1.3, accuracyM = accuracyM))
        fun offTrack(lon: Double, lat: Double) {
            // A vague fix in the middle should not repeat the prompt.
            repeat(7) { walkTo(lon - it * 0.00002, lat, if (it == 3) 80.0 else 5.0) }
            settle()
            assertTrue(routeRequests().isEmpty())
            assertSame(walk, state.route)
            assertEquals(TurnShown.TO_ROUTE, state.turnShown)
        }
        offTrack(6.96, 50.9393)
        walkTo(6.959, 50.94)
        assertEquals(TurnShown.LIVE, state.turnShown)
        walkTo(6.9455, 50.94)
        offTrack(6.944, 50.94)
        walkTo(6.9455, 50.94)
        assertEquals(listOf(strings.toRoute, "Turn right.", strings.toRoute, "Turn right."), voice.texts)
        walkTo(6.945, 50.941)
        assertEquals(TurnShown.LIVE, state.turnShown)
        assertTrue(state.progress!!.remainingM > 3_000)
    }

    @Test
    fun `three positions off the route ask for a new route from the last of them`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions(avoidTolls = true))
        session.onFix(fix(onRoute(200.0)))
        session.onFix(fix(beside(230.0)))
        session.onFix(fix(beside(260.0)))
        assertEquals(RouteStatus.READY, state.status)
        assertFalse(state.progress!!.onRoute)
        // off the route the position is drawn where the car is
        assertEquals(beside(260.0), state.position)
        settle()
        assertEquals(emptyList<Request>(), routeRequests())

        val third = beside(290.0)
        session.onFix(fix(third))
        assertEquals(RouteStatus.REROUTING, state.status)
        assertEquals(listOf("Recalculating…"), voice.texts)
        assertSame(route, state.route)
        settle()

        val request = routeRequests().single()
        assertEquals(listOf(third, goal.lngLat), locations(request))
        // one route, with the traffic of now and the driver's options
        assertNull(request.json["alternates"])
        assertEquals("0", request.json.at("date_time", "type").text)
        assertEquals("0.0", request.json.at("costing_options", "auto", "use_tolls").text)
        assertEquals("current", request.json.at("costing_options", "auto", "speed_types")!!.jsonArray.last().text)

        assertEquals(RouteStatus.READY, state.status)
        assertEquals(routeFixture("route/koeln-car-reroute.json").shape, state.route.shape)
        assertEquals(Place(id = "my-location", name = "Your location", lngLat = third, isMyLocation = true), state.waypoints.first())
        assertEquals(listOf(goal), state.waypoints.drop(1))
        // where the car is on the new route, without waiting for the next position
        assertNotNull(state.progress)
        assertTrue(state.progress!!.snap.alongM < 100)
    }

    @Test
    fun `imprecise positions off the route do not count`() = navTest {
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(200.0)))
        repeat(6) { session.onFix(fix(beside(230.0 + it * 30), accuracyM = 50.0)) }
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(emptyList<Request>(), routeRequests())
        assertEquals(emptyList<String>(), voice.texts)
    }

    @Test
    fun `a trip planned from elsewhere is first routed from where the car is, said as that`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions())
        // never on the planned route: the car is somewhere else
        session.onFix(fix(beside(200.0)))
        session.onFix(fix(beside(230.0)))
        session.onFix(fix(beside(260.0)))
        assertEquals(RouteStatus.REROUTING, state.status)
        assertTrue(state.toTrip)
        assertEquals(listOf("Route from your location…"), voice.texts)
        settle()
        assertEquals(RouteStatus.READY, state.status)

        // off that route later: a detour
        val taken = state.route
        session.onFix(fix(onRoute(300.0, taken)))
        session.onFix(fix(beside(330.0, taken)))
        session.onFix(fix(beside(360.0, taken)))
        session.onFix(fix(beside(390.0, taken)))
        assertEquals(RouteStatus.REROUTING, state.status)
        assertFalse(state.toTrip)
        assertEquals("Recalculating…", voice.texts.last())
    }

    @Test
    fun `off the planned route after being on it is a detour, also a trip from the device's position`() = navTest {
        val here = Place(id = "my-location", name = "Your location", lngLat = start.lngLat, isMyLocation = true)
        session.start(route, listOf(here, goal), RouteOptions())
        session.onFix(fix(beside(200.0)))
        session.onFix(fix(beside(230.0)))
        session.onFix(fix(beside(260.0)))
        assertEquals(RouteStatus.REROUTING, state.status)
        assertFalse(state.toTrip)
        assertEquals(listOf("Recalculating…"), voice.texts)
        session.stop()

        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(170.0)))
        session.onFix(fix(beside(200.0)))
        session.onFix(fix(beside(230.0)))
        session.onFix(fix(beside(260.0)))
        assertEquals(RouteStatus.REROUTING, state.status)
        assertFalse(state.toTrip)
        assertEquals("Recalculating…", voice.texts.last())
    }

    @Test
    fun `one position back on the route starts the count again`() = navTest {
        session.start(route, trip, RouteOptions())
        session.onFix(fix(beside(200.0)))
        session.onFix(fix(beside(230.0)))
        session.onFix(fix(onRoute(260.0)))
        session.onFix(fix(beside(290.0)))
        session.onFix(fix(beside(320.0)))
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(emptyList<Request>(), routeRequests())

        session.onFix(fix(beside(350.0)))
        assertEquals(RouteStatus.REROUTING, state.status)
        settle()
        assertEquals(1, routeRequests().size)
    }

    @Test
    fun `a reroute that fails is tried again later and later, from where the car is then`() = navTest {
        var connected = false
        http.on("/api/route/route") {
            if (connected) ok(fixture("route/koeln-car-reroute.json")) else throw ApiException("no connection")
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        assertEquals(RouteStatus.FAILED, state.status)
        assertEquals(listOf(0L), routeRequestsAt)

        // driving on meanwhile
        val later = beside(600.0)
        session.onFix(fix(later))
        advance(4_999)
        assertEquals(1, routeRequestsAt.size)
        advance(1)
        assertEquals(listOf(0L, 5_000L), routeRequestsAt)
        assertEquals(listOf(later, goal.lngLat), locations(routeRequests().last()))
        assertEquals(RouteStatus.FAILED, state.status)
        assertSame(route, state.route)

        driveOn(10_000)
        assertEquals(listOf(0L, 5_000L, 15_000L), routeRequestsAt)
        connected = true
        driveOn(19_999)
        assertEquals(RouteStatus.FAILED, state.status)
        advance(1)
        assertEquals(listOf(0L, 5_000L, 15_000L, 35_000L), routeRequestsAt)
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(routeFixture("route/koeln-car-reroute.json").shape, state.route.shape)
        // announced once, not at every try
        assertEquals(1, voice.texts.count { it == "Route from your location…" })
    }

    @Test
    fun `a failed reroute is not tried again from where the car was before it lost its position`() = navTest {
        http.on("/api/route/route") { throw ApiException("no connection") }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        assertEquals(listOf(0L), routeRequestsAt)
        // a tunnel: no position for two minutes. Once the position counts as lost (15 s),
        // nothing more is asked from the old spot.
        advance(120_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertTrue(routeRequestsAt.all { it <= 15_000 })
        val asked = routeRequestsAt.size
        // out of the tunnel: the next try starts where the car is now
        val out = beside(900.0)
        session.onFix(fix(out))
        advance(5_000)
        assertEquals(asked + 1, routeRequestsAt.size)
        assertEquals(listOf(out, goal.lngLat), locations(routeRequests().last()))
    }

    @Test
    fun `a reroute over a road closed at this hour is taken, and said`() = navTest {
        // from here the router only finds a way when it ignores the time of day
        http.on("/api/route/route") { request ->
            if (request.json["date_time"] != null) HttpResponse(400, fixture("route/error-442.json"))
            else ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertTrue(state.route.timeRestricted)
        assertEquals(strings.routeTimeRestricted, voice.said.last().text)
        assertFalse(voice.said.last().interrupt)
    }

    @Test
    fun `alerts only warns about an unavoidable closure without announcing recalculation`() = navTest {
        // from here the router only finds a way when it may pass live closures (without the time it ignores them)
        http.on("/api/route/route") { request ->
            if (request.json["date_time"] != null && "\"ignore_closures\":true" !in request.body.orEmpty()) HttpResponse(400, fixture("route/error-442.json"))
            else ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions(), voiceMode = VoiceMode.ALERTS_ONLY)
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertTrue(state.route.passesClosure)
        assertFalse(state.route.timeRestricted)
        assertEquals(strings.routePassesClosure, voice.said.single().text)
        assertFalse(voice.said.last().interrupt)
    }

    @Test
    fun `after a reroute that worked the next failure is tried again after 5 seconds`() = navTest {
        var connected = false
        http.on("/api/route/route") {
            if (connected) ok(fixture("route/koeln-car-reroute.json")) else throw ApiException("no connection")
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        advance(5_000)
        connected = true
        advance(10_000)
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(listOf(0L, 5_000L, 15_000L), routeRequestsAt)

        // off the new route, and no connection again
        connected = false
        val rerouted = state.route
        repeat(3) { session.onFix(fix(beside(1_000.0 + it * 30, rerouted))) }
        settle()
        assertEquals(RouteStatus.FAILED, state.status)
        advance(5_000)
        assertEquals(listOf(0L, 5_000L, 15_000L, 15_000L, 20_000L), routeRequestsAt)
    }

    // ---- GPS ----

    @Test
    fun `no position for 15 seconds is told, and the next position clears it`() = navTest {
        session.start(route, trip, RouteOptions())
        advance(14_999)
        assertNull(state.gps)
        advance(1)
        assertEquals(GpsProblem.WAITING, state.gps)

        session.onFix(fix(onRoute(200.0)))
        assertNull(state.gps)
        // positions keep coming: no warning
        repeat(20) {
            advance(2_000)
            session.onFix(fix(onRoute(220.0 + it * 20)))
        }
        assertNull(state.gps)
        // a tunnel
        advance(20_000)
        assertEquals(GpsProblem.WAITING, state.gps)
    }

    @Test
    fun `the device's own location problem is shown until a position comes`() = navTest {
        session.start(route, trip, RouteOptions())
        session.setGpsProblem(GpsProblem.DENIED)
        assertEquals(GpsProblem.DENIED, state.gps)
        // "waiting" doesn't replace the reason
        advance(60_000)
        assertEquals(GpsProblem.DENIED, state.gps)
        session.setGpsProblem(GpsProblem.UNAVAILABLE)
        assertEquals(GpsProblem.UNAVAILABLE, state.gps)
        session.setGpsProblem(null)
        assertNull(state.gps)
        session.setGpsProblem(GpsProblem.UNAVAILABLE)
        session.onFix(fix(onRoute(200.0)))
        assertNull(state.gps)
    }

    // ---- the voice ----

    @Test
    fun `alerts only stops directions and speaks traffic once even near a turn`() = navTest {
        val fork = cum[83]
        reports = listOf(report("jam", "jam", fromM = fork + 300, toM = fork + 900))
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(cum[61] - 300)))
        assertEquals(listOf("In 300 metres, take the A 4 exit."), voice.texts)
        session.setVoiceMode(VoiceMode.ALERTS_ONLY)
        assertEquals(1, voice.stops)
        settle()
        session.onFix(fix(onRoute(fork - 300)))
        assertEquals("jam", state.ahead?.event?.id)
        assertEquals("Traffic report ahead in 600 metres: A57 – Stau.", voice.texts.last())
        session.onFix(fix(onRoute(fork - 40)))
        session.onFix(fix(onRoute(fork + 50)))
        assertEquals(2, voice.texts.size)
    }

    @Test
    fun `alerts only keeps the whole trip through a stop and arrival silent without traffic`() = navTest {
        val via = StationTrip()
        session.start(via.route, listOf(start, via.station, goal), RouteOptions(), simulation = Simulation(), voiceMode = VoiceMode.ALERTS_ONLY)
        drive(460)
        assertTrue(state.arrived)
        assertEquals(emptyList<String>(), voice.texts)
    }

    @Test
    fun `muting alerts stops speech and leaves traffic visible`() = navTest {
        reports = listOf(report("jam", "jam", fromM = 5_000.0, toM = 5_600.0))
        session.start(route, trip, RouteOptions(), voiceMode = VoiceMode.ALERTS_ONLY)
        settle()
        session.setVoiceMode(VoiceMode.MUTED)
        assertEquals(1, voice.stops)
        session.onFix(fix(onRoute(3_500.0)))
        assertEquals("jam", state.ahead?.event?.id)
        assertEquals(emptyList<String>(), voice.texts)
        session.setVoiceMode(VoiceMode.ALERTS_ONLY)
        session.onFix(fix(onRoute(cum.first { it >= 5_000.0 } - 1_000)))
        assertEquals(listOf("Traffic report ahead in 1 kilometre: A57 – Stau."), voice.texts)
    }

    @Test
    fun `a muted trip says nothing, and still reroutes`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions(), voiceMode = VoiceMode.MUTED)
        assertTrue(state.muted)
        // 40 m before the exit: its instruction is due
        session.onFix(fix(onRoute(cum[61] - 40)))
        repeat(3) { session.onFix(fix(beside(1_400.0 + it * 30))) }
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertTrue(state.route !== route)
        session.onFix(fix(route.shape.last()))
        assertEquals(emptyList<String>(), voice.texts)
    }

    @Test
    fun `muting stops what is being said and what would follow, until it is switched on again`() = navTest {
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(cum[61] - 300)))
        assertEquals(listOf("In 300 metres, take the A 4 exit."), voice.texts)

        session.setVoiceMode(VoiceMode.MUTED)
        assertEquals(1, voice.stops)
        assertTrue(state.muted)
        session.onFix(fix(onRoute(cum[61] - 40)))
        assertEquals(1, voice.texts.size)

        session.setVoiceMode(VoiceMode.FULL)
        assertEquals(1, voice.stops)
        assertFalse(state.muted)
        session.onFix(fix(onRoute(cum[83] - 300)))
        assertEquals("In 300 metres, bear left toward Zoobrücke.", voice.texts.last())
        assertEquals(2, voice.texts.size)
    }

    @Test
    fun `a tunnel trace after the last fix lets the map ride to the exit without advancing guidance`() = navTest {
        val entry = cum.indexOfFirst { it > 500 }
        val bend = cum.indexOfFirst { it > 600 }
        val exit = cum.indexOfFirst { it > 900 }
        http.on("/api/route/trace_attributes") { request ->
            if ("edge.tunnel" !in request.body!!) return@on null
            ok("""{"shape":${request.json["encoded_polyline"]},"edges":[
                {"begin_shape_index":$entry,"end_shape_index":$bend,"tunnel":true,"speed_limit":36},
                {"begin_shape_index":$bend,"end_shape_index":$exit,"tunnel":true}]}""")
        }
        session.start(route, trip, RouteOptions())
        val last = fix(onRoute(cum[entry] - 10)).copy(speedMps = 20.0)
        session.onFix(last)
        val before = state.progress
        assertNull(state.tunnelRide)
        advance(60_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertEquals(before, state.progress)
        assertEquals(TunnelRide(cum[exit], 10.0), state.tunnelRide)
        session.onFix(last.copy(speedMps = null))
        assertEquals(10.0, state.tunnelRide?.speedMps)
        session.onFix(fix(onRoute(cum[bend] + 10)).copy(speedMps = 5.0))
        assertEquals(TunnelRide(cum[exit], 5.0), state.tunnelRide)
        session.onFix(last.copy(speedMps = 0.0))
        assertNull(state.tunnelRide)
        session.onFix(fix(onRoute(cum[exit] + 50)))
        assertNull(state.tunnelRide)
    }

    // ---- what the route says about itself ----

    @Test
    fun `the sign and speed switch together when a new limit starts on the crossing edge`() = navTest {
        // Strabane to Lifford, laid along the test route. The country changes at the far node.
        http.on("/api/route/trace_attributes") { request ->
            val attributes = request.json.at("filters", "attributes")!!.jsonArray.map { it.text }
            if ("edge.speed_limit" !in attributes) return@on null
            assertTrue("node.admin_index" in attributes)
            assertTrue("admin.country_code" in attributes)
            ok(
                """{"admins":[{"country_code":"GB"},{"country_code":"IE"}],"edges":[
                    {"length":1.463,"speed_limit":48,"end_node":{"admin_index":0}},
                    {"length":0.067,"speed_limit":50,"end_node":{"admin_index":1}},
                    {"length":0.615,"speed_limit":50,"end_node":{"admin_index":1}}]}""",
            )
        }
        session.start(route.copy(mph = listOf(0 until cum.indexOfFirst { it >= 1525 })), trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(1430.0)))
        assertTrue(state.mph)
        assertEquals(48, state.speedLimit?.kph)
        session.onFix(fix(onRoute(1490.0)))
        assertFalse(state.mph)
        assertEquals(50, state.speedLimit?.kph)
    }

    @Test
    fun `a speed limit arriving after a fix uses the latest position without waiting for another fix`() = navTest {
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(6_800.0)))
        session.onFix(fix(onRoute(500.0)))
        assertNull(state.speedLimit)
        val before = state
        settle()
        assertEquals(before.copy(speedLimit = SpeedLimit(known = true, kph = 50)), state)
        // the first metres are a car park the map has no limit for
        session.onFix(fix(onRoute(30.0)))
        assertEquals(SpeedLimit(known = false, kph = null), state.speedLimit)
        // 80 on the Zoobrücke's exit
        session.onFix(fix(onRoute(6_800.0)))
        assertEquals(SpeedLimit(known = true, kph = 80), state.speedLimit)
    }

    @Test
    fun `the sign and lanes here do not wait for speed limits 150 km away`() = navTest {
        val long = route.copy(shape = route.shape + listOf(LngLat(7.0, 52.0), LngLat(7.0, 53.0)))
        val second = CompletableDeferred<Unit>()
        var asked = 0
        http.on("/api/route/trace_attributes") { request ->
            if ("edge.speed_limit" !in request.body!! || ++asked == 1) return@on null
            second.await()
            throw ApiException("no match")
        }
        session.start(long, trip, RouteOptions())
        session.onFix(fix(onRoute(500.0)))
        settle()
        assertEquals(2, asked)
        assertEquals(50, state.speedLimit?.kph)
        session.onFix(fix(onRoute(cum[route.maneuvers[5].beginShapeIndex] - 500)))
        assertEquals(listOf(false, false, true), state.lanes?.map { it.valid })
        session.onFix(fix(onRoute(6_800.0)))
        assertEquals(80, state.speedLimit?.kph)
        second.complete(Unit)
        settle()
        assertEquals(80, state.speedLimit?.kph)
        assertEquals(2, asked)
    }

    @Test
    fun `a cancelled limit cannot overwrite the same route restarted`() = navTest {
        val late = CompletableDeferred<Unit>()
        var asked = 0
        http.on("/api/route/trace_attributes") { request ->
            if ("edge.speed_limit" !in request.body!! || ++asked == 2) return@on null
            withContext(NonCancellable) { late.await() }
            ok("""{"edges":[{"length":1,"speed_limit":90}]}""")
        }
        session.start(route, trip, RouteOptions())
        settle()
        // StateFlow can retain exactly the same route instance across a restart.
        session.start(route.copy(), trip, RouteOptions())
        settle()
        assertSame(route, state.route)
        session.onFix(fix(onRoute(500.0)))
        assertEquals(50, state.speedLimit?.kph)
        late.complete(Unit)
        settle()
        assertEquals(50, state.speedLimit?.kph)
        session.onFix(fix(onRoute(510.0)))
        assertEquals(50, state.speedLimit?.kph)
    }

    @Test
    fun `a reroute uses its own limit at the last fix even when the previous route answers late`() = navTest {
        val late = CompletableDeferred<Unit>()
        val reroute = "route/koeln-car-reroute.json"
        val detour = routeFixture(reroute).shape.first()
        http.on("/api/route/route") { ok(fixture(reroute)) }
        var asked = 0
        http.on("/api/route/trace_attributes") { request ->
            if ("edge.speed_limit" !in request.body!!) return@on null
            if (++asked == 1) {
                withContext(NonCancellable) { late.await() }
                ok("""{"edges":[{"length":1,"speed_limit":90}]}""")
            } else ok("""{"edges":[{"length":1,"speed_limit":"unlimited"}]}""")
        }
        session.start(route, trip, RouteOptions())
        settle()
        repeat(3) { session.onFix(fix(detour)) }
        assertEquals(RouteStatus.REROUTING, state.status)
        assertNull(state.speedLimit)
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(SpeedLimit(known = true, kph = null), state.speedLimit)
        late.complete(Unit)
        settle()
        session.onFix(fix(detour))
        assertEquals(SpeedLimit(known = true, kph = null), state.speedLimit)
        assertEquals(2, asked)
    }

    @Test
    fun `answers beside the route or without GPS wait for a fix on the road`() = navTest {
        session.start(route, trip, RouteOptions())
        session.onFix(fix(beside(500.0)))
        settle()
        assertNull(state.speedLimit)
        session.onFix(fix(onRoute(500.0)))
        assertEquals(50, state.speedLimit?.kph)
        advance(20_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertNull(state.speedLimit)

        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(500.0)))
        session.setGpsProblem(GpsProblem.UNAVAILABLE)
        settle()
        assertNull(state.speedLimit)
        session.onFix(fix(onRoute(6_800.0)))
        assertEquals(80, state.speedLimit?.kph)
    }

    @Test
    fun `shows the lanes of the next turn from 2 km before it, while following the route`() = navTest {
        session.start(route, trip, RouteOptions())
        settle()
        // the exit to Deutz/Koelnmesse (maneuver 5, 3.5 km after the one before): the right lane of three
        val exit = cum[route.maneuvers[5].beginShapeIndex]
        session.onFix(fix(onRoute(exit - 2_100)))
        assertEquals(5, state.progress?.nextIndex)
        assertNull(state.lanes)
        session.onFix(fix(onRoute(exit - 1_500)))
        assertEquals(listOf(false, false, true), state.lanes?.map { it.valid })
        assertEquals("right", state.lanes?.last()?.arrow)
        // a turn without wrong lanes has none (maneuver 6 is 4 km on)
        session.onFix(fix(onRoute(cum[route.maneuvers[6].beginShapeIndex] - 100)))
        assertNull(state.lanes)
        // beside the route: the lanes are of a road the car is not on
        session.onFix(fix(LngLat(onRoute(exit - 500).lon, onRoute(exit - 500).lat + 0.001)))
        assertNull(state.lanes)
    }

    @Test
    fun `asks the lanes of a car route only, in the language of the instructions`() = navTest {
        session.start(route, trip, RouteOptions())
        settle()
        val asked = http.to("/api/route/trace_route").single()
        assertEquals("auto", asked.json["costing"].text)
        assertEquals("walk_or_snap", asked.json["shape_match"].text)
        assertEquals(route.shape, decodePolyline(asked.json["encoded_polyline"].text!!, 6))
        assertEquals(strings.locale, asked.json.at("directions_options", "language").text)
        session.stop()
        session.start(route.copy(mode = TravelMode.BIKE), trip, RouteOptions())
        settle()
        assertEquals(1, http.to("/api/route/trace_route").size)
    }

    // ---- a stop added on the way (search along the route) ----

    @Test
    fun `a phone preview compares the remaining drive and only changes guidance on confirmation while stopped`() = navTest {
        session.start(route, trip, RouteOptions())
        settle()
        val here = fix(onRoute(2_000.0))
        val found = AlongPlace(Place("N9", "Aral", onRoute(5_000.0)), 5_000.0, 0.0)
        session.onFix(here.copy(speedMps = null))
        assertFalse(state.canSearchStops)
        session.onFix(here.copy(speedMps = 0.0))
        val before = state
        val time = state.progress!!.remainingS + 300
        http.on("/api/route/route") { ok(withTripTime(fixture("route/koeln-car-stop.json"), time)) }
        val plan = checkNotNull(session.previewStop(found, route))
        assertEquals(300.0, plan.addedS, 0.01)
        assertSame(before, state)
        session.onFix(here)
        assertFalse(session.acceptStop(plan))
        assertSame(route, state.route)
        session.onFix(here.copy(speedMps = 0.0))
        assertTrue(session.acceptStop(checkNotNull(session.previewStop(found, route))))
        assertEquals(listOf(found.place, goal), state.waypoints.drop(1))
        assertFalse(session.acceptStop(plan))
    }

    @Test
    fun `a stop added on the way comes before the destination, asked from the car in its direction`() = navTest {
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(2_000.0)))
        http.on("/api/route/route") { ok(fixture("route/koeln-car-stop.json")) }
        val station = Place(id = "N9", name = "Aral", lngLat = onRoute(5_000.0))
        val old = state.route
        assertTrue(session.addStop(station))
        assertEquals(listOf("Your location", "Aral", "Koelnmesse"), state.waypoints.map { it.name })
        assertTrue(state.waypoints.first().isMyLocation)
        assertNotSame(old, state.route)
        assertEquals(RouteStatus.READY, state.status)
        val asked = locations(routeRequests().last())
        assertSamePlace(onRoute(2_000.0), asked[0])
        assertEquals(station.lngLat, asked[1])
        assertEquals(goal.lngLat, asked[2])
    }

    @Test
    fun `a stop reached while an added stop's route is on its way is not driven back to`() = navTest {
        val answer = CompletableDeferred<Unit>()
        val bakery = Place(id = "N8", name = "Bäckerei", lngLat = onRoute(300.0))
        session.start(route, listOf(start, bakery, goal), RouteOptions())
        settle()
        session.onFix(fix(onRoute(30.0)))
        http.on("/api/route/route") {
            answer.await()
            ok(fixture("route/koeln-car-stop.json"))
        }
        val added = test.backgroundScope.async { session.addStop(Place(id = "N9", name = "Aral", lngLat = onRoute(5_000.0))) }
        settle()
        assertEquals(4, locations(routeRequests().single()).size)
        // the bakery is reached meanwhile
        session.onFix(fix(onRoute(300.0)))
        assertEquals(1, voice.texts.count { it == "Stop reached: Bäckerei" })
        answer.complete(Unit)
        settle()
        assertTrue(added.await())
        assertEquals(listOf("Your location", "Aral", "Koelnmesse"), state.waypoints.map { it.name })
        assertEquals(3, locations(routeRequests().last()).size)
    }

    @Test
    fun `a stop found along the route goes where the search found it, on the route it searched`() = navTest {
        val bakery = Place(id = "N8", name = "Bäckerei", lngLat = onRoute(4_000.0))
        val aral = Place(id = "N9", name = "Aral", lngLat = onRoute(3_000.0))
        session.start(route, listOf(start, bakery, goal), RouteOptions())
        settle()
        session.onFix(fix(onRoute(2_000.0)))
        http.on("/api/route/route") { ok(fixture("route/koeln-car-stop.json")) }
        // found 6 km along this route (where a route that doubles back passes it again): after the bakery
        assertTrue(session.addStop(aral, alongM = 6_000.0, measuredOn = route))
        assertEquals(listOf("Your location", "Bäckerei", "Aral", "Koelnmesse"), state.waypoints.map { it.name })
        assertEquals(listOf(bakery.lngLat, aral.lngLat, goal.lngLat), locations(routeRequests().last()).drop(1))
    }

    @Test
    fun `a stop counts where the route reaches it, not where the line passes it earlier`() = navTest {
        // the line passes the shop at 3 km; the route comes to its entrance at 6 km (after a loop)
        val shop = Place(id = "N8", name = "Laden", lngLat = onRoute(3_000.0))
        val arrival = org.openwebmap.app.core.geo.cumulative(route.shape).indexOfFirst { it >= 6_000.0 }
        val withStop = route.copy(
            maneuvers = route.maneuvers + Maneuver(5, "", stop = 1, lengthM = 0.0, timeS = 0.0, beginShapeIndex = arrival, endShapeIndex = arrival),
        )
        session.start(withStop, listOf(start, shop, goal), RouteOptions())
        settle()
        session.onFix(fix(onRoute(1_000.0)))
        http.on("/api/route/route") { ok(fixture("route/koeln-car-stop.json")) }
        // a station found at 4.5 km comes before the shop
        assertTrue(session.addStop(Place(id = "N9", name = "Aral", lngLat = onRoute(4_500.0)), alongM = 4_500.0, measuredOn = state.route))
        assertEquals(listOf("Your location", "Aral", "Laden", "Koelnmesse"), state.waypoints.map { it.name })
    }

    @Test
    fun `a distance measured on a route no longer driven is not used for a stop`() = navTest {
        val bakery = Place(id = "N8", name = "Bäckerei", lngLat = onRoute(4_000.0))
        val aral = Place(id = "N9", name = "Aral", lngLat = onRoute(3_000.0))
        session.start(route, listOf(start, bakery, goal), RouteOptions())
        settle()
        session.onFix(fix(onRoute(2_000.0)))
        http.on("/api/route/route") { ok(fixture("route/koeln-car-stop.json")) }
        // measured on another route (the one before a faster way was taken): placed on this one
        assertTrue(session.addStop(aral, alongM = 6_000.0, measuredOn = route.copy()))
        assertEquals(listOf("Your location", "Aral", "Bäckerei", "Koelnmesse"), state.waypoints.map { it.name })
    }

    @Test
    fun `a stop the router finds no way to leaves the trip as it was`() = navTest {
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(2_000.0)))
        http.on("/api/route/route") { HttpResponse(400, fixture("route/error-442.json")) }
        assertFalse(session.addStop(Place(id = "N9", name = "Aral", lngLat = onRoute(5_000.0))))
        assertSame(route, state.route)
        assertEquals(trip, state.waypoints)
    }

    @Test
    fun `colours the busy stretches of the route and looks again every two minutes`() = navTest {
        var congestion = "trace/koeln-car-congestion.json"
        http.on("/api/route/trace_attributes") { request ->
            val wanted = request.json.at("filters", "attributes")!!.jsonArray.map { it.text }
            if ("edge.speeds_non_faded" in wanted) ok(fixture(congestion)) else null
        }
        session.start(route, trip, RouteOptions())
        settle()
        // no live speeds on these roads when the answer was recorded
        assertEquals(emptyList<Any>(), state.congestion)
        assertEquals(1, onRouteLookups().size)

        congestion = "trace/utrecht-a27-congestion.json"
        advance(119_999)
        assertEquals(emptyList<Any>(), state.congestion)
        advance(1)
        assertEquals(listOf(CongestionLevel.MODERATE, CongestionLevel.JAM), state.congestion.map { it.level })
        assertEquals(2, onRouteLookups().size)
    }

    @Test
    fun `gone offline, the jams of before stay a while and then go with the next position`() = navTest {
        http.on("/api/route/trace_attributes") { request ->
            val wanted = request.json.at("filters", "attributes")!!.jsonArray.map { it.text }
            if ("edge.speeds_non_faded" in wanted) ok(fixture("trace/utrecht-a27-congestion.json")) else null
        }
        session.start(route, trip, RouteOptions())
        settle()
        assertTrue(state.congestion.isNotEmpty())
        // no connection any more: what was heard a moment ago still holds
        trafficKnown = false
        session.onFix(fix(onRoute(100.0)))
        assertTrue(state.congestion.isNotEmpty())
        // heard of a quarter of an hour ago: not of now. Gone with the position, not only
        // with the next look of the loop
        advance(LIVE_REPORT_KEEP_MS - 60_000)
        assertTrue(state.congestion.isNotEmpty())
        advance(60_001)
        session.onFix(fix(onRoute(100.0)))
        assertEquals(emptyList<Any>(), state.congestion)
    }

    // ---- traffic reports ahead ----

    @Test
    fun `restarting the same trip before the first fix still shows traffic ahead`() = navTest {
        reports = listOf(report("jam", "jam", fromM = 5_000.0, toM = 5_600.0))
        session.start(route, trip, RouteOptions())
        session.start(route.copy(), trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(3_500.0)))
        assertEquals("jam", state.ahead?.event?.id)
    }

    @Test
    fun `a report ahead is shown from afar and announced once within 2 km`() = navTest {
        reports = listOf(report("jam", "jam", fromM = 5_000.0, toM = 5_600.0))
        val jamAt = cum.first { it >= 5_000.0 }
        session.start(route, trip, RouteOptions())
        // before the answer of the traffic service nothing is known
        session.onFix(fix(onRoute(jamAt - 2_500)))
        assertNull(state.ahead)
        settle()

        session.onFix(fix(onRoute(jamAt - 2_500)))
        assertEquals("jam", state.ahead?.event?.id)
        assertEquals(2_500.0, state.ahead!!.aheadM, 5.0)
        assertEquals(emptyList<String>(), voice.texts)

        session.onFix(fix(onRoute(jamAt - 1_500)))
        assertEquals(listOf("Traffic report ahead in 1.5 kilometres: A57 – Stau."), voice.texts)
        assertEquals(1_500.0, state.ahead!!.aheadM, 5.0)

        session.onFix(fix(onRoute(jamAt - 1_000)))
        session.onFix(fix(onRoute(jamAt - 500)))
        assertEquals(1, voice.texts.size)
        assertEquals(500.0, state.ahead!!.aheadM, 5.0)
    }

    @Test
    fun `a jam the driver is in counts as 0 m ahead and is not announced`() = navTest {
        reports = listOf(report("jam", "jam", fromM = 5_000.0, toM = 5_600.0))
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(5_300.0)))
        assertEquals("jam", state.ahead?.event?.id)
        assertEquals(0.0, state.ahead!!.aheadM, 0.0)
        assertEquals(emptyList<String>(), voice.texts)
        // behind us
        session.onFix(fix(onRoute(6_500.0)))
        assertNull(state.ahead)
    }

    @Test
    fun `a report is not announced over the instruction of a turn that is close`() = navTest {
        // 300 m after the fork onto the Innere Kanalstraße
        val fork = cum[83]
        reports = listOf(report("jam", "jam", fromM = fork + 300, toM = fork + 900))
        session.start(route, trip, RouteOptions())
        settle()
        // 600 m before the jam, 300 m before the fork
        session.onFix(fix(onRoute(fork - 300)))
        assertEquals("jam", state.ahead?.event?.id)
        assertEquals(listOf("In 300 metres, bear left toward Zoobrücke."), voice.texts)
        // past the fork, the next turn is 4 km away
        session.onFix(fix(onRoute(fork + 50)))
        assertEquals("Traffic report ahead in 250 metres: A57 – Stau.", voice.texts.last())
        assertEquals(2, voice.texts.size)
    }

    @Test
    fun `a report is not held back by a stop that has nothing said early`() = navTest {
        // the fork without early words, as a stop has none; the jam begins before it
        val fork = cum[83]
        val quiet = route.copy(maneuvers = route.maneuvers.map { if (it.beginShapeIndex == 83) it.copy(verbalAlert = null) else it })
        reports = listOf(report("jam", "jam", fromM = fork - 300, toM = fork))
        session.start(quiet, trip, RouteOptions())
        settle()
        // so fast that it would be time for them
        session.onFix(Fix(onRoute(fork - 450), speedMps = 20.0, accuracyM = 5.0))
        assertEquals(1, voice.texts.size)
        assertTrue(voice.texts.toString(), voice.texts.single().startsWith("Traffic report ahead in "))
    }

    @Test
    fun `a report waits until the voice has finished`() = navTest {
        reports = listOf(report("jam", "jam", fromM = 5_000.0, toM = 5_600.0))
        val jamAt = cum.first { it >= 5_000.0 }
        session.start(route, trip, RouteOptions())
        settle()
        voice.isSpeaking = true
        session.onFix(fix(onRoute(jamAt - 1_500)))
        assertEquals(emptyList<String>(), voice.texts)
        voice.isSpeaking = false
        session.onFix(fix(onRoute(jamAt - 1_400)))
        assertEquals(listOf("Traffic report ahead in 1.4 kilometres: A57 – Stau."), voice.texts)
    }

    @Test
    fun `a closed road with two records is called closed, once`() = navTest {
        val title = "A57 | Köln-Longerich - Worringen"
        fun closure(id: String, toM: Double) =
            report(id, "closure", fromM = 5_000.0, toM = toM, blocking = true, title = title, placed = true)
        reports = listOf(closure("first", 5_600.0), closure("second", 5_500.0))
        val closedAt = cum.first { it >= 5_000.0 }
        session.start(route, trip, RouteOptions(), voiceMode = VoiceMode.ALERTS_ONLY)
        settle()
        for (m in listOf(1_500, 1_000, 500)) session.onFix(fix(onRoute(closedAt - m)))
        assertEquals(listOf("In 1.5 kilometres the road is closed: A57."), voice.texts)
    }

    @Test
    fun `a closed road without a number is called closed, a slip road keeps its title`() = navTest {
        val closedAt = cum.first { it >= 5_000.0 }
        for ((rampOnly, sentence) in listOf(
            false to "In 1.5 kilometres the road is closed.",
            true to "Traffic report ahead in 1.5 kilometres: A57 – Stau.",
        )) {
            reports = listOf(report("a", "closure", 5_000.0, 5_600.0, blocking = true, placed = true, rampOnly = rampOnly, roadNumber = ""))
            session.start(route, trip, RouteOptions(), voiceMode = VoiceMode.ALERTS_ONLY)
            settle()
            session.onFix(fix(onRoute(closedAt - 1_500)))
            assertEquals(sentence, voice.texts.last())
        }
        assertEquals(2, voice.texts.size)
    }

    @Test
    fun `roadworks notices and reports that are over are not shown as ahead`() = navTest {
        val over = report("over", "jam", fromM = 5_000.0, toM = 5_600.0).let {
            JsonObject(it + ("properties" to JsonObject(it.getValue("properties").jsonObject + ("active" to JsonPrimitive(false)))))
        }
        reports = listOf(report("works", "roadworks", fromM = 4_000.0, toM = 4_600.0), over)
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(3_000.0)))
        assertNull(state.ahead)
    }

    // ---- a faster way, a closure ahead ----

    /** What the router answers three minutes into the trip: another route, and the time of the rest. */
    private fun routerOffers(candidate: String, candidateS: Double, restS: Double) =
        routerOffers(withTripTime(fixture(candidate), candidateS), restS)

    private fun routerOffers(answer: String, restS: Double) {
        http.on("/api/route/route") { ok(answer) }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), restS)) }
    }

    /** Whether the app is online (routes with the traffic of now): see `NavigationSession.trafficKnown`. */
    private var trafficKnown = true

    /**
     * The recorded other way. It leaves the route 45 m after the trip's start: closer than a
     * turn is told, so not a way a moving car is sent along (see `otherWay`).
     */
    private val throughTheCentre = "route/koeln-car-via-innenstadt.json"

    /**
     * Another way to the destination: along the route from `fromM` for `sharedM`, then off it
     * (over a point 700 m to the north of the straight line).
     */
    private fun otherWayShape(fromM: Double = 30.0, sharedM: Double = 600.0): List<LngLat> {
        val shared = generateSequence(fromM) { it + 25.0 }.takeWhile { it <= fromM + sharedM }.map { onRoute(it) }.toList()
        val leaves = shared.last()
        val to = goal.lngLat
        return shared + LngLat((leaves.lon + to.lon) / 2, (leaves.lat + to.lat) / 2 + 700 / 110_540.0) + to
    }

    /** The router's answer with that way, in Valhalla's format. */
    private fun otherWay(fromM: Double = 30.0, timeS: Double = 600.0, sharedM: Double = 600.0): String {
        val points = otherWayShape(fromM, sharedM)
        val last = points.size - 1
        // a polyline may contain backslashes, which JSON wants escaped
        val shape = encodePolyline(points, 6).replace("\\", "\\\\")
        return """{"trip":{"legs":[{"shape":"$shape","maneuvers":[
            {"type":1,"instruction":"Drive north.","length":3.0,"time":$timeS,"begin_shape_index":0,"end_shape_index":$last},
            {"type":4,"instruction":"You have arrived.","length":0,"time":0,"begin_shape_index":$last,"end_shape_index":$last}
        ]}],"summary":{"length":3.0,"time":$timeS}}}"""
    }

    /** The same line, as far as a polyline keeps it (6 decimals). */
    private fun assertSameLine(expected: List<LngLat>, actual: List<LngLat>) {
        assertEquals(expected.size, actual.size)
        expected.zip(actual).forEach { (e, a) -> assertSamePlace(e, a) }
    }

    @Test
    fun `neither a faster way nor turning round replaces a followed car track`() = navTest {
        val track = route.copy(id = "track")
        session.start(track, trip, RouteOptions())
        session.onFix(fix(onRoute(600.0)))
        driveOn(180_000)
        val back = (state.progress!!.bearingDeg + 180) % 360
        repeat(5) { session.onFix(fix(onRoute(590.0 - it * 10)).copy(bearingDeg = back)) }
        settle()
        assertTrue(routeRequests().isEmpty())
        assertSame(track, state.route)
    }

    @Test
    fun `a clearly faster way on other roads replaces the route, and says so without interrupting`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions(avoidFerries = true))
        session.onFix(fix(onRoute(30.0)))
        val state0 = state
        driveOn(179_999)
        assertSame(route, state.route)
        assertEquals(emptyList<Long>(), routeRequestsAt)
        advance(1)

        assertSameLine(otherWayShape(), state.route.shape)
        assertEquals(600.0, state.route.timeS, 0.0)
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(NavNotice.Faster(savingS = 500.0), state.notice)
        assertEquals("Traffic ahead. Taking a route that is 8 minutes faster.", voice.said.last().text)
        assertFalse(voice.said.last().interrupt)
        // from the spot on the route, to the same destination
        val here = state.waypoints.first()
        assertTrue(here.isMyLocation)
        assertSamePlace(onRoute(30.0), here.lngLat)
        assertEquals(listOf(goal), state.waypoints.drop(1))
        assertNotNull(state.progress)

        // both questions with the traffic of now: a route from here, and the time of the rest
        val asked = routeRequests().single()
        assertSamePlace(onRoute(30.0), locations(asked)[0])
        // … in the direction the route runs there: no way that starts by turning round
        assertEquals(
            Math.round(state0.progress!!.bearingDeg).toInt().toString(),
            asked.json.getValue("locations").jsonArray[0].jsonObject["heading"].text,
        )
        assertEquals("0.0", asked.json.at("costing_options", "auto", "use_ferry").text)
        // (not the lanes of the new route: trace_route in OSRM format)
        val rest = http.to("/api/route/trace_route").single { it.json["format"] == null }.json
        assertEquals("none", rest["directions_type"].text)
        assertEquals("current", rest.at("costing_options", "auto", "speed_types")!!.jsonArray.last().text)
        val timed = decodePolyline(rest["encoded_polyline"].text!!, 6)
        assertSamePlace(onRoute(30.0), timed.first())
        assertEquals(route.shape.last(), timed.last())

        // the notice goes away by itself
        advance(29_999)
        assertEquals(NavNotice.Faster(savingS = 500.0), state.notice)
        advance(1)
        assertNull(state.notice)
    }

    @Test
    fun `back to the route from before the faster one, which isn't taken again at the next look`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(NavNotice.Faster(savingS = 500.0), state.notice)
        session.onFix(fix(onRoute(250.0)))
        assertTrue(session.backToOldRoute())

        // what is left of it, from where the car is
        assertEquals(0.0, distanceM(onRoute(250.0), state.route.shape.first()), 3.0)
        assertEquals(route.shape.takeLast(state.route.shape.size - 1), state.route.shape.drop(1))
        assertEquals(totalM - 250, state.progress!!.remainingM, 5.0)
        assertTrue(state.waypoints.first().isMyLocation)
        assertEquals(listOf(goal), state.waypoints.drop(1))
        assertNull(state.notice)
        assertNull(state.wayBack)
        assertEquals("Back to the old route", voice.said.last().text)
        assertTrue(voice.said.last().interrupt)

        // the driver's own choice: only a gain beyond the 500 s it costs changes it again
        val back = state.route
        val asked = routeRequestsAt.size
        driveOn(181_000)
        assertEquals(asked + 1, routeRequestsAt.size)
        assertSame(back, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `there is no way back once the two routes part`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        // they part 600 m on; from 150 m before it there is no time left to change one's mind
        session.onFix(fix(onRoute(430.0)))
        assertNotNull(state.wayBack)
        // (nor while a stop is in doubt)
        assertNull(state.copy(question = goal).wayBack)
        session.onFix(fix(onRoute(530.0)))
        assertNull(state.wayBack)
        val faster = state.route
        assertFalse(session.backToOldRoute())
        assertSame(faster, state.route)
    }

    @Test
    fun `a faster way that is closed to cars at this hour does not replace the route`() = navTest {
        // the router only finds the other way when it ignores the time of day
        http.on("/api/route/route") { request ->
            if (request.json["date_time"] != null) HttpResponse(400, fixture("route/error-442.json"))
            else ok(otherWay(timeS = 600.0))
        }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `a faster way through a closure does not replace the route`() = navTest {
        // the router only finds the other way when it may pass live closures (without the time it ignores them)
        http.on("/api/route/route") { request ->
            if (request.json["date_time"] != null && "\"ignore_closures\":true" !in request.body.orEmpty()) HttpResponse(400, fixture("route/error-442.json"))
            else ok(otherWay(timeS = 600.0))
        }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `a way the phone's own router calls faster does not replace the route`() = navTest {
        // the server gave no route in time, the downloaded region did: its 600 s are without
        // the jams that the server's 1100 s for the rest of our route have in them
        http.on("/api/route/route") { HttpResponse(200, otherWay(timeS = 600.0), local = true) }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequests().size)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `offline no faster way is looked for`() = navTest {
        // routes are the phone's own then: no jams and no closures to know of
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        trafficKnown = false
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(400_000)
        assertEquals(emptyList<Long>(), routeRequestsAt)
        assertSame(route, state.route)
        // back online: at the next check
        trafficKnown = true
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
    }

    @Test
    fun `gone offline in a tunnel, the jams of before go with a look of the loop, without a position`() = navTest {
        http.on("/api/route/trace_attributes") { request ->
            val wanted = request.json.at("filters", "attributes")!!.jsonArray.map { it.text }
            if ("edge.speeds_non_faded" in wanted) ok(fixture("trace/utrecht-a27-congestion.json")) else null
        }
        session.start(route, trip, RouteOptions())
        settle()
        trafficKnown = false
        session.onTrafficKnownChanged()
        assertTrue(state.congestion.isNotEmpty())
        // the loop's looks every two minutes: the first one after a quarter of an hour drops them
        advance(16 * 60_000L)
        assertEquals(emptyList<Any>(), state.congestion)
    }

    @Test
    fun `offline, a closure ahead stays until its end, a jam for a quarter of an hour`() = navTest {
        val endsAt = java.time.Instant.ofEpochMilli(30 * 60_000L).toString()
        reports = listOf(
            report("jam", "jam", fromM = 3_000.0, toM = 3_300.0),
            report("closed", "closure", fromM = 5_000.0, toM = 5_300.0, blocking = true, endsAt = endsAt),
        )
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(1_000.0)))
        assertEquals("jam", state.ahead?.event?.id)
        // the connection goes: the jam was heard of a moment ago
        trafficKnown = false
        session.onTrafficKnownChanged()
        session.onFix(fix(onRoute(1_000.0)))
        assertEquals("jam", state.ahead?.event?.id)
        // a quarter of an hour later the jam says nothing; the closure still holds
        driveOn(LIVE_REPORT_KEEP_MS + 1_000)
        session.onFix(fix(onRoute(1_000.0)))
        assertEquals("closed", state.ahead?.event?.id)
        // until its end
        driveOn(30 * 60_000L - LIVE_REPORT_KEEP_MS)
        session.onFix(fix(onRoute(1_000.0)))
        assertNull(state.ahead)
    }

    @Test
    fun `offline, the phone's router is asked for a way round a closure ahead`() = navTest {
        reports = listOf(report("closed", "closure", fromM = 4_000.0, toM = 4_300.0, blocking = true))
        // the phone's own answer (no traffic in it)
        http.on("/api/route/route") { HttpResponse(200, otherWay(timeS = 1_500.0), local = true) }
        http.on("/api/route/trace_route") { HttpResponse(200, withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0), local = true) }
        session.start(route, trip, RouteOptions())
        settle()
        trafficKnown = false
        session.onTrafficKnownChanged()
        session.onFix(fix(onRoute(30.0)))
        assertEquals("closed", state.ahead?.event?.id)
        driveOn(180_000)
        assertSameLine(otherWayShape(), state.route.shape)
        assertEquals(NavNotice.ClosedAhead, state.notice)
    }

    @Test
    fun `offline, a long closure ahead is gone round too, which the server only avoids where it can`() = navTest {
        reports = listOf(report("closed", "closure", fromM = 4_000.0, toM = 4_300.0, penalized = true))
        http.on("/api/route/route") { HttpResponse(200, otherWay(timeS = 1_500.0), local = true) }
        http.on("/api/route/trace_route") { HttpResponse(200, withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0), local = true) }
        session.start(route, trip, RouteOptions())
        settle()
        // online it is the server's to weigh: no way round is asked for
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertSame(route, state.route)
        trafficKnown = false
        session.onTrafficKnownChanged()
        driveOn(180_000)
        assertEquals(NavNotice.ClosedAhead, state.notice)
        // (not closed for certain: not called a closed road)
        assertEquals("Closure ahead. Taking another route.", voice.texts.last())
    }

    @Test
    fun `the closures around the route are looked up for the phone's router, every ten minutes`() = navTest {
        val near = report("near", "closure", fromM = 2_000.0, toM = 2_200.0, blocking = true)
        closuresAround = listOf(near)
        session.start(route, trip, RouteOptions())
        settle()
        val around = http.to("/api/traffic/v1/events/along").filter { it.param("closing") == "1" }
        assertEquals(1, around.size)
        assertEquals("5000", around.single().param("within"))
        assertEquals(listOf("near"), known.closures().map { it.id })
        // lifted meanwhile: forgotten with the next lookup, ten minutes on
        closuresAround = emptyList()
        advance(9 * 60_000L)
        assertEquals(listOf("near"), known.closures().map { it.id })
        advance(2 * 60_000L)
        assertEquals(emptyList<String>(), known.closures().map { it.id })
    }

    @Test
    fun `gone offline while a faster way was asked for, it is not taken`() = navTest {
        val answer = CompletableDeferred<Unit>()
        http.on("/api/route/route") {
            answer.await()
            ok(otherWay(timeS = 600.0))
        }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequests().size)
        // the connection goes while the router works; then its answer comes
        trafficKnown = false
        answer.complete(Unit)
        driveOn(5_000)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `the rest of the route timed by the phone's own router is no time to compare with`() = navTest {
        // the other way round: a route with traffic from the server, our rest without
        http.on("/api/route/route") { ok(otherWay(timeS = 600.0)) }
        http.on("/api/route/trace_route") { HttpResponse(200, withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0), local = true) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `without a position no faster way is looked for`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        // three minutes without a position (a long tunnel)
        advance(180_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertEquals(emptyList<Long>(), routeRequestsAt)
        assertSame(route, state.route)
    }

    @Test
    fun `a faster way asked for before the position was lost is not taken when it arrives after`() = navTest {
        // a slow connection: the router's answer takes half a minute
        http.on("/api/route/route") {
            delay(30_000)
            ok(otherWay(timeS = 600.0))
        }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
        // … and in that half minute the car enters a tunnel
        advance(30_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertSame(route, state.route)
        assertNull(state.notice)
        // with positions the same slow answer is taken (the test's other half)
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        driveOn(30_000)
        assertSameLine(otherWayShape(), state.route.shape)
    }

    @Test
    fun `a faster way is not taken once the car is past where it branches off`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        // the car is 2 km into the route; the other way (asked for at 30 m, answered late)
        // left it after 630 m
        session.onFix(fix(onRoute(2_000.0)))
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `a faster way whose turn-off is closer than a turn is first told is not taken`() = navTest {
        // at 10 m/s a turn is first told 400 m ahead: this way leaves the route after 300 m
        routerOffers(otherWay(timeS = 600.0, sharedM = 300.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `a new route that arrives before the car is surely back on the old one is taken`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions())
        // three positions beside the route: a new one is asked for (the answer is not in yet)
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        // two positions on the old route's line: this may be a road that crosses it
        session.onFix(fix(onRoute(320.0)))
        session.onFix(fix(onRoute(340.0)))
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(routeFixture("route/koeln-car-reroute.json").shape, state.route.shape)
    }

    @Test
    fun `back on the route for five positions, a new route still on its way is called off`() = navTest {
        // a slow connection: the answer would take a minute
        http.on("/api/route/route") {
            delay(60_000)
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        assertEquals(RouteStatus.REROUTING, state.status)
        // a few positions on the route may be a road that crosses it
        repeat(4) { session.onFix(fix(onRoute(320.0 + it * 10))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        assertNull(state.speedLimit)
        session.onFix(fix(onRoute(360.0)))
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(50, state.speedLimit?.kph)
        assertEquals(trip, state.waypoints)
        // the answer, a minute later, goes nowhere
        driveOn(90_000)
        assertSame(route, state.route)
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(1, routeRequestsAt.size)
    }

    @Test
    fun `back on the route after a new one could not be had, none is asked for again`() = navTest {
        http.on("/api/route/route") { throw ApiException("no connection") }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        assertEquals(RouteStatus.FAILED, state.status)
        repeat(5) { session.onFix(fix(onRoute(320.0 + it * 10))) }
        // without a network the driver has the route they are on, with its turns
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(trip, state.waypoints)
        assertEquals(TurnShown.LIVE, state.turnShown)
        driveOn(120_000)
        assertEquals(1, routeRequestsAt.size)
        assertEquals(RouteStatus.READY, state.status)
    }

    @Test
    fun `leaving the planned route right after finding it is a detour`() = navTest {
        http.on("/api/route/route") { throw ApiException("no connection") }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        assertEquals(listOf("Route from your location…"), voice.texts)
        // found the planned route (no new one could be had), and left it at once
        repeat(5) { session.onFix(fix(onRoute(320.0 + it * 10))) }
        assertEquals(RouteStatus.READY, state.status)
        repeat(3) { session.onFix(fix(beside(400.0 + it * 30))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        assertFalse(state.toTrip)
        assertEquals("Recalculating…", voice.texts.last())
    }

    @Test
    fun `a road that only crosses the route does not call the new route off`() = navTest {
        http.on("/api/route/route") {
            delay(60_000)
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        // positions on the route's line, driving across it
        session.onFix(fix(beside(320.0)))
        val across = (state.progress!!.bearingDeg + 90) % 360
        repeat(4) { session.onFix(fix(onRoute(320.0)).copy(bearingDeg = across)) }
        assertEquals(RouteStatus.REROUTING, state.status)
        // … and a road beside it, 30 m away, in its direction
        val along = state.progress!!.bearingDeg
        val p = onRoute(400.0)
        val q = onRoute(430.0)
        val side = (along + 90) * PI / 180
        fun aside(at: LngLat, m: Double = 30.0) =
            LngLat(at.lon + m * sin(side) / (111_320 * cos(at.lat * PI / 180)), at.lat + m * cos(side) / 110_540.0)
        repeat(3) { session.onFix(fix(aside(p)).copy(bearingDeg = along)) }
        repeat(3) { session.onFix(fix(aside(q)).copy(bearingDeg = along)) }
        assertEquals(RouteStatus.REROUTING, state.status)
        // (between these cases the car is clearly off the route once: each stands for itself)
        session.onFix(fix(beside(440.0)))
        // … and a road that crosses it at 35°: near its line for seconds, but not along it
        repeat(6) { session.onFix(fix(aside(onRoute(450.0 + it * 8), -12.0 + it * 5)).copy(bearingDeg = (along + 35) % 360)) }
        assertEquals(RouteStatus.REROUTING, state.status)
        session.onFix(fix(beside(500.0)))
        // … and one at a shallow angle, by positions without a direction: from one side of
        // the line to the other
        repeat(6) { session.onFix(fix(aside(onRoute(520.0 + it * 10), -9.0 + it * 3.6))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        session.onFix(fix(beside(600.0)))
        // … and back along the route the wrong way
        repeat(3) { session.onFix(fix(onRoute(640.0))) }
        repeat(3) { session.onFix(fix(onRoute(600.0))) }
        assertEquals(RouteStatus.REROUTING, state.status)
    }

    @Test
    fun `last seen off the route, then without a position, the new route is taken`() = navTest {
        http.on("/api/route/route") {
            delay(30_000)
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        advance(30_000)
        // the old route is known to be wrong: the new one is the better guess. The screens
        // say that they wait for a position, and tell its first turn as the one of the last
        // position (which is where the new route starts)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertEquals(routeFixture("route/koeln-car-reroute.json").shape, state.route.shape)
        assertEquals(TurnShown.LAST_KNOWN, state.turnShown)
    }

    @Test
    fun `beside the route its turns are not spoken, back on it they are`() = navTest {
        http.on("/api/route/route") { throw ApiException("no connection") }
        session.start(route, trip, RouteOptions())
        // 60 m before a turn of the route, but on a road 150 m beside it
        val turnM = cum[route.maneuvers.first { cum[it.beginShapeIndex] > 300 }.beginShapeIndex]
        repeat(3) { session.onFix(fix(beside(turnM - 60))) }
        assertEquals(listOf("Route from your location…"), voice.texts)
        // on the route's line there, while a new route is asked for: this may be a road that
        // crosses the old route, so its turn is still not said
        repeat(4) { session.onFix(fix(onRoute(turnM - 80 + it * 10))) }
        assertEquals(listOf("Route from your location…"), voice.texts)
        // five positions onwards along it: back on the route, and its turn is said
        session.onFix(fix(onRoute(turnM - 40)))
        assertEquals(RouteStatus.READY, state.status)
        session.onFix(fix(onRoute(turnM - 30)))
        assertEquals(2, voice.texts.size)
    }

    @Test
    fun `standing where the detour crosses the old route is not being back on it`() = navTest {
        http.on("/api/route/route") {
            delay(60_000)
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        // a red light on the road of the detour, a few metres from the old route's line: the
        // same position again and again, without a direction of travel
        val light = Fix(onRoute(320.0), speedMps = 0.0, accuracyM = 5.0)
        repeat(6) { session.onFix(light) }
        assertEquals(RouteStatus.REROUTING, state.status)
        assertEquals(TurnShown.NONE, state.turnShown)
        assertEquals(listOf("Route from your location…"), voice.texts)
        // … and a late answer is taken: one such position says nothing about the road
        advance(60_000)
        assertEquals(routeFixture("route/koeln-car-reroute.json").shape, state.route.shape)
    }

    @Test
    fun `no arrival while a new route is asked for, however close its end is`() = navTest {
        http.on("/api/route/route") {
            delay(60_000)
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30))) }
        settle()
        // the detour passes the old route's end (on the other bank, for all the app knows)
        session.onFix(fix(route.shape.last()))
        assertFalse(state.arrived)
        assertEquals(RouteStatus.REROUTING, state.status)
        assertEquals(listOf("Route from your location…"), voice.texts)
    }

    @Test
    fun `a way round a closure that leaves the route too soon is asked for again half a minute later`() = navTest {
        reports = listOf(report("closed", "closure", fromM = 4_000.0, toM = 4_300.0, blocking = true))
        // leaves the route 300 m ahead: closer than a turn is first told (400 m at this speed)
        routerOffers(otherWay(timeS = 1_500.0, sharedM = 300.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertSame(route, state.route)
        driveOn(30_000)
        assertEquals(listOf(180_000L, 210_000L), routeRequestsAt)
        // without a closure the next check is the usual one
        assertSame(route, state.route)
    }

    @Test
    fun `a way round a closure asked for before a stop was reached is not taken, and asked for again soon`() = navTest {
        reports = listOf(report("closed", "closure", fromM = 4_000.0, toM = 4_300.0, blocking = true))
        val answer = CompletableDeferred<Unit>()
        http.on("/api/route/route") {
            answer.await()
            ok(otherWay(timeS = 1_500.0, sharedM = 1_500.0))
        }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        val stop = Place(id = "N9", name = "Bäckerei", lngLat = onRoute(300.0))
        session.start(route, listOf(start, stop, goal), RouteOptions())
        settle()
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        // asked for with the stop still ahead
        assertEquals(3, locations(routeRequests().single()).size)
        // the stop is reached while the router works; then its answer comes, which goes to it
        session.onFix(fix(onRoute(300.0)))
        assertEquals(1, voice.texts.count { it == "Stop reached: Bäckerei" })
        answer.complete(Unit)
        settle()
        assertSame(route, state.route)
        assertNull(state.notice)
        // with the closure ahead asked again half a minute later, without the stop
        driveOn(30_000)
        assertEquals(listOf(180_000L, 210_000L), routeRequestsAt)
        assertEquals(2, locations(routeRequests().last()).size)
        assertEquals(NavNotice.ClosedAhead, state.notice)
    }

    @Test
    fun `a trip that follows a route change at once has its turns said without waiting`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertNotNull(state.notice)
        // ended within the seconds in which a turn waits behind the notice …
        session.stop()
        session.start(route, trip, RouteOptions())
        val turnM = cum[route.maneuvers.first { cum[it.beginShapeIndex] > 300 }.beginShapeIndex]
        session.onFix(fix(onRoute(turnM - 30)))
        // … the next trip's turn cuts in as usual
        assertTrue(voice.said.last().interrupt)
    }

    @Test
    fun `a new route is asked for in the direction the car drives`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30)).copy(bearingDeg = 87.4)) }
        settle()
        val from = routeRequests().single().json.getValue("locations").jsonArray[0].jsonObject
        assertEquals("87", from["heading"].text)
        assertEquals("60", from["heading_tolerance"].text)
        // the destination has no direction
        assertNull(routeRequests().single().json.getValue("locations").jsonArray[1].jsonObject["heading"])
    }

    @Test
    fun `a new route for a car that stands, or without a known direction, is asked for without one`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions())
        repeat(3) { session.onFix(fix(beside(200.0 + it * 30)).copy(speedMps = 1.0, bearingDeg = 87.4)) }
        settle()
        assertNull(routeRequests().single().json.getValue("locations").jsonArray[0].jsonObject["heading"])
    }

    @Test
    fun `what the screens show of the next turn follows the position and the route`() = navTest {
        http.on("/api/route/route") { throw ApiException("no connection") }
        session.start(route, trip, RouteOptions())
        assertEquals(TurnShown.NONE, state.turnShown)
        session.onFix(fix(onRoute(30.0)))
        assertEquals(TurnShown.LIVE, state.turnShown)
        // beside the route, with a position too vague to ask for a new one: not its turn
        session.onFix(fix(beside(100.0), accuracyM = 60.0))
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(TurnShown.NONE, state.turnShown)
        // … also not as "the turn of the last position" when the signal goes after it
        advance(16_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertEquals(TurnShown.NONE, state.turnShown)
        // beside it with a good position: where to go
        session.onFix(fix(beside(100.0)))
        assertEquals(TurnShown.TO_ROUTE, state.turnShown)
        session.onFix(fix(onRoute(30.0)))
        // a tunnel: the turn of the last position, said to be that
        advance(21_000)
        assertEquals(TurnShown.LAST_KNOWN, state.turnShown)
        session.onFix(fix(onRoute(200.0)))
        assertEquals(TurnShown.LIVE, state.turnShown)
        // location switched off: no position will come by itself
        session.setGpsProblem(GpsProblem.UNAVAILABLE)
        assertEquals(TurnShown.NONE, state.turnShown)
        session.onFix(fix(onRoute(220.0)))
        // a new route asked for: the old one's turns are not this road's
        repeat(3) { session.onFix(fix(beside(300.0 + it * 30))) }
        assertEquals(TurnShown.NONE, state.turnShown)
    }

    @Test
    fun `a way that saves less than three minutes does not replace the route`() = navTest {
        routerOffers(otherWay(timeS = 1_000.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
        assertSame(route, state.route)
        assertNull(state.notice)
        // asked again three minutes later
        driveOn(180_000)
        assertEquals(listOf(180_000L, 360_000L), routeRequestsAt)
        assertEquals(1, voice.texts.size)
    }

    @Test
    fun `the same roads with a better time do not replace the route`() = navTest {
        routerOffers("route/koeln-car.json", candidateS = 600.0, restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `closer than 5 km to the destination no other way is looked for`() = navTest {
        routerOffers(otherWay(timeS = 100.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(totalM - 4_900)))
        advance(600_000)
        assertEquals(emptyList<Long>(), routeRequestsAt)
        assertSame(route, state.route)
    }

    @Test
    fun `an alternative the driver chose is only left for a gain beyond its own extra time`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        // the fastest route offered was 6 min 40 faster than this one
        session.start(route, trip, RouteOptions(), fastestTimeS = route.timeS - 400)
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
        // 8 min 20 saved, 3 min + 6 min 40 needed
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `no faster way is looked for while the car is off the route`() = navTest {
        routerOffers(otherWay(timeS = 600.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        driveOn(175_000)
        // one position off the route just before the check: not yet a reason to reroute, and
        // no spot to ask for another way from
        session.onFix(fix(beside(200.0)))
        advance(5_000)
        assertEquals(emptyList<Long>(), routeRequestsAt)
    }

    @Test
    fun `a closure ahead is gone round, whatever the times say`() = navTest {
        reports = listOf(report("closed", "closure", fromM = 4_000.0, toM = 4_300.0, blocking = true, title = "L 100 gesperrt", placed = true))
        // the way through the centre takes longer than the rest of the route would
        // Even while traffic reloads, this way avoids the closure we know about.
        http.on("/api/route/route") { HttpResponse(200, otherWay(timeS = 1_500.0), missingTraffic = "*") }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        session.start(route, trip, RouteOptions(), voiceMode = VoiceMode.ALERTS_ONLY)
        settle()
        session.onFix(fix(onRoute(30.0)))
        assertEquals("closed", state.ahead?.event?.id)
        driveOn(180_000)

        assertSameLine(otherWayShape(), state.route.shape)
        assertEquals(NavNotice.ClosedAhead, state.notice)
        assertTrue(state.route.trafficIncomplete)
        assertEquals("The road ahead is closed. Taking another route.", voice.said.last().text)
        assertFalse(voice.said.last().interrupt)
        assertNull(state.ahead)
        advance(30_000)
        assertNull(state.notice)
    }

    @Test
    fun `a road closing ahead is told and gone round when its line runs against the drive`() = navTest {
        val closedAt = cum.first { it >= 5_000.0 }
        val at = closedAt - 1_500
        routerOffers(otherWay(fromM = at, timeS = 1_500.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(at)))
        driveOn(60_000)
        assertNull(state.ahead)

        // the reports are looked up every two minutes …
        reports = listOf(report("closed", "closure", fromM = 5_000.0, toM = 5_300.0, blocking = true, title = "L 100 gesperrt", against = true))
        driveOn(70_000)
        assertEquals("closed", state.ahead?.event?.id)
        assertEquals(1_500.0, state.ahead!!.aheadM, 5.0)
        assertEquals("In 1.5 kilometres the road is closed: A57.", voice.said.last().text)

        // … and another way every three
        driveOn(50_000)
        assertSameLine(otherWayShape(fromM = at), state.route.shape)
        assertEquals(NavNotice.ClosedAhead, state.notice)
        assertEquals("The road ahead is closed. Taking another route.", voice.said.last().text)
    }

    @Test
    fun `a closed road that was announced is not announced again once the way round it is taken`() = navTest {
        reports = listOf(
            report("first", "closure", fromM = 4_000.0, toM = 4_300.0, blocking = true, placed = true),
            report("second", "closure", fromM = 4_000.0, toM = 4_300.0, blocking = true, placed = true),
        )
        routerOffers(otherWay(fromM = 2_500.0, timeS = 1_500.0), restS = 1_100.0)
        session.start(route, trip, RouteOptions(), voiceMode = VoiceMode.ALERTS_ONLY)
        settle()
        session.onFix(fix(onRoute(2_500.0)))
        driveOn(180_000)
        assertEquals(NavNotice.ClosedAhead, state.notice)
        // on along the new route, with its own reports
        settle()
        session.onFix(fix(onRoute(2_800.0)))
        assertEquals(2, voice.texts.size)
        assertTrue(voice.texts[0], Regex("In 1\\.\\d kilometres the road is closed: A57\\.").matches(voice.texts[0]))
        assertEquals("The road ahead is closed. Taking another route.", voice.texts[1])
    }

    @Test
    fun `a closure ahead is gone round also close to the destination`() = navTest {
        reports = listOf(report("closed", "closure", fromM = totalM - 2_000, toM = totalM - 1_800, blocking = true))
        // the way round starts where the car is
        val here = onRoute(totalM - 4_000)
        http.on("/api/route/route") { ok(otherWay(fromM = totalM - 4_000, timeS = 1_500.0)) }
        http.on("/api/route/trace_route") { ok(withTripTime(fixture("trace/koeln-car-time.json"), 1_100.0)) }
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(here))
        driveOn(180_000)
        assertEquals(NavNotice.ClosedAhead, state.notice)
    }

    @Test
    fun `a route through the closure is not a way round it`() = navTest {
        reports = listOf(report("closed", "closure", fromM = 4_000.0, toM = 4_300.0, blocking = true))
        routerOffers("route/koeln-car.json", candidateS = 1_000.0, restS = 1_100.0)
        session.start(route, trip, RouteOptions())
        settle()
        session.onFix(fix(onRoute(30.0)))
        driveOn(180_000)
        assertEquals(1, routeRequestsAt.size)
        assertSame(route, state.route)
        assertNull(state.notice)
    }

    @Test
    fun `the simulation looks for a faster way every 20 seconds`() = navTest {
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        drive(70)
        assertEquals(listOf(20_000L, 40_000L, 60_000L), routeRequestsAt)
    }

    // ---- ending and starting ----

    @Test
    fun `ending navigation stops the voice and everything that was going on`() = navTest {
        http.on("/api/route/route") {
            delay(3_000)
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(route, trip, RouteOptions(), simulation = Simulation(offRoute = true))
        assertTrue(session.isActive)
        // off the route, the new one is on its way
        drive(9)
        assertEquals(RouteStatus.REROUTING, state.status)
        val said = voice.said.size
        val asked = http.requests.size

        session.stop()
        assertNull(session.state.value)
        assertFalse(session.isActive)
        assertEquals(1, voice.stops)
        session.onFix(fix(onRoute(1_100.0)))
        session.setVoiceMode(VoiceMode.FULL)
        session.setGpsProblem(GpsProblem.DENIED)
        advance(600_000)
        assertNull(session.state.value)
        assertEquals(said, voice.said.size)
        assertEquals(asked, http.requests.size)
        // ending twice is harmless
        session.stop()
        assertEquals(1, voice.stops)
    }

    @Test
    fun `a trip that replaces a trip never shows "no trip" in between`() = navTest {
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(30.0)))
        val seen = ArrayList<NavState?>()
        val watching = CoroutineScope(Dispatchers.Unconfined).launch { session.state.collect { seen += it } }
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        settle()
        watching.cancel()
        assertTrue(seen.none { it == null })
        assertTrue(state.simulated)
    }

    @Test
    fun `starting another trip replaces the first one cleanly`() = navTest {
        session.start(route, trip, RouteOptions(), simulation = Simulation())
        drive(30)
        assertNotNull(state.fix)
        val firstTripAsked = onRouteLookups().size
        assertEquals(1, firstTripAsked)

        val other = routeFixture(throughTheCentre, id = "r1")
        val park = Place(id = "N9", name = "Rheinpark", lngLat = LngLat(6.9745, 50.9480))
        session.start(other, listOf(start, park), RouteOptions(), voiceMode = VoiceMode.MUTED)
        assertEquals(1, voice.stops)
        assertSame(other, state.route)
        assertEquals(listOf(start, park), state.waypoints)
        assertTrue(state.muted)
        assertFalse(state.simulated)
        assertNull(state.fix)
        assertNull(state.progress)
        assertFalse(state.arrived)

        val said = voice.said.size
        advance(125_000)
        // the first trip's simulation and lookups are gone: no positions, one lookup per round
        assertNull(state.fix)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertEquals(firstTripAsked + 2, onRouteLookups().size)
        assertEquals(said, voice.said.size)
        assertSame(other, state.route)
    }

    @Test
    fun `a trip started again says its turns again`() = navTest {
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(cum[61] - 40)))
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(cum[61] - 40)))
        assertEquals(List(2) { "Take the A 4, A 3 exit toward Zoobrücke, Zentrum." }, voice.texts)
    }

    // ---- by bike and on foot ----

    @Test
    fun `by bike there are no traffic lookups, speed limits or faster ways`() = navTest {
        val bike = routeFixture("route/koeln-bike.json", mode = TravelMode.BIKE)
        val dom = Place(id = "W1", name = "Kölner Dom", lngLat = LngLat(6.9583, 50.9413))
        val park = Place(id = "N9", name = "Rheinpark", lngLat = LngLat(6.9745, 50.9480))
        session.start(bike, listOf(dom, park), RouteOptions(), simulation = Simulation())
        val states = drive(120)

        assertEquals(emptyList<Request>(), http.requests)
        assertTrue(states.all { it.speedLimit == null && it.ahead == null && it.congestion.isEmpty() })
        assertTrue(state.arrived)
        assertEquals("You have arrived", voice.texts.last())
    }

    @Test
    fun `on foot a walker off the route gets a new walking route, its roads are checked, and nothing else is asked`() = navTest {
        val walk = routeFixture("route/koeln-walk-de.json", mode = TravelMode.WALK)
        // (a reroute asks for no alternatives, the recorded answer has two)
        http.on("/api/route/route") { ok(JsonObject(fixtureJson("route/koeln-walk-de.json") - "alternates").toString()) }
        http.on("/api/route/trace_attributes") { ok("""{"edges":[{"length":1.5,"use":"footway","sidewalk":"none"}]}""") }
        val dom = Place(id = "W1", name = "Kölner Dom", lngLat = LngLat(6.9583, 50.9413))
        val park = Place(id = "N9", name = "Rheinpark", lngLat = LngLat(6.9745, 50.9480))
        session.start(walk, listOf(dom, park), RouteOptions())
        repeat(3) { session.onFix(fix(beside(300.0 + it * 10, walk))) }
        advance(600_000)

        // the route, and once whether it follows a busy road: no traffic, speed limits or lanes
        assertEquals(listOf("/api/route/route", "/api/route/trace_attributes"), http.requests.map { it.path })
        val (asked, roads) = http.requests
        assertEquals("pedestrian", asked.json["costing"].text)
        assertNull(asked.json["date_time"])
        assertNull(asked.json["alternates"])
        assertEquals("pedestrian", roads.json["costing"].text)
        assertTrue("edge.sidewalk" in roads.json.at("filters", "attributes")!!.jsonArray.map { it.text })
        assertEquals(TravelMode.WALK, state.route.mode)
        assertEquals(RouteStatus.READY, state.status)
    }

    @Test
    fun `standing beside the road the route begins on, a new route is asked for once, not again and again`() = navTest {
        // a square, a field, a large car park: the nearest road is more than 50 m away, and
        // every route from here begins there
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        session.start(route, trip, RouteOptions())
        val here = beside(0.0)
        repeat(30) {
            session.onFix(Fix(here, speedMps = 0.0, accuracyM = 5.0))
            advance(1_000)
        }
        assertEquals(1, routeRequestsAt.size)
        assertEquals(listOf("Route from your location…"), voice.texts)
        assertEquals(RouteStatus.READY, state.status)
        // driving off from there, away from the route: asked again from the new place
        repeat(3) {
            session.onFix(fix(beside(400.0)))
            advance(1_000)
        }
        assertEquals(2, routeRequestsAt.size)
    }

    @Test
    fun `a trip that starts beside the road, in a car park, says where to go and asks for no new route`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        // planned from where the car stands, 126 m from the road the route begins on
        val parked = beside(0.0)
        val from = Place(id = "my-location", name = "My location", lngLat = parked, isMyLocation = true)
        session.start(route, listOf(from, goal), RouteOptions())
        repeat(10) {
            session.onFix(Fix(parked, speedMps = 0.0, accuracyM = 5.0))
            advance(1_000)
        }
        assertEquals(emptyList<Long>(), routeRequestsAt)
        assertEquals(emptyList<String>(), voice.texts)
        assertEquals(TurnShown.TO_ROUTE, state.turnShown)
        // on the road, the first turn
        session.onFix(fix(onRoute(5.0)))
        assertEquals(TurnShown.LIVE, state.turnShown)
    }

    @Test
    fun `turned round on the route's road, a new route is asked for in the car's direction`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(600.0)))
        val along = state.progress!!.bearingDeg
        val back = (along + 180) % 360
        // driving back along the route: every position lies on it
        repeat(4) { session.onFix(fix(onRoute(590.0 - it * 10)).copy(bearingDeg = back)) }
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(emptyList<Long>(), routeRequestsAt)
        session.onFix(fix(onRoute(550.0)).copy(bearingDeg = back))
        settle()
        assertEquals(1, routeRequestsAt.size)
        assertEquals("Recalculating…", voice.texts.last())
        val from = routeRequests().single().json.getValue("locations").jsonArray[0].jsonObject
        assertEquals(Math.round(back).toInt().mod(360).toString(), from["heading"].text)
    }

    @Test
    fun `a bend, a slow crawl or one odd direction is not turning round`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(route, trip, RouteOptions())
        session.onFix(fix(onRoute(600.0)))
        val along = state.progress!!.bearingDeg
        val back = (along + 180) % 360
        // against the route, but at walking pace (a compass says little there)
        repeat(8) { session.onFix(fix(onRoute(600.0)).copy(speedMps = 1.0, bearingDeg = back)) }
        // across it
        repeat(8) { session.onFix(fix(onRoute(600.0)).copy(bearingDeg = (along + 90) % 360)) }
        // against it four times, then along it again
        repeat(4) { session.onFix(fix(onRoute(600.0)).copy(bearingDeg = back)) }
        session.onFix(fix(onRoute(610.0)).copy(bearingDeg = along))
        repeat(4) { session.onFix(fix(onRoute(610.0)).copy(bearingDeg = back)) }
        settle()
        assertEquals(emptyList<Long>(), routeRequestsAt)
        assertEquals(RouteStatus.READY, state.status)
    }

    @Test
    fun `a stop that was reached stays behind when the car turns round after it`() = navTest {
        val via = StationTrip()
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        // up to 15 m short of the stop: reached (someone gets out)
        for (m in listOf(stopM - 300, stopM - 200, stopM - 100, stopM - 40, stopM - 15)) session.onFix(fix(via.at(m)))
        assertEquals(1, voice.texts.count { it == "Stop reached: Hauptbahnhof" })
        // turned round in a driveway, and back the way the car came: 60 m and more before
        // the stop again, against the route
        repeat(5) {
            val m = stopM - 60 - it * 10
            // against the direction the route has there
            val back = (bearingDeg(via.at(m), via.at(m + 5)) + 180) % 360
            session.onFix(fix(via.at(m)).copy(bearingDeg = back))
        }
        settle()
        // the route itself goes on from the stop back along this road (round a block north of
        // it): followed, onwards from the stop; the stop is not driven to again
        assertEquals(emptyList<Request>(), routeRequests())
        assertTrue(state.progress!!.snap.alongM > stopM + 100)
        assertEquals(1, voice.texts.count { it == "Stop reached: Hauptbahnhof" })
    }

    /** Metres east of home along one straight street. */
    private fun street(m: Double) = LngLat(6.95 + m / 70_120, 50.943)

    /** To the bakery and back home the same way, to a door 10 m west of where the car is parked. */
    private fun startOutAndBack(nav: Nav, bakeryM: Double = 1500.0) {
        fun maneuver(type: Int, at: Int, to: Int, lengthM: Double, stop: Int? = null) =
            Maneuver(type, "Maneuver $type", stop, lengthM = lengthM, timeS = lengthM / 14, beginShapeIndex = at, endShapeIndex = to)
        val outAndBack = route.copy(
            shape = listOf(street(0.0), street(bakeryM), street(-10.0)),
            maneuvers = listOf(maneuver(1, 0, 1, bakeryM), maneuver(4, 1, 1, 0.0, stop = 1), maneuver(1, 1, 2, bakeryM + 10), maneuver(4, 2, 2, 0.0)),
            lengthM = 2 * bakeryM + 10,
            timeS = 215.0,
        )
        val home = Place(id = "N1", name = "Home", lngLat = street(0.0))
        val bakery = Place(id = "N8", name = "Bäckerei", lngLat = street(bakeryM))
        nav.session.start(outAndBack, listOf(home, bakery, home.copy(lngLat = street(-10.0))), RouteOptions())
    }

    @Test
    fun `a stop reached before losing GPS stays behind on the next reroute`() = navTest {
        startOutAndBack(this)
        for (m in listOf(0.0, 500.0, 1000.0, 1450.0, 1500.0)) session.onFix(fix(street(m)))
        val reached = "Stop reached: Bäckerei"
        assertEquals(1, voice.texts.count { it == reached })
        advance(20_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        val home = street(-10.0)
        val detour = listOf(60, 70, 80).map { street(1400.0).copy(lat = 50.943 + it / 111_195.0) }
        val shape = JsonPrimitive(encodePolyline(listOf(detour.last(), home), 6))
        http.on("/api/route/route") {
            ok("""{"trip":{"summary":{"length":1.41,"time":100},"legs":[{"shape":$shape}]}}""")
        }
        for (point in detour) session.onFix(fix(point))
        settle()
        assertNull(state.gps)
        val asked = locations(routeRequests().single())
        assertEquals(2, asked.size)
        assertSamePlace(detour.last(), asked.first())
        assertSamePlace(home, asked.last())
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(listOf(reached, "Recalculating…"), voice.texts.filter { it == reached || it == "Recalculating…" })
    }

    @Test
    fun `out and back on one street, the trip begins on the way out`() = navTest {
        startOutAndBack(this)
        // GPS puts the parked car 6 m west: nearer to the end of the route than to its start
        session.onFix(fix(street(-6.0), accuracyM = 8.0).copy(speedMps = 0.0))
        assertFalse(state.arrived)
        for (m in listOf(20.0, 500.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        assertEquals(2510.0, state.progress!!.remainingM, 5.0)
        assertEquals(emptyList<String>(), voice.texts)
    }

    @Test
    fun `the trip opened again on the way back goes on there once the car moves`() = navTest {
        startOutAndBack(this)
        for (m in listOf(800.0, 770.0, 740.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        assertEquals(750.0, state.progress!!.remainingM, 5.0)
    }

    private val question = "Were you at Bäckerei?"
    private val reachedBakery = "Stop reached: Bäckerei"

    /** Answers every route with straight lines between its stops. */
    private fun answerStraight() = http.on("/api/route/route") { request ->
        val at = locations(request)
        val legs = at.zipWithNext().joinToString(",") { (a, b) ->
            """{"shape":${JsonPrimitive(encodePolyline(listOf(a, b), 6))},"maneuvers":[
                {"type":1,"instruction":"Go.","length":1,"time":60,"begin_shape_index":0,"end_shape_index":1},
                {"type":4,"instruction":"Arrive.","length":0,"time":0,"begin_shape_index":1,"end_shape_index":1}]}"""
        }
        ok("""{"trip":{"legs":[$legs],"summary":{"length":9,"time":600}}}""")
    }

    /** Seen 40 m from home, then 9 km out on the way back: it may have turned round before the bakery. */
    private fun Nav.backWithoutPosition() {
        startOutAndBack(this, bakeryM = 12_000.0)
        answerStraight()
        for (m in listOf(0.0, 20.0, 40.0, 9000.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        // it may still be on the way out (`street` is some 10 m off after so many kilometres)
        assertEquals(15_010.0, state.progress!!.remainingM, 20.0)
        assertNull(state.question)
        for (m in listOf(8980.0, 8960.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        assertEquals(8970.0, state.progress!!.remainingM, 20.0)
        assertEquals("Bäckerei", state.question?.name)
        assertEquals(1, voice.texts.count { it == question })
        assertFalse(reachedBakery in voice.texts)
    }

    /** Three positions 100 m beside the way home. */
    private fun Nav.leaveRoute() {
        for (m in listOf(8900.0, 8880.0, 8860.0)) session.onFix(fix(street(m).copy(lat = 50.943 + 100 / 111_195.0), accuracyM = 8.0))
        settle()
    }

    @Test
    fun `a stop on the way out, passed without a position, counts when the driver was there`() = navTest {
        backWithoutPosition()
        session.answerStop(state.question!!, visited = true)
        for (m in listOf(8940.0, 8920.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        settle()
        assertNull(state.question)
        assertEquals(0, state.stopsAhead)
        assertEquals(8930.0, state.progress!!.remainingM, 20.0)
        assertEquals(emptyList<Request>(), routeRequests())
        // and it stays behind when the car leaves the route
        leaveRoute()
        assertEquals(2, locations(routeRequests().single()).size)
    }

    @Test
    fun `a stop the driver was not at yet gets a new route`() = navTest {
        backWithoutPosition()
        session.answerStop(state.question!!, visited = false)
        settle()
        val asked = locations(routeRequests().single())
        assertSamePlace(street(8960.0), asked[0])
        assertSamePlace(street(12_000.0), asked[1])
        assertEquals(3, asked.size)
        assertEquals(RouteStatus.READY, state.status)
        assertNull(state.question)
        assertEquals(1, state.stopsAhead)
    }

    @Test
    fun `without an answer a stop stays in the trip, and the question stays once`() = navTest {
        backWithoutPosition()
        leaveRoute()
        assertEquals(3, locations(routeRequests().single()).size)
        assertEquals(RouteStatus.READY, state.status)
        assertEquals("Bäckerei", state.question?.name)
        assertEquals(1, voice.texts.count { it == question })
        session.answerStop(state.question!!, visited = true)
        settle()
        assertEquals(2, locations(routeRequests().last()).size)
        assertNull(state.question)
    }

    @Test
    fun `at the stop after all, there is nothing to ask any more`() = navTest {
        backWithoutPosition()
        session.onFix(fix(street(12_000.0), accuracyM = 8.0))
        assertNull(state.question)
        assertEquals(1, voice.texts.count { it == reachedBakery })
    }

    /** On the way out at 5 km, `minutes` without a position, then back at 3 km on another street. */
    private fun Nav.offTheRouteAfter(minutes: Int) {
        startOutAndBack(this, bakeryM = 12_000.0)
        answerStraight()
        for (m in listOf(0.0, 20.0, 1500.0, 3000.0, 5000.0)) session.onFix(fix(street(m)))
        advance(minutes * 60_000L)
        for (m in listOf(3000.0, 2980.0, 2960.0)) session.onFix(fix(street(m).copy(lat = 50.943 + 200 / 111_195.0)))
        settle()
        assertEquals(RouteStatus.READY, state.status)
        assertEquals(3, locations(routeRequests().single()).size)
    }

    @Test
    fun `a new route after a long gap asks about the stop, and goes on without it`() = navTest {
        offTheRouteAfter(minutes = 12)
        assertEquals("Bäckerei", state.question?.name)
        assertEquals(listOf("Recalculating…", question), voice.texts.takeLast(2))
        session.answerStop(state.question!!, visited = true)
        settle()
        assertEquals(2, locations(routeRequests().last()).size)
        assertEquals(RouteStatus.READY, state.status)
        assertNull(state.question)
    }

    @Test
    fun `the new route goes to the stop already when the driver was not there`() = navTest {
        offTheRouteAfter(minutes = 12)
        session.answerStop(state.question!!, visited = false)
        settle()
        assertNull(state.question)
        assertEquals(1, routeRequests().size)
    }

    @Test
    fun `a gap the driver has answered for is not asked about again`() = navTest {
        startOutAndBack(this, bakeryM = 12_000.0)
        answerStraight()
        for (m in listOf(0.0, 20.0, 40.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        advance(12 * 60_000L)
        for (m in listOf(9000.0, 8980.0, 8960.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        session.answerStop(state.question!!, visited = false)
        settle()
        for (m in listOf(9020.0, 9040.0, 9060.0)) session.onFix(fix(street(m).copy(lat = 50.943 + 100 / 111_195.0), accuracyM = 8.0))
        settle()
        assertEquals(2, routeRequests().size)
        assertNull(state.question)
    }

    @Test
    fun `a gap too short to have been at the stop asks nothing`() = navTest {
        offTheRouteAfter(minutes = 2)
        assertNull(state.question)
        assertFalse(question in voice.texts)
    }

    @Test
    fun `with few positions the car goes on from the stop it was at`() = navTest {
        startOutAndBack(this, bakeryM = 12_000.0)
        for (m in listOf(9800.0, 9820.0, 12_000.0, 11_700.0, 11_680.0)) session.onFix(fix(street(m), accuracyM = 8.0))
        assertEquals(11_690.0, state.progress!!.remainingM, 20.0)
        assertEquals(1, voice.texts.count { it == "Stop reached: Bäckerei" })
    }

    @Test
    fun `turned round before a stop, driving on away from it does not reach it on the way back`() = navTest {
        // one straight street, out to the bakery and back home
        fun street(m: Double) = LngLat(6.95 + m / 70_120, 50.943)
        fun leg(from: Double, to: Double) = """{"shape":${JsonPrimitive(encodePolyline(listOf(street(from), street(to)), 6))},"maneuvers":[
            {"type":1,"instruction":"Go.","length":1,"time":60,"begin_shape_index":0,"end_shape_index":1},
            {"type":4,"instruction":"Arrive.","length":0,"time":0,"begin_shape_index":1,"end_shape_index":1}]}"""
        fun answer(from: Double) = """{"trip":{"legs":[${leg(from, 1500.0)},${leg(1500.0, 0.0)}],"summary":{"length":2,"time":120}}}"""
        val home = Place(id = "N1", name = "Home", lngLat = street(0.0))
        val bakery = Place(id = "N8", name = "Bäckerei", lngLat = street(1500.0))
        http.on("/api/route/route") { ok(answer(0.0)) }
        session.start(router.liveRoute(listOf(home, bakery, home).map { it.lngLat }, TravelMode.CAR, RouteOptions(), "r0"), listOf(home, bakery, home), RouteOptions())
        // the router's answer takes the car 30 m further
        val answered = CompletableDeferred<Unit>()
        http.on("/api/route/route") { request ->
            val from = (locations(request).first().lon - 6.95) * 70_120
            answered.await()
            ok(answer(from))
        }
        fun drive(m: Double, bearing: Double) = session.onFix(fix(street(m)).copy(bearingDeg = bearing))
        for (m in listOf(0.0, 700.0, 1350.0)) drive(m, 90.0)
        // (the new route begins at 1300 m)
        for (m in listOf(1340.0, 1330.0, 1320.0, 1310.0, 1300.0, 1290.0, 1280.0, 1270.0)) drive(m, 270.0)
        settle()
        answered.complete(Unit)
        settle()
        assertEquals(RouteStatus.READY, state.status)
        // still away from the bakery: a new route that goes there, not on past it
        for (m in listOf(1260.0, 1250.0, 1240.0, 1230.0, 1220.0)) drive(m, 270.0)
        settle()
        assertFalse(voice.texts.any { it.startsWith("Stop reached") })
        assertSamePlace(bakery.lngLat, locations(http.to("/api/route/route").last())[1])
        assertSamePlace(street(1220.0), locations(http.to("/api/route/route").last())[0])
        for (m in listOf(1230.0, 1350.0, 1480.0)) drive(m, 90.0)
        assertEquals(1, voice.texts.count { it == "Stop reached: Bäckerei" })
    }

    @Test
    fun `without a bearing from the device, the direction comes from where the car was`() = navTest {
        val via = StationTrip()
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        // slow (the device gives no direction at walking pace) to 15 m short of the stop …
        for (m in listOf(stopM - 300, stopM - 200, stopM - 100, stopM - 40, stopM - 15)) session.onFix(fix(via.at(m)).copy(speedMps = 1.0))
        // … turned round there, and on the way the route itself takes back from the stop (it
        // goes round a block north of it first; the way back is the other carriageway, beside
        // the one the car came on), with no position at the turn
        val legEnd = stopPositions(via.route, listOf(start, via.station, goal)).single()!!
        for (m in listOf(190.0, 205.0, 222.0, 235.0, 250.0)) session.onFix(fix(via.at(legEnd + m)).copy(speedMps = 1.0))
        settle()
        assertEquals(emptyList<Request>(), routeRequests())
        assertTrue(state.progress!!.snap.alongM > legEnd + 200)
    }

    @Test
    fun `a vague fix says no turn, the precise one at that spot does`() = navTest {
        session.start(route, trip, RouteOptions())
        val turnM = cumulative(route.shape)[route.maneuvers[2].beginShapeIndex]
        session.onFix(fix(onRoute(turnM - 600)))
        val before = voice.texts.size
        // 100 m of error, just before the turn: not where the car surely is
        session.onFix(fix(onRoute(turnM - 30), accuracyM = 100.0))
        assertEquals(before, voice.texts.size)
        // a precise fix there: the turn is said
        session.onFix(fix(onRoute(turnM - 30)))
        assertTrue(voice.texts.size > before)
    }

    @Test
    fun `a vague fix that lands beyond a stop does not reach it`() = navTest {
        val bakery = Place(id = "N9", name = "Bäckerei", lngLat = onRoute(1_000.0))
        session.start(route, listOf(start, bakery, goal), RouteOptions())
        session.onFix(fix(onRoute(900.0)))
        // 100 m of error, snapped onto the route 10 m past the stop: says nothing of it
        session.onFix(fix(onRoute(1_010.0), accuracyM = 100.0))
        assertFalse(voice.texts.contains("Stop reached: Bäckerei"))
        // a precise one there does
        session.onFix(fix(onRoute(1_010.0)))
        assertEquals(1, voice.texts.count { it == "Stop reached: Bäckerei" })
    }

    @Test
    fun `a vague fix does not move the spot along the route the next precise one is matched from`() = navTest {
        val via = StationTrip()
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        val legEnd = stopPositions(via.route, listOf(start, via.station, goal)).single()!!
        for (m in listOf(stopM - 300, stopM - 200, stopM - 150)) session.onFix(fix(via.at(m)))
        // 100 m of error, on the way back from the stop (the carriageway beside the approach)
        session.onFix(fix(via.at(legEnd + 230), accuracyM = 100.0))
        // the next precise fix, 110 m short of the stop: on the approach, the stop still ahead
        session.onFix(fix(via.at(stopM - 110)))
        assertEquals(stopM - 110, state.progress!!.snap.alongM, 3.0)
        assertFalse(voice.texts.contains("Stop reached: Hauptbahnhof"))
    }

    @Test
    fun `a last stop just before the destination is heard with the fix that arrives`() = navTest {
        val bakery = Place(id = "N9", name = "Bäckerei", lngLat = onRoute(totalM - 10))
        session.start(route, listOf(start, bakery, goal), RouteOptions())
        session.onFix(fix(onRoute(totalM - 300)))
        // one fix past both: at the destination
        session.onFix(fix(route.shape.last()))
        assertTrue(state.arrived)
        val said = voice.said.map { it.text }
        val stop = said.indexOf("Stop reached: Bäckerei")
        val arrived = said.indexOf("You have arrived")
        assertTrue("$said", stop >= 0 && arrived > stop)
        // queued after it, not cutting it off
        assertFalse(voice.said[arrived].interrupt)
    }

    @Test
    fun `a last stop reached one fix before the destination is not cut off by the arrival`() = navTest {
        val bakery = Place(id = "N9", name = "Bäckerei", lngLat = onRoute(totalM - 35))
        session.start(route, listOf(start, bakery, goal), RouteOptions())
        session.onFix(fix(onRoute(totalM - 300)))
        session.onFix(fix(onRoute(totalM - 30)))
        assertEquals("Stop reached: Bäckerei", voice.said.last().text)
        assertFalse(state.arrived)
        // the next fix, while that may still be spoken
        session.onFix(fix(route.shape.last()))
        assertTrue(state.arrived)
        assertEquals("You have arrived", voice.said.last().text)
        assertFalse(voice.said.last().interrupt)
    }

    @Test
    fun `a stop reached with the position that asks for a new route is still heard`() = navTest {
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        val shape = route.shape
        val along = cumulative(shape)
        // a shop 70 m off the road, in its car park
        val shop = Place(id = "N9", name = "Bäckerei", lngLat = beside(shape, along, 2_000.0, -70.0))
        session.start(route, listOf(start, shop, goal), RouteOptions())
        session.onFix(fix(onRoute(1_700.0)))
        session.onFix(fix(beside(shape, along, 1_850.0, -80.0)))
        session.onFix(fix(beside(shape, along, 1_950.0, -80.0)))
        // the third position off the route, at the shop: reached, and a new route asked for
        session.onFix(fix(shop.lngLat))
        val said = voice.said.map { it.text }
        val stop = said.indexOf("Stop reached: Bäckerei")
        val rerouting = said.indexOf("Recalculating…")
        assertTrue("$said", stop >= 0 && rerouting > stop)
        // queued after it, not cutting it off
        assertFalse(voice.said[rerouting].interrupt)
    }

    /** A point `sideM` to the left of the route at `m` along it (a road beside it, a car park). */
    private fun beside(shape: List<LngLat>, along: DoubleArray, m: Double, sideM: Double): LngLat {
        val a = pointAlong(shape, along, m).point
        val b = pointAlong(shape, along, m + 5).point
        val left = Math.toRadians(bearingDeg(a, b) - 90)
        return LngLat(a.lon + sideM * kotlin.math.sin(left) / (111_320 * kotlin.math.cos(Math.toRadians(a.lat))), a.lat + sideM * kotlin.math.cos(left) / 110_540)
    }

    @Test
    fun `turned into the stop's car park short of its road point, the stop is reached and not driven back to`() = navTest {
        val via = StationTrip()
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        // on the road up to 30 m short of the stop's road point (told as reached from 40 m)
        for (m in listOf(stopM - 300, stopM - 200, stopM - 100, stopM - 30)) session.onFix(fix(via.at(m)))
        // then into its car park, away from the road (on the side where no other part of the route is)
        repeat(5) { session.onFix(fix(beside(via.shape, via.along, stopM - 30, -(60.0 + it * 5)))) }
        settle()
        assertEquals(1, voice.texts.count { it == "Stop reached: Hauptbahnhof" })
        // queued behind whatever this position also said (a turn prompt), not cutting it off
        assertFalse(voice.said.first { it.text == "Stop reached: Hauptbahnhof" }.interrupt)
        // the new route goes on to the destination, not back to the stop's road point
        val asked = locations(routeRequests().single())
        assertEquals(2, asked.size)
        assertSamePlace(goal.lngLat, asked[1])
    }

    @Test
    fun `on a road beside the route past the stop, the stop is still ahead`() = navTest {
        val via = StationTrip()
        http.on("/api/route/route") { ok(fixture("route/koeln-car-reroute.json")) }
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        for (m in listOf(stopM - 300, stopM - 200, stopM - 120)) session.onFix(fix(via.at(m)))
        // off the route 60 m before the stop, onto a road 70 m beside it: its positions lie
        // level with points past the stop, but the car never came to the stop
        repeat(5) { session.onFix(fix(beside(via.shape, via.along, stopM + 35 + it * 5, 70.0))) }
        settle()
        assertEquals(0, voice.texts.count { it == "Stop reached: Hauptbahnhof" })
        val asked = locations(routeRequests().single())
        assertEquals(3, asked.size)
        assertSamePlace(via.station.lngLat, asked[1])
    }

    @Test
    fun `back on the old route beyond a stop not reached, the reroute is not called off`() = navTest {
        val via = StationTrip()
        val answer = CompletableDeferred<Unit>()
        http.on("/api/route/route") {
            answer.await()
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        for (m in listOf(stopM - 400, stopM - 300)) session.onFix(fix(via.at(m)))
        // off the route before the stop (the side where no other part of the route is)
        repeat(4) { session.onFix(fix(beside(via.shape, via.along, stopM - 280 + it * 10, -(80.0 + it * 5)))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        // back on the old route well past the stop (and away from it), driving along it
        for (k in 0 until 8) {
            val m = stopM + 400 + k * 15
            session.onFix(fix(via.at(m)).copy(bearingDeg = bearingDeg(via.at(m), via.at(m + 5))))
        }
        // the stop was skipped: the new route (with it) is still awaited
        assertEquals(RouteStatus.REROUTING, state.status)
        assertEquals(0, voice.texts.count { it == "Stop reached: Hauptbahnhof" })
        answer.complete(Unit)
        settle()
    }

    @Test
    fun `back on the old route before a stop reached on the detour, the reroute is not called off`() = navTest {
        val via = StationTrip()
        val answer = CompletableDeferred<Unit>()
        http.on("/api/route/route") {
            answer.await()
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        for (m in listOf(stopM - 400, stopM - 300)) session.onFix(fix(via.at(m)))
        repeat(4) { session.onFix(fix(beside(via.shape, via.along, stopM - 280 + it * 10, -(80.0 + it * 5)))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        // on the detour, at the stop itself
        session.onFix(fix(via.station.lngLat))
        assertEquals(1, voice.texts.count { it == "Stop reached: Hauptbahnhof" })
        // then back on the old route 95 m before the stop, driving along it: the old route
        // would lead back to the stop, so the new one is still waited for
        for (k in 0 until 6) {
            val m = stopM - 95 + k * 12
            session.onFix(fix(via.at(m)).copy(bearingDeg = bearingDeg(via.at(m), via.at(m + 5))))
        }
        assertEquals(RouteStatus.REROUTING, state.status)
        answer.complete(Unit)
        settle()
        assertTrue(state.route !== via.route)
    }

    @Test
    fun `a stop reached on the detour while the router works is not driven back to`() = navTest {
        val via = StationTrip()
        val first = CompletableDeferred<Unit>()
        var asked = 0
        http.on("/api/route/route") {
            if (++asked == 1) first.await()
            ok(fixture("route/koeln-car-reroute.json"))
        }
        session.start(via.route, listOf(start, via.station, goal), RouteOptions())
        val stopM = via.stopM
        for (m in listOf(stopM - 400, stopM - 300)) session.onFix(fix(via.at(m)))
        repeat(4) { session.onFix(fix(beside(via.shape, via.along, stopM - 280 + it * 10, -(80.0 + it * 5)))) }
        assertEquals(RouteStatus.REROUTING, state.status)
        // on the detour, at the stop itself
        session.onFix(fix(via.station.lngLat))
        assertEquals(1, voice.texts.count { it == "Stop reached: Hauptbahnhof" })
        // the answer (with the stop) comes: asked again without it
        first.complete(Unit)
        settle()
        val requests = routeRequests()
        assertEquals(2, requests.size)
        val last = locations(requests.last())
        assertEquals(2, last.size)
        assertSamePlace(goal.lngLat, last[1])
    }
}
