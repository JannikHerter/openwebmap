package org.openwebmap.app.core.nav

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Charger
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.testing.EnglishStrings
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.FakeVoice
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.routeFixture

/** A trip that goes on after the app was killed. The web app's tests are nav/keptTrip.app.test.ts. */
@OptIn(ExperimentalCoroutinesApi::class)
class TripKeeperTest {
    private class Memory : TripStore {
        var trip: String? = null
        var route: String? = null
        var routesWritten = 0
        override fun trip() = trip
        override fun route() = route
        override fun saveTrip(text: String?) { trip = text }
        override fun saveRoute(text: String?) { route = text; if (text != null) routesWritten++ }
    }

    private val store = Memory()
    private val http = FakeHttp()
    private val strings = EnglishStrings()
    private val router = Router(http, { strings.locale }, arriveAtStop = strings::arriveAtStop)
    private var clock = 1_800_000_000_000L
    private var follows = false

    private val recorded = routeFixture("route/koeln-car.json")
    private val total = cumulative(recorded.shape).last()
    private fun along(m: Double): LngLat = pointAlong(recorded.shape, cumulative(recorded.shape), m).point
    private val start = Place(id = "N1", name = "Venloer Straße", lngLat = recorded.shape.first())
    private val bakery = Place(id = "N8", name = "Bäckerei", lngLat = along(300.0), visit = Visit(stayMin = 10))
    private val goal = Place(id = "N2", name = "Koelnmesse", lngLat = recorded.shape.last(), address = "Messeplatz 1")
    private val trip = listOf(start, bakery, goal)

    /** One life of the app: its session and its keeper. Killed, both are gone, and only the store is left. */
    private inner class Life(private val test: TestScope, private val position: LngLat? = along(290.0)) {
        private val dispatcher = StandardTestDispatcher(test.testScheduler)
        private val scope = CoroutineScope(dispatcher)
        val voice = FakeVoice()
        val session = NavigationSession(scope, router, TrafficApi(http), strings, voice)
        val keeper = TripKeeper(
            scope, dispatcher, session.state, store, { clock }, { follows },
            wayOn = { it.wayOn(router, "Your location") { position?.let(::Fix) } },
            start = { trip, way -> session.start(way.route, way.waypoints, trip.options, reached = way.reached) },
        )

        fun settle() = test.testScheduler.runCurrent()
        fun fix(at: LngLat) { session.onFix(Fix(at, speedMps = 10.0, accuracyM = 5.0)); settle() }
        fun kill() { settle(); scope.cancel() }
        fun later(ms: Long) { clock += ms; test.testScheduler.advanceTimeBy(ms); settle() }
        fun goOn() { keeper.goOn(); test.testScheduler.advanceTimeBy(1000); settle() }
    }

    private fun online() = http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }

    /** Drives to the bakery, 300 m into the trip, and is killed there. */
    private fun TestScope.killedAtTheBakery(options: RouteOptions = RouteOptions()) {
        val life = Life(this)
        life.session.start(recorded, trip, options)
        life.settle()
        for (m in listOf(0.0, 100.0, 200.0, 300.0)) life.fix(along(m))
        assertTrue(life.voice.texts.any { "Bäckerei" in it })
        life.kill()
    }

    @Test
    fun `it goes on with a new route from here, past the stop that was reached`() = runTest {
        online()
        killedAtTheBakery()
        http.requests.clear()
        val life = Life(this)
        life.keeper.look()
        life.settle()
        assertNull(life.session.state.value)
        assertEquals("Koelnmesse", life.keeper.question.value!!.trip.destination.name)
        life.goOn()
        assertNull(life.keeper.question.value)
        assertEquals(listOf("Your location", "Koelnmesse"), life.session.state.value!!.waypoints.map { it.name })
        assertEquals(2, http.to("/api/route/route").first().json["locations"]!!.jsonArray.size)
        // and is stored again, until its end
        assertNotNull(store.trip)
        life.session.stop()
        life.settle()
        assertNull(store.trip)
        assertNull(store.route)
        life.kill()
    }

    @Test
    fun `without a connection it goes on on the stored route`() = runTest {
        killedAtTheBakery()
        http.on("/api/route/route") { throw ApiException("offline") }
        val life = Life(this)
        life.keeper.look()
        life.settle()
        life.goOn()
        val state = life.session.state.value!!
        assertEquals(recorded.shape, state.route.shape)
        assertEquals(recorded.maneuvers, state.route.maneuvers)
        assertEquals(recorded.legTimesS, state.route.legTimesS)
        assertEquals(0, state.stopsAhead)
        // the stop isn't told again
        for (m in listOf(290.0, 310.0, 400.0)) life.fix(along(m))
        assertEquals(emptyList<String>(), life.voice.texts.filter { "Bäckerei" in it })
        life.kill()
    }

    @Test
    fun `a stop nobody saw the car at stays in the trip`() = runTest {
        online()
        val first = Life(this)
        first.session.start(recorded, trip, RouteOptions())
        first.settle()
        first.fix(along(0.0))
        first.kill()
        // two kilometres on, beyond it
        val life = Life(this, position = along(2300.0))
        life.keeper.look()
        life.settle()
        life.goOn()
        assertEquals(listOf("Your location", "Bäckerei", "Koelnmesse"), life.session.state.value!!.waypoints.map { it.name })
        life.kill()
    }

    @Test
    fun `without a position it goes on on the stored route`() = runTest {
        online()
        killedAtTheBakery()
        val life = Life(this, position = null)
        life.keeper.look()
        life.settle()
        life.goOn()
        assertEquals(recorded.shape, life.session.state.value!!.route.shape)
        life.kill()
    }

    @Test
    fun `a followed track stays the track`() = runTest {
        online()
        follows = true
        killedAtTheBakery()
        http.requests.clear()
        follows = false
        val life = Life(this)
        life.keeper.look()
        life.settle()
        life.goOn()
        assertEquals(3, life.session.state.value!!.waypoints.size)
        assertEquals(0, http.to("/api/route/route").size)
        // (the phone has forgotten the file with the app's first life)
        assertTrue(store.read(clock)!!.track)
        life.kill()
    }

    @Test
    fun `no is an answer, and so is another trip`() = runTest {
        online()
        killedAtTheBakery()
        val no = Life(this)
        no.keeper.look()
        no.settle()
        // (the other screen is opened at that moment, and reads what is about to go)
        no.keeper.look()
        no.keeper.end()
        no.settle()
        assertNull(no.keeper.question.value)
        assertNull(store.trip)
        assertNull(store.route)
        no.kill()

        killedAtTheBakery()
        val other = Life(this)
        other.keeper.look()
        other.settle()
        other.session.start(recorded, listOf(start, goal.copy(name = "Elsewhere")), RouteOptions())
        other.settle()
        assertNull(other.keeper.question.value)
        assertEquals("Elsewhere", store.read(clock)!!.destination.name)
        other.kill()
    }

    @Test
    fun `answered while the new route is on its way, nothing starts`() = runTest {
        killedAtTheBakery()
        val answer = CompletableDeferred<Unit>()
        http.on("/api/route/route") { answer.await(); ok(fixture("route/koeln-car.json")) }
        val life = Life(this)
        life.keeper.look()
        life.settle()
        life.keeper.goOn()
        life.settle()
        assertEquals(TripQuestion.Status.ROUTING, life.keeper.question.value!!.status)
        life.keeper.end()
        answer.complete(Unit)
        life.settle()
        assertNull(life.session.state.value)
        assertNull(store.trip)
        life.kill()
    }

    @Test
    fun `with neither a route nor a connection it says so and can be tried again`() = runTest {
        killedAtTheBakery()
        store.route = "{"
        var offline = true
        http.on("/api/route/route") { if (offline) throw ApiException("offline") else ok(fixture("route/koeln-car.json")) }
        val life = Life(this)
        life.keeper.look()
        life.settle()
        life.goOn()
        assertEquals(TripQuestion.Status.FAILED, life.keeper.question.value!!.status)
        offline = false
        life.goOn()
        assertNotNull(life.session.state.value)
        life.kill()
    }

    @Test
    fun `an arrival ends it, and a simulated drive is none`() = runTest {
        val life = Life(this)
        life.session.start(recorded, listOf(start, goal), RouteOptions(), simulation = Simulation())
        life.settle()
        assertNull(store.trip)
        life.session.start(recorded, listOf(start, goal), RouteOptions())
        life.settle()
        assertNotNull(store.trip)
        life.fix(along(total - 60))
        life.fix(recorded.shape.last())
        assertTrue(life.session.state.value!!.arrived)
        assertNull(store.trip)
        life.kill()
    }

    @Test
    fun `its age counts from the last sign of life, and an old one goes`() = runTest {
        val life = Life(this)
        life.session.start(recorded, trip, RouteOptions())
        life.settle()
        // five hours without a stop
        repeat(5 * 60) { life.later(60_000) }
        life.kill()
        assertNotNull(store.read(clock + TRIP_LASTS_MS - 120_000))
        // the long part was written once
        assertEquals(1, store.routesWritten)
        // opened for something else: nothing is asked, and it goes all the same
        val link = Life(this)
        link.keeper.look(ask = false)
        link.settle()
        assertNull(link.keeper.question.value)
        assertNotNull(store.trip)
        // … nor is one still asked about that nobody answered
        link.keeper.look()
        link.settle()
        assertNotNull(link.keeper.question.value)
        clock += TRIP_LASTS_MS + 1
        link.keeper.look(ask = false)
        link.settle()
        assertNull(store.trip)
        assertNull(store.route)
        assertNull(link.keeper.question.value)
        link.kill()
    }

    @Test
    fun `it keeps what the way needs and leaves the rest out`() {
        val options = RouteOptions(avoidTolls = true, vehicle = Vehicle.TRUCK, truckHeightM = 3.5, wheelchair = true)
        val charging = goal.copy(name = "Lader", plannedChargingMinutes = 20, charger = Charger("bnetza", 150.0))
        val step = Maneuver(1, "Go", lengthM = 1.0, timeS = 1.0, beginShapeIndex = 0, endShapeIndex = 1)
        val route = recorded.copy(maneuvers = recorded.maneuvers + step, mph = listOf(0..4), legTimesS = listOf(1.0, null), passesClosure = true)
        TripWriter(store) { clock }.keep(KeptTrip(route.mode, options, listOf(start, bakery, charging, goal), 1, route = route))
        val back = store.read(clock)!!
        assertEquals(options, back.options)
        assertEquals(1, back.reached)
        assertEquals(listOf(start, bakery, charging.copy(address = null), goal.copy(address = null)), back.waypoints)
        assertEquals(route.maneuvers, back.route!!.maneuvers)
        assertEquals(route.mph, back.route.mph)
        assertEquals(route.legTimesS, back.route.legTimesS)
        assertTrue(back.route.passesClosure)
        assertTrue("Messeplatz" !in store.trip!!)
    }

    @Test
    fun `a stored trip that can't be read is forgotten`() = runTest {
        killedAtTheBakery()
        val good = store.trip!!
        for (broken in listOf("", "trip", "{}", "null", good.dropLast(9), good.replace("\"v\":1", "\"v\":99"), good.replace("\"reached\":1", "\"reached\":7"))) {
            store.trip = broken
            store.route = "x"
            val life = Life(this)
            life.keeper.look()
            life.settle()
            assertNull(broken, life.keeper.question.value)
            assertNull(broken, store.trip)
            assertNull(broken, store.route)
            life.kill()
        }
        // a later version's extra field is no reason
        store.trip = good.replaceFirst("{", "{\"new\":[1],")
        assertNotNull(store.read(clock))
    }
}
